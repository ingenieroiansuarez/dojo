-- E01-01 (part 1): academy invitations, affiliation requests and verified guardian links.
-- US01/US12, D01-04 (invitación y solicitud), D01-05 (menores supervisados), D02-08 (varias
-- academias), D02-09 (menores bajo control del acudiente, sin perfil público).
--
-- Secrets (invitation tokens, guardian codes) are never stored: only their sha256. A caller who
-- presents a secret has its hash placed in app.secret_hash for that transaction, and policies
-- below match rows by that hash. No SECURITY DEFINER functions are used (foundation gate).

CREATE FUNCTION app.secret_hash() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.secret_hash', true), '') $$;
GRANT EXECUTE ON FUNCTION app.secret_hash() TO mas_runtime;

-- Invitations --------------------------------------------------------------------------------
CREATE TABLE academy_invitation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  academy_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES account(id),
  max_uses int NOT NULL CHECK (max_uses BETWEEN 1 AND 500),
  uses int NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= max_uses),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days'),
  FOREIGN KEY (tenant_id, academy_id) REFERENCES academy (tenant_id, id)
);

-- Guardian links -----------------------------------------------------------------------------
-- Staff of a tenant where the minor is affiliated verify the adult in person and hand over a
-- one-time code; the adult claims it with their own account. pending -> verified -> revoked.
CREATE TABLE guardian_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organization(id),
  minor_identity_id uuid NOT NULL REFERENCES martial_identity(id),
  guardian_account_id uuid REFERENCES account(id),
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'revoked')),
  created_by uuid NOT NULL REFERENCES account(id),
  expires_at timestamptz NOT NULL,
  verified_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '7 days'),
  CHECK (status <> 'verified' OR (guardian_account_id IS NOT NULL AND verified_at IS NOT NULL)),
  CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);
CREATE UNIQUE INDEX guardian_link_one_verified ON guardian_link (minor_identity_id, guardian_account_id)
  WHERE status = 'verified';

CREATE FUNCTION app.guardian_link_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.minor_identity_id <> OLD.minor_identity_id OR NEW.tenant_id <> OLD.tenant_id
     OR NEW.code_hash <> OLD.code_hash OR NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'guardian link identity fields are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'verified' AND NEW.guardian_account_id IS DISTINCT FROM OLD.guardian_account_id THEN
    RAISE EXCEPTION 'verified guardian cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending'  AND NEW.status = 'verified' AND OLD.expires_at > now())
    OR (OLD.status = 'pending'  AND NEW.status = 'revoked')
    OR (OLD.status = 'verified' AND NEW.status = 'revoked')) THEN
    RAISE EXCEPTION 'invalid guardian link transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guardian_link_transition BEFORE UPDATE ON guardian_link
  FOR EACH ROW EXECUTE FUNCTION app.guardian_link_transition();

-- Who may act for an identity: its own adult account, or a verified guardian of a minor.
-- Plain SQL (invoker rights), so the tables it reads keep applying their own RLS.
CREATE FUNCTION app.may_act_for(identity uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM martial_identity mi
     WHERE mi.id = identity AND mi.account_id = app.current_account() AND NOT mi.is_minor)
  OR EXISTS (
    SELECT 1 FROM guardian_link g
     WHERE g.minor_identity_id = identity AND g.status = 'verified'
       AND g.guardian_account_id = app.current_account())
$$;
GRANT EXECUTE ON FUNCTION app.may_act_for(uuid) TO mas_runtime;

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE academy_invitation ENABLE ROW LEVEL SECURITY; ALTER TABLE academy_invitation FORCE ROW LEVEL SECURITY;
ALTER TABLE guardian_link ENABLE ROW LEVEL SECURITY;      ALTER TABLE guardian_link FORCE ROW LEVEL SECURITY;

-- Staff manage invitations inside their tenant (role checked by the API).
CREATE POLICY tenant_scope ON academy_invitation TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
-- Whoever presents the token can see that one invitation and consume a use.
CREATE POLICY by_secret_read ON academy_invitation FOR SELECT TO mas_runtime
  USING (token_hash = app.secret_hash());
CREATE POLICY by_secret_use ON academy_invitation FOR UPDATE TO mas_runtime
  USING (token_hash = app.secret_hash()) WITH CHECK (token_hash = app.secret_hash());

