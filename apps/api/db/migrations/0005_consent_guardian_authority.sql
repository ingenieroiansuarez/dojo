-- Fix (Codex P1 on PR #9): a consent given by a guardian must stop authorizing the tenant as soon
-- as that guardian loses their verified link (withdrawn by the guardian or revoked by staff), even
-- though nobody may then act on the consent row. The consent now records the guardian link that
-- backed it, and app.has_consent() requires that link to still be verified.

ALTER TABLE consent ADD COLUMN guardian_link_id uuid REFERENCES guardian_link(id);
ALTER TABLE consent DROP CONSTRAINT consent_end_reason_check;
ALTER TABLE consent ADD CONSTRAINT consent_end_reason_check
  CHECK (end_reason IN ('revoked', 'superseded', 'guardian_removed'));

-- Backfill on databases that already hold consents. The 0004 transition trigger only allows
-- granted -> revoked, so it is disabled for these two statements only (inside the migration's
-- transaction) and restored, with guardian_link_id now immutable, below.
ALTER TABLE consent DISABLE TRIGGER consent_transition;
-- Backfill: consents for minors were given by a verified guardian (policy consent_subject_grant).
UPDATE consent c SET guardian_link_id = g.id
  FROM guardian_link g, martial_identity mi
 WHERE mi.id = c.subject_identity_id AND mi.is_minor
   AND g.minor_identity_id = c.subject_identity_id AND g.guardian_account_id = c.granted_by
   AND g.status = 'verified';
-- A minor's consent without a live guardian link has no backing: end it.
UPDATE consent c SET status = 'revoked', revoked_by = c.granted_by, revoked_at = now(),
       end_reason = 'guardian_removed'
  FROM martial_identity mi
 WHERE mi.id = c.subject_identity_id AND mi.is_minor AND c.guardian_link_id IS NULL
   AND c.status = 'granted';
ALTER TABLE consent ENABLE TRIGGER consent_transition;

-- The link is set by the database from the caller's own verified link, never by the client.
CREATE OR REPLACE FUNCTION app.consent_fill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d consent_document; minor boolean;
BEGIN
  SELECT * INTO d FROM consent_document WHERE id = NEW.document_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown consent document' USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT mi.is_minor INTO minor FROM martial_identity mi WHERE mi.id = NEW.subject_identity_id;
  NEW.guardian_link_id := NULL;
  IF minor THEN
    SELECT g.id INTO NEW.guardian_link_id FROM guardian_link g
     WHERE g.minor_identity_id = NEW.subject_identity_id AND g.status = 'verified'
       AND g.guardian_account_id = app.current_account();
    -- No verified link leaves it NULL; policy consent_subject_grant then refuses the row.
  END IF;
  NEW.scope := d.scope;
  NEW.status := 'granted';
  NEW.granted_at := now();
  NEW.expires_at := now() + d.validity;
  NEW.revoked_by := NULL; NEW.revoked_at := NULL; NEW.end_reason := NULL;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.consent_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.subject_identity_id <> OLD.subject_identity_id
     OR NEW.document_id <> OLD.document_id OR NEW.scope <> OLD.scope
     OR NEW.granted_by <> OLD.granted_by OR NEW.granted_at <> OLD.granted_at
     OR NEW.expires_at <> OLD.expires_at
     OR NEW.guardian_link_id IS DISTINCT FROM OLD.guardian_link_id THEN
    RAISE EXCEPTION 'consent fields are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (OLD.status = 'granted' AND NEW.status = 'revoked') THEN
    RAISE EXCEPTION 'invalid consent transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Link status visible across tenants: a tenant must know whether the link backing a consent it
-- received is still verified, but may not read links issued by other tenants (and a policy on
-- guardian_link that reads consent would recurse through app.may_act_for). This table holds only
-- ids and a boolean, readable by all, and a write is accepted only if it matches the link as the
-- writer sees it. Kept in step by a trigger on guardian_link.
CREATE TABLE guardian_link_status (
  link_id uuid PRIMARY KEY REFERENCES guardian_link(id) ON DELETE CASCADE,
  verified boolean NOT NULL
);
INSERT INTO guardian_link_status SELECT id, status = 'verified' FROM guardian_link;

CREATE FUNCTION app.guardian_link_status_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO guardian_link_status (link_id, verified) VALUES (NEW.id, NEW.status = 'verified')
    ON CONFLICT (link_id) DO UPDATE SET verified = EXCLUDED.verified;
  RETURN NULL;
END $$;
CREATE TRIGGER guardian_link_status_sync AFTER INSERT OR UPDATE OF status ON guardian_link
  FOR EACH ROW EXECUTE FUNCTION app.guardian_link_status_sync();

ALTER TABLE guardian_link_status ENABLE ROW LEVEL SECURITY; ALTER TABLE guardian_link_status FORCE ROW LEVEL SECURITY;
CREATE POLICY status_read ON guardian_link_status FOR SELECT TO mas_runtime USING (true);
CREATE POLICY status_write ON guardian_link_status FOR INSERT TO mas_runtime
  WITH CHECK (verified = EXISTS (SELECT 1 FROM guardian_link g WHERE g.id = link_id AND g.status = 'verified')
              AND EXISTS (SELECT 1 FROM guardian_link g WHERE g.id = link_id));
CREATE POLICY status_update ON guardian_link_status FOR UPDATE TO mas_runtime
  USING (EXISTS (SELECT 1 FROM guardian_link g WHERE g.id = link_id))
  WITH CHECK (verified = EXISTS (SELECT 1 FROM guardian_link g WHERE g.id = link_id AND g.status = 'verified'));
GRANT SELECT, INSERT, UPDATE (verified) ON guardian_link_status TO mas_runtime;

-- Effective only while the backing guardian link (if any) is still verified.
CREATE OR REPLACE FUNCTION app.has_consent(identity uuid, tenant uuid, consent_scope text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM consent c
     WHERE c.subject_identity_id = identity AND c.tenant_id = tenant AND c.scope = consent_scope
       AND c.status = 'granted' AND c.expires_at > now()
       AND (c.guardian_link_id IS NULL OR EXISTS (
             SELECT 1 FROM guardian_link_status s WHERE s.link_id = c.guardian_link_id AND s.verified)))
$$;

-- A minor's consent must be backed by the granting guardian's own verified link.
DROP POLICY consent_subject_grant ON consent;
CREATE POLICY consent_subject_grant ON consent FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(subject_identity_id)
              AND granted_by = app.current_account()
              AND NOT EXISTS (SELECT 1 FROM martial_identity mi
                               WHERE mi.account_id = app.current_account() AND mi.is_minor)
              AND EXISTS (SELECT 1 FROM affiliation af
                           WHERE af.identity_id = consent.subject_identity_id
                             AND af.tenant_id = consent.tenant_id)
              AND (guardian_link_id IS NOT NULL OR NOT EXISTS (
                     SELECT 1 FROM martial_identity mi
                      WHERE mi.id = consent.subject_identity_id AND mi.is_minor)));
