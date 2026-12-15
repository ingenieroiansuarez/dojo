-- E01-03: verifiable credentials for approved graduations (D08-07, D08-08, D02-14).
--
-- * Format (ADR-016): W3C VC Data Model 2.0 with a Data Integrity proof, cryptosuite
--   eddsa-jcs-2022 (Ed25519 over JCS). The API signs; anyone verifies with packages/vc or any
--   conforming library, using the issuer key history published here.
-- * A credential exists only for an approved promotion, is issued explicitly by a master issuer of
--   the promotion's tenant (never the student, never automatically from XP, attendance or AI) and
--   is immutable: a new credential never overwrites an old one. Revocation is E01-05.
-- * Privacy: the credential subject is a fresh random pseudonym per credential (urn:uuid), never the
--   identity id or a name. The subject block may carry only rank facts and the academy name; the
--   guard below rejects any other field, so personal data cannot slip into a signed document.
-- * Issuer keys: one active key at a time, history kept so old credentials keep verifying after a
--   rotation. Keys are registered by the seed (local/test/demo); the runtime role only reads them.
--   Production signing needs KMS/HSM (08_BLOCKCHAIN/design.md) and is out of scope for V1.

CREATE TABLE credential_issuer_key (
  verification_method text PRIMARY KEY,
  issuer_did text NOT NULL,
  public_key_multibase text NOT NULL UNIQUE
    CHECK (public_key_multibase ~ '^z6Mk[1-9A-HJ-NP-Za-km-z]{44,45}$'),
  environment text NOT NULL CHECK (environment IN ('local', 'test', 'demo')),
  active_from timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  CHECK (issuer_did = 'did:key:' || public_key_multibase),
  CHECK (verification_method = issuer_did || '#' || public_key_multibase),
  CHECK (retired_at IS NULL OR retired_at > active_from)
);
CREATE UNIQUE INDEX credential_issuer_key_one_active ON credential_issuer_key ((true))
  WHERE retired_at IS NULL;

-- Keys are history: only retiring an active key is allowed, once.
CREATE FUNCTION app.credential_issuer_key_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'issuer keys are history' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL
     OR (NEW.verification_method, NEW.issuer_did, NEW.public_key_multibase, NEW.environment,
         NEW.active_from)
        IS DISTINCT FROM
        (OLD.verification_method, OLD.issuer_did, OLD.public_key_multibase, OLD.environment,
         OLD.active_from) THEN
    RAISE EXCEPTION 'an issuer key can only be retired, once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER credential_issuer_key_guard BEFORE UPDATE OR DELETE ON credential_issuer_key
  FOR EACH ROW EXECUTE FUNCTION app.credential_issuer_key_guard();

CREATE TABLE credential (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  promotion_id uuid NOT NULL UNIQUE,
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  subject_pseudonym uuid NOT NULL UNIQUE,
  verification_method text NOT NULL REFERENCES credential_issuer_key(verification_method),
  -- The signed document exactly as issued (JSON text, not jsonb, so nothing is reordered).
  document text NOT NULL CHECK (length(document) <= 16384),
  -- SHA-256 of the JCS canonical form of the signed document (input for anchoring, E01-04).
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[0-9a-f]{64}$'),
  issued_by uuid NOT NULL REFERENCES account(id),
  issued_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, promotion_id) REFERENCES promotion (tenant_id, id),
  CHECK (id <> subject_pseudonym)
);
CREATE INDEX credential_identity ON credential (identity_id, issued_at DESC);

