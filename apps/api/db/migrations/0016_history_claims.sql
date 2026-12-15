-- E01-02 (part 1): prior martial history with trust levels.
-- D01-07 (historial previo autodeclarado distinguible del verificado), D02-05 (validación histórica
-- por maestros, documentos y testimonios con niveles de confianza), D02-13 (la historia es de la
-- persona). State machine "Revisión histórica": self_declared -> corroborated -> verified ->
-- certified; guards: evidence, instructor, only a competent issuer certifies, no promotion by votes.
--
-- How it works:
-- * A claim belongs to the subject (martial identity), never to an academy: no tenant column. The
--   holder, or a minor's verified guardian, types it: a rank received before the platform (belt,
--   stripes, date, who and where) or a training period (academy, master, from-to).
-- * Evidence is the subject's own: a link (never fetched) or a document file (photo or PDF) under
--   subjects/<identity>/history-evidence/.
-- * A claim is shared per affiliation and revocably, like a journal entry. Teaching staff of an
--   academy it is shared with may attest it, naming the version they saw:
--     testimony      owner, instructor or master issuer: "I know this to be true"
--     verification   instructor or master issuer, on a claim that has evidence
--     certification  master issuer, on a rank claim this academy already verified
--   Nobody attests their own claim, or one of a minor they act for.
-- * The trust level is computed, never stored: certified > verified > corroborated (a testimony or
--   any evidence) > self_declared, counting only attestations of the current version. Any number of
--   testimonies stays "corroborated" (no promotion by votes).
-- * Nothing here writes rank_record or promotion: a prior rank, even certified, is history, not a
--   rank granted on the platform. Whether a certified prior rank should count as the current rank
--   is an open question for Ian (PROJECT_STATE).
-- * No policy reads history_claim from history_share/history_attestation: checks that need both run
--   in triggers, so the policies never recurse (same layout as the journal).

