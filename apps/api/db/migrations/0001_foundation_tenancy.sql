-- E00-02 foundation slice: tenancy, global identity, affiliation and role assignment.
-- Evolves 06_DATABASE/001_initial.sql (handoff draft). Remaining draft tables (sessions,
-- attendance, plans, payments, ledger, credentials, outbox) land with their own tasks.
--
-- Security model (ADR-002, CLAUDE.md invariants):
--   * Tables are owned by the migration role. The API connects as a separate LOGIN role that is a
--     member of mas_runtime: not owner, NOSUPERUSER, NOBYPASSRLS. FORCE RLS everywhere.
--   * The API sets app.account_id (from a verified token) and app.tenant_id (only after checking a
--     role assignment) with set_config(..., true) inside each transaction. Missing context = no rows.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mas_runtime') THEN
    CREATE ROLE mas_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO mas_runtime;

-- Context accessors. Empty or missing settings resolve to NULL, which matches no row.
CREATE FUNCTION app.current_tenant() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
CREATE FUNCTION app.current_account() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.account_id', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION app.current_tenant(), app.current_account() TO mas_runtime;

-- Global: authentication principal. Separate from martial identity (domain.md).
CREATE TABLE account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Tenant root. In V0 tenant = organization; academies and branches hang from it.
CREATE TABLE organization (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Global: lifelong martial passport. Account is optional (minors may be managed by a guardian).
CREATE TABLE martial_identity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid UNIQUE REFERENCES account(id),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  is_minor boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE academy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organization(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  UNIQUE (tenant_id, id)
);

CREATE TABLE branch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  academy_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  timezone text NOT NULL DEFAULT 'America/Bogota',
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, academy_id) REFERENCES academy (tenant_id, id)
);

-- State machine: requested -> approved/rejected; approved -> inactive/alumni; alumni -> requested.
CREATE TABLE affiliation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  academy_id uuid NOT NULL,
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  status text NOT NULL CHECK (status IN ('requested','approved','rejected','inactive','alumni')),
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Tenant-prefixed so a uniqueness error can never reveal another tenant's affiliations
  -- (unique checks ignore RLS).
  UNIQUE (tenant_id, academy_id, identity_id),
  FOREIGN KEY (tenant_id, academy_id) REFERENCES academy (tenant_id, id)
);
-- Global by design (one primary academy per identity, D02-08). Residual side channel: a tenant
-- could learn that an identity already has a primary elsewhere. Writes go only through the
-- affiliation flow (E01-01), which must not expose this to tenant staff.
CREATE UNIQUE INDEX one_primary_affiliation ON affiliation (identity_id)
  WHERE is_primary AND status = 'approved';

-- Roles are effective per session, tenant and (optionally) branch. Assigned server-side only.
CREATE TABLE role_assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organization(id),
  account_id uuid NOT NULL REFERENCES account(id),
  role text NOT NULL CHECK (role IN (
    'student','alumni','instructor','master_issuer','guardian','reception','finance',
    'inventory','editor','moderator','owner','platform_admin')),
  branch_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, account_id, role, branch_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branch (tenant_id, id)
);
CREATE INDEX role_assignment_account ON role_assignment (account_id);

-- Row level security -------------------------------------------------------------------------
ALTER TABLE account ENABLE ROW LEVEL SECURITY;          ALTER TABLE account FORCE ROW LEVEL SECURITY;
ALTER TABLE organization ENABLE ROW LEVEL SECURITY;     ALTER TABLE organization FORCE ROW LEVEL SECURITY;
ALTER TABLE martial_identity ENABLE ROW LEVEL SECURITY; ALTER TABLE martial_identity FORCE ROW LEVEL SECURITY;
ALTER TABLE academy ENABLE ROW LEVEL SECURITY;          ALTER TABLE academy FORCE ROW LEVEL SECURITY;
ALTER TABLE branch ENABLE ROW LEVEL SECURITY;           ALTER TABLE branch FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliation ENABLE ROW LEVEL SECURITY;      ALTER TABLE affiliation FORCE ROW LEVEL SECURITY;
ALTER TABLE role_assignment ENABLE ROW LEVEL SECURITY;  ALTER TABLE role_assignment FORCE ROW LEVEL SECURITY;

-- An account sees only itself.
CREATE POLICY account_self ON account FOR SELECT TO mas_runtime
  USING (id = app.current_account());

-- An account sees its own assignments (to list contexts) and, inside a tenant, that tenant's.
CREATE POLICY role_assignment_read ON role_assignment FOR SELECT TO mas_runtime
  USING (account_id = app.current_account() OR tenant_id = app.current_tenant());

-- Organizations: the active tenant, or any tenant where the account holds a role (context picker).
CREATE POLICY organization_read ON organization FOR SELECT TO mas_runtime
  USING (id = app.current_tenant()
         OR id IN (SELECT ra.tenant_id FROM role_assignment ra WHERE ra.account_id = app.current_account()));

-- Tenant-owned tables: strict tenant scope for reads and writes.
CREATE POLICY tenant_scope ON academy TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY tenant_scope ON branch TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY tenant_scope ON affiliation TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());

-- Global identity: the holder sees their own; a tenant sees identities affiliated to it.
-- Role-level filtering (e.g. only staff see the roster) is enforced in the API (ABAC).
-- TODO(E01-01): subject-level consent ACL and guardian policies before real data.
CREATE POLICY identity_read ON martial_identity FOR SELECT TO mas_runtime
  USING (account_id = app.current_account()
         OR id IN (SELECT af.identity_id FROM affiliation af WHERE af.tenant_id = app.current_tenant()));

-- Minimal runtime privileges: read-only in V0. Each write is granted by the migration of the task
-- that implements it (e.g. E01-01 affiliation requests), together with its policy tests.
GRANT SELECT ON account, organization, martial_identity, academy, branch, affiliation, role_assignment
  TO mas_runtime;