CREATE FUNCTION app.credential_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record; k record; doc jsonb; subj jsonb; proof jsonb; subject_account uuid;
BEGIN
  SELECT pr.status, pr.identity_id, pr.discipline_code, pr.scheme_code, pr.level_code, pr.stripes,
         pr.decided_at
    INTO p FROM promotion pr WHERE pr.id = NEW.promotion_id AND pr.tenant_id = NEW.tenant_id;
  IF NOT FOUND OR p.status <> 'approved' THEN
    RAISE EXCEPTION 'a credential is issued for an approved promotion only'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.identity_id <> p.identity_id THEN
    RAISE EXCEPTION 'credential identity differs from the promotion' USING ERRCODE = 'check_violation';
  END IF;
  SELECT mi.account_id INTO subject_account FROM martial_identity mi WHERE mi.id = p.identity_id;
  IF subject_account IS NOT DISTINCT FROM NEW.issued_by THEN
    RAISE EXCEPTION 'nobody issues their own credential' USING ERRCODE = 'check_violation';
  END IF;
  SELECT ik.issuer_did, ik.retired_at INTO k FROM credential_issuer_key ik
   WHERE ik.verification_method = NEW.verification_method;
  IF NOT FOUND OR k.retired_at IS NOT NULL THEN
    RAISE EXCEPTION 'credentials are signed with the active issuer key only'
      USING ERRCODE = 'check_violation';
  END IF;

  BEGIN
    doc := NEW.document::jsonb;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'credential document is not JSON' USING ERRCODE = 'check_violation';
  END;
  subj := doc -> 'credentialSubject';
  proof := doc -> 'proof';
  IF jsonb_typeof(subj) IS DISTINCT FROM 'object' OR jsonb_typeof(proof) IS DISTINCT FROM 'object'
     OR doc -> '@context' -> 0 IS DISTINCT FROM to_jsonb('https://www.w3.org/ns/credentials/v2'::text)
     OR doc ->> 'id' IS DISTINCT FROM 'urn:uuid:' || NEW.id
     OR NOT (doc -> 'type') @> '["VerifiableCredential", "MartialRankCredential"]'::jsonb
     OR doc -> 'issuer' ->> 'id' IS DISTINCT FROM k.issuer_did
     OR subj ->> 'id' IS DISTINCT FROM 'urn:uuid:' || NEW.subject_pseudonym
     OR subj ->> 'discipline' IS DISTINCT FROM p.discipline_code
     OR subj ->> 'rankScheme' IS DISTINCT FROM p.scheme_code
     OR subj ->> 'rank' IS DISTINCT FROM p.level_code
     OR subj -> 'stripes' IS DISTINCT FROM to_jsonb(p.stripes)
     OR subj ->> 'awardedOn' IS DISTINCT FROM to_char(p.decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
     OR proof ->> 'type' IS DISTINCT FROM 'DataIntegrityProof'
     OR proof ->> 'cryptosuite' IS DISTINCT FROM 'eddsa-jcs-2022'
     OR proof ->> 'verificationMethod' IS DISTINCT FROM NEW.verification_method
     OR proof ->> 'proofPurpose' IS DISTINCT FROM 'assertionMethod'
     OR jsonb_typeof(proof -> 'proofValue') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'credential document does not match the approved promotion'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Allow-lists: nothing personal can ride along in the signed document.
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(doc) key
              WHERE key NOT IN ('@context', 'id', 'type', 'name', 'description', 'issuer',
                                'validFrom', 'credentialSubject', 'proof'))
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(subj) key
                 WHERE key NOT IN ('id', 'type', 'discipline', 'rankScheme', 'rank', 'stripes',
                                   'awardedOn', 'awardedBy'))
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(doc -> 'issuer') key WHERE key NOT IN ('id', 'name'))
     OR (subj ? 'awardedBy' AND EXISTS (SELECT 1 FROM jsonb_object_keys(subj -> 'awardedBy') key
                                         WHERE key NOT IN ('type', 'name'))) THEN
    RAISE EXCEPTION 'credential document carries fields outside the allow-list'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER credential_guard BEFORE INSERT ON credential
  FOR EACH ROW EXECUTE FUNCTION app.credential_guard();
CREATE TRIGGER credential_append_only BEFORE UPDATE OR TRUNCATE ON credential
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();
CREATE FUNCTION app.credential_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.demo_reset', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'issued credentials are history' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER credential_no_delete BEFORE DELETE ON credential
  FOR EACH ROW EXECUTE FUNCTION app.credential_no_delete();

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE credential_issuer_key ENABLE ROW LEVEL SECURITY;
ALTER TABLE credential_issuer_key FORCE ROW LEVEL SECURITY;
ALTER TABLE credential ENABLE ROW LEVEL SECURITY;
ALTER TABLE credential FORCE ROW LEVEL SECURITY;

-- Public keys are public: anyone (even without a session) may read the key history.
CREATE POLICY issuer_key_read ON credential_issuer_key FOR SELECT TO mas_runtime USING (true);

-- Teaching staff of the tenant see what it issued; only a master issuer issues, as themselves.
CREATE POLICY credential_staff_read ON credential FOR SELECT TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY credential_master_issues ON credential FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant() AND issued_by = app.current_account()
              AND app.has_tenant_role(ARRAY['master_issuer']));
-- The holder (or their verified guardian, through may_act_for) reads their own, outside a tenant.
CREATE POLICY credential_holder_read ON credential FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
-- Minors: staff reads and issues only with live participation consent (same rule as promotion).
CREATE POLICY credential_minor_consent ON credential AS RESTRICTIVE TO mas_runtime
  USING (app.current_tenant() IS NULL OR EXISTS (SELECT 1 FROM promotion p
          JOIN affiliation af ON af.id = p.affiliation_id
         WHERE p.id = credential.promotion_id
           AND (NOT af.subject_is_minor
                OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))))
  WITH CHECK (EXISTS (SELECT 1 FROM promotion p
          JOIN affiliation af ON af.id = p.affiliation_id
         WHERE p.id = credential.promotion_id
           AND (NOT af.subject_is_minor
                OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))));

-- Holder-side audit (export), outside a tenant, like the other subject-owned actions.
CREATE POLICY audit_credential_holder ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND tenant_id IS NULL AND resource_type = 'martial_identity'
              AND action LIKE 'credential.%' AND app.may_act_for(resource_id));

GRANT SELECT ON credential_issuer_key TO mas_runtime;
GRANT SELECT, INSERT ON credential TO mas_runtime;
