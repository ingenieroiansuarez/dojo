-- E01-01 (part 2): versioned, revocable consents (state_machines.md: pending -> granted ->
-- revoked/expired; version, scope, guardian) and the first enforced scope: a tenant only sees and
-- approves a minor while the minor's verified guardian holds an active consent for that tenant
-- (D01-05, D02-09; CLAUDE.md "guardian verificado y consentimiento revocable"). Decided by the
-- owner on 2026-11-25: "registro y bloqueo de datos del menor".
--
-- Consent texts here are synthetic drafts. Real wording needs Colombian legal review before any
-- pilot (15_SECURITY_PRIVACY/threat_model.md). No SECURITY DEFINER functions (foundation gate).

-- Minor flag on the affiliation ----------------------------------------------------------------
-- Staff must know that a request is for a minor without being able to read the minor's profile
-- (which now needs consent), e.g. to issue the first guardian code. Copied from the identity by
-- trigger; the runtime role cannot write it.
ALTER TABLE affiliation ADD COLUMN subject_is_minor boolean NOT NULL DEFAULT false;
UPDATE affiliation af SET subject_is_minor = mi.is_minor, version = af.version + 1
  FROM martial_identity mi WHERE mi.id = af.identity_id AND mi.is_minor;

CREATE FUNCTION app.affiliation_minor_flag() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT mi.is_minor INTO NEW.subject_is_minor FROM martial_identity mi WHERE mi.id = NEW.identity_id;
  IF NEW.subject_is_minor IS NULL THEN
    RAISE EXCEPTION 'identity not visible' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER affiliation_minor_flag BEFORE INSERT ON affiliation
  FOR EACH ROW EXECUTE FUNCTION app.affiliation_minor_flag();

-- When an identity's minor status changes (only privileged maintenance can do that), its
-- affiliations follow, as a versioned change.
CREATE FUNCTION app.identity_minor_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE affiliation SET subject_is_minor = NEW.is_minor, version = version + 1
   WHERE identity_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER identity_minor_sync AFTER UPDATE OF is_minor ON martial_identity
  FOR EACH ROW WHEN (OLD.is_minor IS DISTINCT FROM NEW.is_minor)
  EXECUTE FUNCTION app.identity_minor_sync();

-- Documents ----------------------------------------------------------------------------------
-- Global, append-only, published by migrations or seed only (no runtime write grant).
CREATE TABLE consent_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK (scope IN ('minor_tenant_participation')),
  version int NOT NULL CHECK (version >= 1),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  validity interval NOT NULL CHECK (validity BETWEEN interval '1 day' AND interval '730 days'),
  is_synthetic boolean NOT NULL DEFAULT true,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope, version)
);

CREATE FUNCTION app.consent_document_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'consent documents are append-only; publish a new version'
    USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER consent_document_immutable BEFORE UPDATE OR DELETE ON consent_document
  FOR EACH ROW EXECUTE FUNCTION app.consent_document_immutable();

-- Grants -------------------------------------------------------------------------------------
-- A consent names the subject identity, the tenant that receives it, and the exact document
-- version. 'expired' is derived (expires_at <= now()), so it can never be missed by a job.
CREATE TABLE consent (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organization(id),
  subject_identity_id uuid NOT NULL REFERENCES martial_identity(id),
  document_id uuid NOT NULL REFERENCES consent_document(id),
  scope text NOT NULL,
  status text NOT NULL CHECK (status IN ('granted', 'revoked')),
  granted_by uuid NOT NULL REFERENCES account(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_by uuid REFERENCES account(id),
  revoked_at timestamptz,
  end_reason text CHECK (end_reason IN ('revoked', 'superseded')),
  CHECK (expires_at > granted_at),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND end_reason IS NOT NULL))
);
CREATE UNIQUE INDEX consent_one_active ON consent (tenant_id, subject_identity_id, scope)
  WHERE status = 'granted';

-- The database, not the caller, derives scope, grant time and expiry from the document.
CREATE FUNCTION app.consent_fill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d consent_document;
BEGIN
  SELECT * INTO d FROM consent_document WHERE id = NEW.document_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown consent document' USING ERRCODE = 'foreign_key_violation';
  END IF;
  NEW.scope := d.scope;
  NEW.status := 'granted';
  NEW.granted_at := now();
  NEW.expires_at := now() + d.validity;
  NEW.revoked_by := NULL; NEW.revoked_at := NULL; NEW.end_reason := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER consent_fill BEFORE INSERT ON consent
  FOR EACH ROW EXECUTE FUNCTION app.consent_fill();

-- Only granted -> revoked, once; everything else is immutable.
CREATE FUNCTION app.consent_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.subject_identity_id <> OLD.subject_identity_id
     OR NEW.document_id <> OLD.document_id OR NEW.scope <> OLD.scope
     OR NEW.granted_by <> OLD.granted_by OR NEW.granted_at <> OLD.granted_at
     OR NEW.expires_at <> OLD.expires_at THEN
    RAISE EXCEPTION 'consent fields are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (OLD.status = 'granted' AND NEW.status = 'revoked') THEN
    RAISE EXCEPTION 'invalid consent transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER consent_transition BEFORE UPDATE ON consent
  FOR EACH ROW EXECUTE FUNCTION app.consent_transition();

