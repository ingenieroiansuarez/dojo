-- Design draft; run on disposable PostgreSQL only. Production auth and subject ACL still required.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE organization (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);
CREATE TABLE martial_identity (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid UNIQUE NOT NULL, is_minor boolean NOT NULL DEFAULT false);
CREATE TABLE academy (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES organization(id), name text NOT NULL, UNIQUE(tenant_id,id));
CREATE TABLE branch (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, academy_id uuid NOT NULL, name text NOT NULL, UNIQUE(tenant_id,id), FOREIGN KEY(tenant_id,academy_id) REFERENCES academy(tenant_id,id));
CREATE TABLE affiliation (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, academy_id uuid NOT NULL, identity_id uuid NOT NULL REFERENCES martial_identity(id), status text NOT NULL CHECK(status IN ('requested','approved','rejected','inactive','alumni')), is_primary boolean NOT NULL DEFAULT false, UNIQUE(tenant_id,id), UNIQUE(academy_id,identity_id), FOREIGN KEY(tenant_id,academy_id) REFERENCES academy(tenant_id,id));
CREATE UNIQUE INDEX one_primary_affiliation ON affiliation(identity_id) WHERE is_primary AND status='approved';
CREATE TABLE class_session (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,branch_id uuid NOT NULL, starts_at timestamptz NOT NULL,capacity int NOT NULL CHECK(capacity>0), UNIQUE(tenant_id,id), FOREIGN KEY(tenant_id,branch_id) REFERENCES branch(tenant_id,id));
CREATE TABLE attendance (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL, session_id uuid NOT NULL, affiliation_id uuid NOT NULL, status text NOT NULL CHECK(status IN ('pending','confirmed','rejected','corrected')), UNIQUE(session_id,affiliation_id), FOREIGN KEY(tenant_id,session_id) REFERENCES class_session(tenant_id,id), FOREIGN KEY(tenant_id,affiliation_id) REFERENCES affiliation(tenant_id,id));
CREATE TABLE membership_plan (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES organization(id),name text NOT NULL,price_minor bigint NOT NULL CHECK(price_minor>=0),currency char(3) NOT NULL, UNIQUE(tenant_id,id));
CREATE TABLE payment (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,plan_id uuid NOT NULL,amount_minor bigint NOT NULL CHECK(amount_minor>=0), currency char(3) NOT NULL, provider_ref text, status text NOT NULL, UNIQUE(tenant_id,id),UNIQUE(tenant_id,provider_ref), FOREIGN KEY(tenant_id,plan_id) REFERENCES membership_plan(tenant_id,id));
CREATE TABLE ledger_line (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,payment_id uuid NOT NULL,account_code text NOT NULL,debit_minor bigint NOT NULL DEFAULT 0,credit_minor bigint NOT NULL DEFAULT 0,currency char(3) NOT NULL,CHECK((debit_minor>0 AND credit_minor=0) OR (credit_minor>0 AND debit_minor=0)), FOREIGN KEY(tenant_id,payment_id) REFERENCES payment(tenant_id,id));
CREATE TABLE credential (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),subject_id uuid NOT NULL REFERENCES martial_identity(id),issuer_tenant uuid NOT NULL REFERENCES organization(id),status text NOT NULL,kind text NOT NULL,private_payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES organization(id),event_type text NOT NULL,payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),published_at timestamptz);
CREATE FUNCTION current_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id',true),'')::uuid $$;
-- This setting must be set by a trusted API after session validation, SET LOCAL inside transaction. Never expose raw SQL to clients.
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['academy','branch','affiliation','class_session','attendance','membership_plan','payment','ledger_line','outbox'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id=current_tenant()) WITH CHECK (tenant_id=current_tenant())',t);
 END LOOP; END $$;
-- Global records are deny-by-default until subject/issuer policies implemented. Do not grant access yet.
ALTER TABLE martial_identity ENABLE ROW LEVEL SECURITY; ALTER TABLE martial_identity FORCE ROW LEVEL SECURITY;
ALTER TABLE credential ENABLE ROW LEVEL SECURITY; ALTER TABLE credential FORCE ROW LEVEL SECURITY;
ALTER TABLE organization ENABLE ROW LEVEL SECURITY; ALTER TABLE organization FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON organization USING(id=current_tenant());
-- TODO: create restricted runtime roles/grants, guardian/issuer/subject policies, ledger balancing deferred constraint,
-- full domain migrations, role and resource ABAC. This SQL is not production-ready and has not been executed here.
