-- E02-03 (part 1): training diary and sparring log, private by default.
-- D03-05 (sparring: posiciones, resultados opcionales y objetivos), D03-06 (privado por defecto;
-- compartir con autorización), D03-07 (diario; medios en una parte posterior), D03-16 (Gi/No-Gi),
-- US05 (privado; compartir granular y revocable; distingue auto/validado).
--
-- * An entry belongs to the subject (martial identity), never to an academy: no tenant column.
--   The holder, or a minor's verified guardian, reads and writes it outside any tenant context.
-- * Sharing is per entry and per affiliation, and revocable. Teaching staff of that academy see a
--   shared entry only while the share is active; for a minor, only with live participation consent.
-- * Provenance: every entry is 'self' (typed by the subject). Teaching staff of an academy it is
--   shared with may validate a sparring entry; the validation names the entry version it saw, so
--   editing the entry afterwards shows it as self-recorded again. Imports (D03-15) come later.
-- * No policy here reads journal_entry from journal_share or journal_validation: the checks that
--   need both run in triggers, so the policies never recurse.

CREATE FUNCTION app.valid_tags(tags text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT cardinality(tags) <= 10
     AND NOT EXISTS (SELECT 1 FROM unnest(tags) t
                      WHERE t IS NULL OR length(t) NOT BETWEEN 1 AND 30 OR t <> lower(btrim(t)))
$$;
GRANT EXECUTE ON FUNCTION app.valid_tags(text[]) TO mas_runtime;

CREATE TABLE journal_entry (
  id uuid PRIMARY KEY,
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  kind text NOT NULL CHECK (kind IN ('diary', 'sparring')),
  discipline_code text NOT NULL DEFAULT 'bjj' REFERENCES discipline(code),
  modality text NOT NULL CHECK (modality IN ('gi', 'nogi')),
  occurred_on date NOT NULL,
  title text CHECK (length(title) BETWEEN 1 AND 120),
  notes text CHECK (length(notes) <= 4000),
  tags text[] NOT NULL DEFAULT '{}' CHECK (app.valid_tags(tags)),
  technique_refs text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(technique_refs) <= 10
           AND array_to_string(technique_refs, ',') ~ '^(T[0-9]{3,4}(,T[0-9]{3,4})*)?$'),
  goal_id uuid REFERENCES goal(id),
  source text NOT NULL DEFAULT 'self' CHECK (source = 'self'),
  created_by uuid NOT NULL REFERENCES account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES account(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  CHECK (kind = 'sparring' OR title IS NOT NULL OR notes IS NOT NULL)
);
CREATE INDEX journal_entry_identity ON journal_entry (identity_id, occurred_on DESC, id);

CREATE TABLE sparring_round (
  entry_id uuid NOT NULL REFERENCES journal_entry(id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  round_no int NOT NULL CHECK (round_no BETWEEN 1 AND 30),
  minutes int NOT NULL CHECK (minutes BETWEEN 1 AND 30),
  -- A name or nickname the subject typed. Never linked to the partner's account.
  partner_label text CHECK (length(partner_label) BETWEEN 1 AND 60),
  result text CHECK (result IN ('submitted_partner', 'was_submitted', 'points_win', 'points_loss',
                                'draw', 'flow')),
  positions text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(positions) <= 10
           AND array_to_string(positions, ',') ~ '^(pos-[a-z0-9-]{2,40}(,pos-[a-z0-9-]{2,40})*)?$'),
  notes text CHECK (length(notes) <= 500),
  PRIMARY KEY (entry_id, round_no)
);

CREATE TABLE journal_share (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES journal_entry(id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  tenant_id uuid NOT NULL,
  affiliation_id uuid NOT NULL,
  shared_by uuid NOT NULL REFERENCES account(id),
  shared_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES account(id),
  revoked_at timestamptz,
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  FOREIGN KEY (tenant_id, affiliation_id) REFERENCES affiliation (tenant_id, id)
);
CREATE UNIQUE INDEX journal_share_one_active ON journal_share (entry_id, affiliation_id)
  WHERE revoked_at IS NULL;
CREATE INDEX journal_share_tenant ON journal_share (tenant_id, affiliation_id) WHERE revoked_at IS NULL;

CREATE TABLE journal_validation (
  entry_id uuid NOT NULL REFERENCES journal_entry(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  entry_version int NOT NULL,
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  validated_by uuid NOT NULL REFERENCES account(id),
  validated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id, tenant_id, entry_version)
);

-- Entries: the date is not in the future, a linked goal is the subject's own, and the owner and
-- kind never change. Every update bumps the version.
CREATE FUNCTION app.journal_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.occurred_on > current_date + 1 OR NEW.occurred_on < date '1950-01-01' THEN
    RAISE EXCEPTION 'occurred_on out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.goal_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM goal g WHERE g.id = NEW.goal_id AND g.identity_id = NEW.identity_id) THEN
    RAISE EXCEPTION 'goal of another identity' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.identity_id <> OLD.identity_id OR NEW.kind <> OLD.kind OR NEW.source <> OLD.source
       OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'journal entry owner and kind are immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'journal entry version must increment' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entry_guard BEFORE INSERT OR UPDATE ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION app.journal_entry_guard();

-- Rounds take their owner from a sparring entry the caller can write. Once an academy validated
-- the entry's current version, its rounds change only after the entry's version moves on (the
-- PUT bumps it first), so a validation never covers rounds it did not see. A cascade from a
-- deleted entry finds no entry and passes.
CREATE FUNCTION app.sparring_round_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record;
BEGIN
  SELECT j.identity_id, j.kind, j.version INTO e FROM journal_entry j
   WHERE j.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.entry_id ELSE NEW.entry_id END;
  IF TG_OP = 'DELETE' THEN
    IF FOUND AND EXISTS (SELECT 1 FROM journal_validation v
                          WHERE v.entry_id = OLD.entry_id AND v.entry_version = e.version) THEN
      RAISE EXCEPTION 'validated rounds change only with a new entry version'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NOT FOUND OR e.kind <> 'sparring' THEN
    RAISE EXCEPTION 'rounds belong to a sparring entry' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM journal_validation v
              WHERE v.entry_id = NEW.entry_id AND v.entry_version = e.version) THEN
    RAISE EXCEPTION 'validated rounds change only with a new entry version'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.identity_id := e.identity_id;
  RETURN NEW;
END $$;
CREATE TRIGGER sparring_round_guard BEFORE INSERT OR UPDATE OR DELETE ON sparring_round
  FOR EACH ROW EXECUTE FUNCTION app.sparring_round_guard();

-- Shares: with one of the subject's own approved affiliations; for a minor, only while the
-- guardian's participation consent for that academy is live. Afterwards only revocation.
CREATE FUNCTION app.journal_share_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE af record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.entry_id <> OLD.entry_id OR NEW.identity_id <> OLD.identity_id
       OR NEW.tenant_id <> OLD.tenant_id OR NEW.affiliation_id <> OLD.affiliation_id
       OR NEW.shared_by <> OLD.shared_by OR NEW.shared_at <> OLD.shared_at
       OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'a share can only be revoked' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT e.identity_id INTO NEW.identity_id FROM journal_entry e WHERE e.id = NEW.entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'journal entry not found' USING ERRCODE = 'check_violation';
  END IF;
  SELECT a.identity_id, a.tenant_id, a.status, a.subject_is_minor INTO af
    FROM affiliation a WHERE a.id = NEW.affiliation_id;
  IF NOT FOUND OR af.identity_id <> NEW.identity_id OR af.tenant_id <> NEW.tenant_id
     OR af.status <> 'approved' THEN
    RAISE EXCEPTION 'share with an approved affiliation of the same identity'
      USING ERRCODE = 'check_violation';
  END IF;
  IF af.subject_is_minor
     AND NOT app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation') THEN
    RAISE EXCEPTION 'minor participation consent required' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_share_guard BEFORE INSERT OR UPDATE ON journal_share
  FOR EACH ROW EXECUTE FUNCTION app.journal_share_guard();

-- Whether the caller is the identity or its verified guardian, whatever the tenant context. Inside
-- a tenant, guardian_link shows only links that tenant issued, so app.may_act_for would miss a
-- guardian linked through another academy. The tenant setting is cleared for the one call and put
-- back: the caller still sees only their own links (guardian_own), nothing it could not see anyway.
CREATE FUNCTION app.acts_for_anywhere(identity uuid) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  tenant text := current_setting('app.tenant_id', true);
  out boolean;
BEGIN
  PERFORM set_config('app.tenant_id', '', true);
  out := app.may_act_for(identity);
  PERFORM set_config('app.tenant_id', coalesce(tenant, ''), true);
  RETURN out;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.tenant_id', coalesce(tenant, ''), true);
  RAISE;
END $$;
GRANT EXECUTE ON FUNCTION app.acts_for_anywhere(uuid) TO mas_runtime;

-- Validations: a sparring entry shared with the tenant, at its current version, by someone who
-- is not its subject.
CREATE FUNCTION app.journal_validation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record;
BEGIN
  SELECT j.identity_id, j.kind, j.version INTO e FROM journal_entry j WHERE j.id = NEW.entry_id;
  IF NOT FOUND OR e.kind <> 'sparring' THEN
    RAISE EXCEPTION 'only a shared sparring entry can be validated' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_share s WHERE s.entry_id = NEW.entry_id
                    AND s.tenant_id = NEW.tenant_id AND s.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'entry not shared with this academy' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.entry_version <> e.version THEN
    RAISE EXCEPTION 'entry changed; validate the current version' USING ERRCODE = 'check_violation';
  END IF;
  -- Neither the subject nor a guardian acting for them validates their own sparring.
  IF app.acts_for_anywhere(e.identity_id) OR EXISTS (SELECT 1 FROM martial_identity mi
              WHERE mi.id = e.identity_id AND mi.account_id = NEW.validated_by) THEN
    RAISE EXCEPTION 'nobody validates their own sparring' USING ERRCODE = 'check_violation';
  END IF;
  NEW.identity_id := e.identity_id;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_validation_guard BEFORE INSERT ON journal_validation
  FOR EACH ROW EXECUTE FUNCTION app.journal_validation_guard();
CREATE TRIGGER journal_validation_immutable BEFORE UPDATE OR TRUNCATE ON journal_validation
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE journal_entry ENABLE ROW LEVEL SECURITY;      ALTER TABLE journal_entry FORCE ROW LEVEL SECURITY;
ALTER TABLE sparring_round ENABLE ROW LEVEL SECURITY;     ALTER TABLE sparring_round FORCE ROW LEVEL SECURITY;
ALTER TABLE journal_share ENABLE ROW LEVEL SECURITY;      ALTER TABLE journal_share FORCE ROW LEVEL SECURITY;
ALTER TABLE journal_validation ENABLE ROW LEVEL SECURITY; ALTER TABLE journal_validation FORCE ROW LEVEL SECURITY;

-- Staff see an entry only through an active share of the current tenant (minors: live consent).
CREATE FUNCTION app.journal_shared_here(entry uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.current_tenant() IS NOT NULL
     AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer'])
     AND EXISTS (SELECT 1 FROM journal_share s JOIN affiliation af ON af.id = s.affiliation_id
                  WHERE s.entry_id = entry AND s.tenant_id = app.current_tenant()
                    AND s.revoked_at IS NULL AND af.status = 'approved'
                    AND (NOT af.subject_is_minor
                         OR app.has_consent(af.identity_id, af.tenant_id,
                                            'minor_tenant_participation')))
$$;
GRANT EXECUTE ON FUNCTION app.journal_shared_here(uuid) TO mas_runtime;

CREATE POLICY subject_own ON journal_entry TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
CREATE POLICY staff_shared_read ON journal_entry FOR SELECT TO mas_runtime
  USING (app.journal_shared_here(id));
CREATE POLICY journal_insert_shape ON journal_entry AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (created_by = app.current_account() AND updated_by = app.current_account()
              AND version = 1 AND source = 'self');
CREATE POLICY journal_update_shape ON journal_entry AS RESTRICTIVE FOR UPDATE TO mas_runtime
  USING (true) WITH CHECK (updated_by = app.current_account());

CREATE POLICY subject_own ON sparring_round TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
CREATE POLICY staff_shared_read ON sparring_round FOR SELECT TO mas_runtime
  USING (app.journal_shared_here(entry_id));

CREATE POLICY subject_own ON journal_share TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
CREATE POLICY staff_read ON journal_share FOR SELECT TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY share_insert_shape ON journal_share AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (shared_by = app.current_account() AND revoked_at IS NULL);
CREATE POLICY share_revoke_shape ON journal_share AS RESTRICTIVE FOR UPDATE TO mas_runtime
  USING (true) WITH CHECK (revoked_by = app.current_account());

CREATE POLICY staff_validate ON journal_validation FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant() AND validated_by = app.current_account()
              AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY staff_read ON journal_validation FOR SELECT TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY subject_read ON journal_validation FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id));

-- Audit of subject-side journal changes (personal data, no tenant). Notes never reach the audit.
CREATE POLICY audit_journal ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND tenant_id IS NULL AND resource_type = 'martial_identity'
              AND action LIKE 'journal.%' AND app.may_act_for(resource_id));

GRANT SELECT, INSERT, DELETE ON journal_entry, sparring_round TO mas_runtime;
GRANT UPDATE (modality, occurred_on, title, notes, tags, technique_refs, goal_id, discipline_code,
              updated_by, updated_at, version) ON journal_entry TO mas_runtime;
GRANT SELECT, INSERT ON journal_share, journal_validation TO mas_runtime;
GRANT UPDATE (revoked_by, revoked_at) ON journal_share TO mas_runtime;
-- Shares and validations are never deleted on their own: they go with the entry (FK cascade).