-- Active consent for (identity, tenant, scope). Invoker rights: callers only see consents their
-- own policies allow (the tenant its own, the subject side its own).
CREATE FUNCTION app.has_consent(identity uuid, tenant uuid, consent_scope text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM consent c
     WHERE c.subject_identity_id = identity AND c.tenant_id = tenant AND c.scope = consent_scope
       AND c.status = 'granted' AND c.expires_at > now())
$$;
GRANT EXECUTE ON FUNCTION app.has_consent(uuid, uuid, text) TO mas_runtime;

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE consent_document ENABLE ROW LEVEL SECURITY; ALTER TABLE consent_document FORCE ROW LEVEL SECURITY;
ALTER TABLE consent ENABLE ROW LEVEL SECURITY;          ALTER TABLE consent FORCE ROW LEVEL SECURITY;

CREATE POLICY document_read ON consent_document FOR SELECT TO mas_runtime USING (true);

-- The tenant reads the consents it received; it can never write them.
CREATE POLICY consent_tenant_read ON consent FOR SELECT TO mas_runtime
  USING (tenant_id = app.current_tenant());
-- The subject side (the adult, or a minor's verified guardian) outside any tenant context.
CREATE POLICY consent_subject_read ON consent FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(subject_identity_id));
-- Granting needs an affiliation (any status) of the subject in that tenant: consent is only
-- given to an academy the subject is in contact with. A minor never grants their own.
CREATE POLICY consent_subject_grant ON consent FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(subject_identity_id)
              AND granted_by = app.current_account()
              AND NOT EXISTS (SELECT 1 FROM martial_identity mi
                               WHERE mi.account_id = app.current_account() AND mi.is_minor)
              AND EXISTS (SELECT 1 FROM affiliation af
                           WHERE af.identity_id = consent.subject_identity_id
                             AND af.tenant_id = consent.tenant_id));
CREATE POLICY consent_subject_revoke ON consent FOR UPDATE TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(subject_identity_id))
  WITH CHECK (status = 'revoked' AND revoked_by = app.current_account());

-- Minors: tenant staff see a minor's identity only with an active consent for their tenant.
-- Revoking blocks new reads at once (no cache of identities is kept in the API).
DROP POLICY identity_read ON martial_identity;
CREATE POLICY identity_read ON martial_identity FOR SELECT TO mas_runtime
  USING (account_id = app.current_account()
         OR id IN (SELECT af.identity_id FROM affiliation af
                    WHERE af.tenant_id = app.current_tenant()
                      AND (NOT af.subject_is_minor
                           OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation')))
         OR id IN (SELECT g.minor_identity_id FROM guardian_link g
                    WHERE g.guardian_account_id = app.current_account() AND g.status = 'verified'));

-- Approving a minor's affiliation needs that same consent.
CREATE POLICY affiliation_minor_approval ON affiliation AS RESTRICTIVE FOR UPDATE TO mas_runtime
  USING (true)
  WITH CHECK (status <> 'approved' OR NOT subject_is_minor
              OR app.has_consent(identity_id, tenant_id, 'minor_tenant_participation'));

-- Guardian codes are issued for affiliated minors without reading the minor's profile.
DROP POLICY staff_create_for_affiliated_minor ON guardian_link;
CREATE POLICY staff_create_for_affiliated_minor ON guardian_link AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (status = 'pending' AND guardian_account_id IS NULL AND EXISTS (
    SELECT 1 FROM affiliation af
     WHERE af.identity_id = guardian_link.minor_identity_id AND af.tenant_id = app.current_tenant()
       AND af.status = 'approved' AND af.subject_is_minor));

-- Audit and outbox for consent actions taken outside a tenant context.
DROP POLICY audit_outside_tenant ON audit_log;
CREATE POLICY audit_outside_tenant ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL AND (
    tenant_id IN (SELECT i.tenant_id FROM academy_invitation i WHERE i.token_hash = app.secret_hash())
    OR tenant_id IN (SELECT g.tenant_id FROM guardian_link g WHERE g.code_hash = app.secret_hash())
    OR tenant_id IN (SELECT g.tenant_id FROM guardian_link g WHERE g.guardian_account_id = app.current_account())
    OR tenant_id IN (SELECT c.tenant_id FROM consent c
                      WHERE c.granted_by = app.current_account() OR c.revoked_by = app.current_account())));
-- consent.revoked tells consumers to purge anything cached about the subject for that tenant.
CREATE POLICY outbox_consent_revoked ON outbox FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND event_type = 'consent.revoked' AND EXISTS (
    SELECT 1 FROM consent c
     WHERE c.id::text = payload->>'consent_id' AND c.tenant_id = outbox.tenant_id
       AND c.status = 'revoked' AND c.revoked_by = app.current_account()));

GRANT SELECT ON consent_document TO mas_runtime;
GRANT SELECT, INSERT (tenant_id, subject_identity_id, document_id, granted_by) ON consent TO mas_runtime;
GRANT UPDATE (status, revoked_by, revoked_at, end_reason) ON consent TO mas_runtime;