CREATE TABLE history_claim (
  id uuid PRIMARY KEY,
  identity_id uuid NOT NULL REFERENCES martial_identity (id),
  kind text NOT NULL CHECK (kind IN ('rank', 'training')),
  discipline_code text NOT NULL REFERENCES discipline (code),
  -- kind = 'rank'
  scheme_code text,
  level_code text,
  stripes int CHECK (stripes BETWEEN 0 AND 10),
  awarded_on date,
  -- kind = 'training'
  started_on date,
  ended_on date,
  -- Names as the subject typed them. Never linked to anyone's account.
  academy_label text CHECK (length(academy_label) BETWEEN 1 AND 120),
  master_label text CHECK (length(master_label) BETWEEN 1 AND 120),
  country_code text CHECK (country_code ~ '^[A-Z]{2}$'),
  notes text CHECK (length(notes) <= 1000),
  created_by uuid NOT NULL REFERENCES account (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES account (id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  CHECK (kind <> 'rank' OR (scheme_code IS NOT NULL AND level_code IS NOT NULL
                            AND stripes IS NOT NULL AND awarded_on IS NOT NULL
                            AND started_on IS NULL AND ended_on IS NULL)),
  CHECK (kind <> 'training' OR (scheme_code IS NULL AND level_code IS NULL AND stripes IS NULL
                                AND awarded_on IS NULL AND started_on IS NOT NULL
                                AND academy_label IS NOT NULL)),
  CHECK (ended_on IS NULL OR ended_on >= started_on),
  FOREIGN KEY (scheme_code, level_code) REFERENCES rank_level (scheme_code, code)
);
CREATE INDEX history_claim_identity ON history_claim (identity_id, created_at DESC);

CREATE TABLE history_evidence (
  id uuid PRIMARY KEY,
  claim_id uuid NOT NULL REFERENCES history_claim (id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES martial_identity (id),
  kind text NOT NULL CHECK (kind IN ('link', 'document')),
  label text CHECK (length(label) BETWEEN 1 AND 120),
  -- kind = 'link': a page the subject points to. Never fetched by the platform.
  url text CHECK (length(url) <= 500
                  AND url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$'),
  -- kind = 'document'
  content_type text CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp',
                                            'application/pdf')),
  byte_size int CHECK (byte_size BETWEEN 1 AND 5 * 1048576),
  sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text UNIQUE,
  created_by uuid NOT NULL REFERENCES account (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'link') = (url IS NOT NULL)),
  CHECK ((kind = 'document') = (content_type IS NOT NULL AND byte_size IS NOT NULL
                                AND sha256 IS NOT NULL AND storage_key IS NOT NULL)),
  CHECK (kind = 'document' OR (content_type IS NULL AND byte_size IS NULL AND sha256 IS NULL
                               AND storage_key IS NULL)),
  CHECK (storage_key ~ ('^subjects/' || identity_id::text
                        || '/history-evidence/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
);
CREATE INDEX history_evidence_claim ON history_evidence (claim_id, created_at);
CREATE INDEX history_evidence_identity ON history_evidence (identity_id);

CREATE TABLE history_share (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id uuid NOT NULL REFERENCES history_claim (id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES martial_identity (id),
  tenant_id uuid NOT NULL,
  affiliation_id uuid NOT NULL,
  shared_by uuid NOT NULL REFERENCES account (id),
  shared_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES account (id),
  revoked_at timestamptz,
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  FOREIGN KEY (tenant_id, affiliation_id) REFERENCES affiliation (tenant_id, id)
);
CREATE UNIQUE INDEX history_share_one_active ON history_share (claim_id, affiliation_id)
  WHERE revoked_at IS NULL;
CREATE INDEX history_share_tenant ON history_share (tenant_id, affiliation_id) WHERE revoked_at IS NULL;

CREATE TABLE history_attestation (
  claim_id uuid NOT NULL REFERENCES history_claim (id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  claim_version int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('testimony', 'verification', 'certification')),
  identity_id uuid NOT NULL REFERENCES martial_identity (id),
  attested_by uuid NOT NULL REFERENCES account (id),
  attested_at timestamptz NOT NULL DEFAULT now(),
  note text CHECK (length(note) BETWEEN 1 AND 500),
  PRIMARY KEY (claim_id, tenant_id, claim_version, kind, attested_by)
);
CREATE INDEX history_attestation_identity ON history_attestation (identity_id);

-- Claims: dates in range, a rank that exists for the discipline, owner and kind fixed, version +1.
CREATE FUNCTION app.history_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lvl record;
BEGIN
  IF coalesce(NEW.awarded_on, NEW.started_on) > current_date
     OR coalesce(NEW.awarded_on, NEW.started_on) < date '1900-01-01'
     OR NEW.ended_on > current_date THEN
    RAISE EXCEPTION 'history dates out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'rank' THEN
    SELECT s.discipline_code, l.max_stripes INTO lvl
      FROM rank_level l JOIN rank_scheme s ON s.code = l.scheme_code
     WHERE l.scheme_code = NEW.scheme_code AND l.code = NEW.level_code;
    IF NOT FOUND OR lvl.discipline_code <> NEW.discipline_code OR NEW.stripes > lvl.max_stripes THEN
      RAISE EXCEPTION 'unknown rank for this discipline' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.identity_id <> OLD.identity_id OR NEW.kind <> OLD.kind
       OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'history claim owner and kind are immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'history claim version must increment' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER history_claim_guard BEFORE INSERT OR UPDATE ON history_claim
  FOR EACH ROW EXECUTE FUNCTION app.history_claim_guard();

-- Evidence takes its owner from a claim the caller can write; at most 10 per claim and 50 MB per
-- person (USD 30/month budget). Evidence can always be added (it only adds support). Removing it
-- is an edit: while an academy's attestation names the current version, the API must move the
-- version on first, so no attestation keeps pointing at evidence that is gone.
CREATE FUNCTION app.history_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cl record;
BEGIN
  SELECT h.identity_id, h.version INTO cl FROM history_claim h
   WHERE h.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.claim_id ELSE NEW.claim_id END;
  IF TG_OP = 'DELETE' THEN
    IF FOUND AND EXISTS (SELECT 1 FROM history_attestation a
                          WHERE a.claim_id = OLD.claim_id AND a.claim_version = cl.version) THEN
      RAISE EXCEPTION 'attested evidence is removed only with a new claim version'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'evidence belongs to a history claim' USING ERRCODE = 'check_violation';
  END IF;
  NEW.identity_id := cl.identity_id;
  IF (SELECT count(*) FROM history_evidence e WHERE e.claim_id = NEW.claim_id) >= 10 THEN
    RAISE EXCEPTION 'at most 10 pieces of evidence per claim' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'document' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('history_evidence:' || NEW.identity_id::text, 0));
    IF (SELECT coalesce(sum(e.byte_size), 0) FROM history_evidence e
         WHERE e.identity_id = NEW.identity_id) + NEW.byte_size > 50 * 1048576 THEN
      RAISE EXCEPTION 'evidence quota exceeded' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER history_evidence_guard BEFORE INSERT OR DELETE ON history_evidence
  FOR EACH ROW EXECUTE FUNCTION app.history_evidence_guard();

-- Shares: with one of the subject's own approved affiliations; for a minor, only with live
-- participation consent. Afterwards only revocation.
CREATE FUNCTION app.history_share_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE af record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.claim_id <> OLD.claim_id OR NEW.identity_id <> OLD.identity_id
       OR NEW.tenant_id <> OLD.tenant_id OR NEW.affiliation_id <> OLD.affiliation_id
       OR NEW.shared_by <> OLD.shared_by OR NEW.shared_at <> OLD.shared_at
       OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'a share can only be revoked' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT h.identity_id INTO NEW.identity_id FROM history_claim h WHERE h.id = NEW.claim_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'history claim not found' USING ERRCODE = 'check_violation';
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
CREATE TRIGGER history_share_guard BEFORE INSERT OR UPDATE ON history_share
  FOR EACH ROW EXECUTE FUNCTION app.history_share_guard();

-- Attestations: a claim shared with the tenant, at its current version, by someone who neither is
-- its subject nor acts for them. Verification needs evidence; certification needs a rank claim
-- this tenant already verified at the same version. Role per kind is checked by RLS.
CREATE FUNCTION app.history_attestation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cl record;
BEGIN
  SELECT h.identity_id, h.kind, h.version INTO cl FROM history_claim h WHERE h.id = NEW.claim_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'history claim not found' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM history_share s WHERE s.claim_id = NEW.claim_id
                    AND s.tenant_id = NEW.tenant_id AND s.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'claim not shared with this academy' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.claim_version <> cl.version THEN
    RAISE EXCEPTION 'claim changed; attest the current version' USING ERRCODE = 'check_violation';
  END IF;
  IF app.acts_for_anywhere(cl.identity_id) OR EXISTS (SELECT 1 FROM martial_identity mi
              WHERE mi.id = cl.identity_id AND mi.account_id = NEW.attested_by) THEN
    RAISE EXCEPTION 'nobody attests their own history' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'verification'
     AND NOT EXISTS (SELECT 1 FROM history_evidence e WHERE e.claim_id = NEW.claim_id) THEN
    RAISE EXCEPTION 'verification needs evidence' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'certification' AND (cl.kind <> 'rank' OR NOT EXISTS (
       SELECT 1 FROM history_attestation a
        WHERE a.claim_id = NEW.claim_id AND a.tenant_id = NEW.tenant_id
          AND a.claim_version = NEW.claim_version AND a.kind = 'verification')) THEN
    RAISE EXCEPTION 'certification is for a rank this academy verified'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.identity_id := cl.identity_id;
  RETURN NEW;
END $$;
CREATE TRIGGER history_attestation_guard BEFORE INSERT ON history_attestation
  FOR EACH ROW EXECUTE FUNCTION app.history_attestation_guard();
CREATE TRIGGER history_attestation_immutable BEFORE UPDATE OR TRUNCATE ON history_attestation
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE history_claim ENABLE ROW LEVEL SECURITY;       ALTER TABLE history_claim FORCE ROW LEVEL SECURITY;
ALTER TABLE history_evidence ENABLE ROW LEVEL SECURITY;    ALTER TABLE history_evidence FORCE ROW LEVEL SECURITY;
ALTER TABLE history_share ENABLE ROW LEVEL SECURITY;       ALTER TABLE history_share FORCE ROW LEVEL SECURITY;
ALTER TABLE history_attestation ENABLE ROW LEVEL SECURITY; ALTER TABLE history_attestation FORCE ROW LEVEL SECURITY;

-- Staff see a claim only through an active share of the current tenant (minors: live consent).
CREATE FUNCTION app.history_shared_here(claim uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.current_tenant() IS NOT NULL
     AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer'])
     AND EXISTS (SELECT 1 FROM history_share s JOIN affiliation af ON af.id = s.affiliation_id
                  WHERE s.claim_id = claim AND s.tenant_id = app.current_tenant()
                    AND s.revoked_at IS NULL AND af.status = 'approved'
                    AND (NOT af.subject_is_minor
                         OR app.has_consent(af.identity_id, af.tenant_id,
                                            'minor_tenant_participation')))
$$;
GRANT EXECUTE ON FUNCTION app.history_shared_here(uuid) TO mas_runtime;

CREATE POLICY subject_own ON history_claim TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
CREATE POLICY staff_shared_read ON history_claim FOR SELECT TO mas_runtime
  USING (app.history_shared_here(id));
CREATE POLICY claim_insert_shape ON history_claim AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (created_by = app.current_account() AND updated_by = app.current_account()
              AND version = 1);
CREATE POLICY claim_update_shape ON history_claim AS RESTRICTIVE FOR UPDATE TO mas_runtime
  USING (true) WITH CHECK (updated_by = app.current_account());

CREATE POLICY subject_own ON history_evidence TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
CREATE POLICY staff_shared_read ON history_evidence FOR SELECT TO mas_runtime
  USING (app.history_shared_here(claim_id));
CREATE POLICY evidence_insert_shape ON history_evidence AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (created_by = app.current_account());

CREATE POLICY subject_own ON history_share TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
CREATE POLICY staff_read ON history_share FOR SELECT TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY share_insert_shape ON history_share AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (shared_by = app.current_account() AND revoked_at IS NULL);
CREATE POLICY share_revoke_shape ON history_share AS RESTRICTIVE FOR UPDATE TO mas_runtime
  USING (true) WITH CHECK (revoked_by = app.current_account());

-- Who may attest what: owners only testify; instructors also verify; master issuers also certify.
CREATE POLICY staff_attest ON history_attestation FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant() AND attested_by = app.current_account()
              AND app.has_tenant_role(CASE kind
                    WHEN 'testimony' THEN ARRAY['owner', 'instructor', 'master_issuer']
                    WHEN 'verification' THEN ARRAY['instructor', 'master_issuer']
                    ELSE ARRAY['master_issuer'] END));
CREATE POLICY staff_read ON history_attestation FOR SELECT TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY subject_read ON history_attestation FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id));

-- Audit of subject-side history changes (personal data, no tenant). Notes never reach the audit.
CREATE POLICY audit_history ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND tenant_id IS NULL AND resource_type = 'martial_identity'
              AND action LIKE 'history.%' AND app.may_act_for(resource_id));

GRANT SELECT, INSERT, DELETE ON history_claim, history_evidence TO mas_runtime;
GRANT UPDATE (discipline_code, scheme_code, level_code, stripes, awarded_on, started_on, ended_on,
              academy_label, master_label, country_code, notes, updated_by, updated_at, version)
  ON history_claim TO mas_runtime;
GRANT SELECT, INSERT ON history_share, history_attestation TO mas_runtime;
GRANT UPDATE (revoked_by, revoked_at) ON history_share TO mas_runtime;
-- Shares and attestations are never deleted on their own: they go with the claim (FK cascade).