-- Guardian links: tenant staff, the claimant presenting the code, and the verified guardian.
CREATE POLICY tenant_scope ON guardian_link TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY by_secret_read ON guardian_link FOR SELECT TO mas_runtime
  USING (code_hash = app.secret_hash() AND app.current_tenant() IS NULL);
CREATE POLICY by_secret_claim ON guardian_link FOR UPDATE TO mas_runtime
  USING (code_hash = app.secret_hash() AND status = 'pending' AND app.current_tenant() IS NULL)
  WITH CHECK (guardian_account_id = app.current_account() AND status = 'verified'
              AND NOT EXISTS (SELECT 1 FROM martial_identity mi
                               WHERE mi.account_id = app.current_account() AND mi.is_minor));
CREATE POLICY guardian_own ON guardian_link TO mas_runtime
  USING (guardian_account_id = app.current_account() AND app.current_tenant() IS NULL)
  WITH CHECK (guardian_account_id = app.current_account() AND status = 'revoked');
-- Staff may only create links for minors with an approved affiliation in their tenant.
CREATE POLICY staff_create_for_affiliated_minor ON guardian_link AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (status = 'pending' AND guardian_account_id IS NULL AND EXISTS (
    SELECT 1 FROM affiliation af JOIN martial_identity mi ON mi.id = af.identity_id
     WHERE af.identity_id = guardian_link.minor_identity_id AND af.tenant_id = app.current_tenant()
       AND af.status = 'approved' AND mi.is_minor));

-- Identities: add verified guardians (minor profiles stay private to tenant staff and guardians).
DROP POLICY identity_read ON martial_identity;
CREATE POLICY identity_read ON martial_identity FOR SELECT TO mas_runtime
  USING (account_id = app.current_account()
         OR id IN (SELECT af.identity_id FROM affiliation af WHERE af.tenant_id = app.current_tenant())
         OR id IN (SELECT g.minor_identity_id FROM guardian_link g
                    WHERE g.guardian_account_id = app.current_account() AND g.status = 'verified'));

-- Affiliations: an account (or a minor's verified guardian) sees its own across tenants (passport).
CREATE POLICY affiliation_own ON affiliation FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
-- Requests through an invitation, outside any tenant context.
CREATE POLICY affiliation_request ON affiliation FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id) AND EXISTS (
    SELECT 1 FROM academy_invitation i
     WHERE i.token_hash = app.secret_hash() AND i.tenant_id = affiliation.tenant_id
       AND i.academy_id = affiliation.academy_id AND i.revoked_at IS NULL AND i.expires_at > now()));
-- Whatever the path (including the tenant_scope policy), a new affiliation is only ever a plain
-- request made by the identity itself or its verified guardian. Staff can never attach an
-- arbitrary global identity to their tenant, which would expose that identity to them.
CREATE POLICY affiliation_insert_is_request ON affiliation AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (status = 'requested' AND NOT is_primary AND version = 1
              AND decided_by IS NULL AND decided_at IS NULL AND app.may_act_for(identity_id));

-- Academy names: visible to whoever holds a valid invitation, and to its affiliated identities.
CREATE POLICY academy_by_invitation ON academy FOR SELECT TO mas_runtime
  USING (id IN (SELECT i.academy_id FROM academy_invitation i WHERE i.token_hash = app.secret_hash()));
CREATE POLICY academy_affiliated ON academy FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND id IN (SELECT af.academy_id FROM affiliation af));

-- Audit for secret-based actions outside a tenant context (redeem, claim, guardian revoke).
CREATE POLICY audit_outside_tenant ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL AND (
    tenant_id IN (SELECT i.tenant_id FROM academy_invitation i WHERE i.token_hash = app.secret_hash())
    OR tenant_id IN (SELECT g.tenant_id FROM guardian_link g WHERE g.code_hash = app.secret_hash())
    OR tenant_id IN (SELECT g.tenant_id FROM guardian_link g WHERE g.guardian_account_id = app.current_account())));

GRANT SELECT, INSERT ON academy_invitation, guardian_link TO mas_runtime;
GRANT UPDATE (uses, revoked_at) ON academy_invitation TO mas_runtime;
GRANT UPDATE (guardian_account_id, status, verified_at, revoked_at) ON guardian_link TO mas_runtime;
GRANT INSERT (tenant_id, academy_id, identity_id, status) ON affiliation TO mas_runtime;
