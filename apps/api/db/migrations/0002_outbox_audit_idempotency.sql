-- E00-03: transactional outbox, consumer inbox, append-only audit log, idempotency keys and the
-- first governed write (affiliation decision). architecture.md: outbox in the same transaction as
-- the aggregate, at-least-once worker, inbox unique per event_id, backoff, DLQ, audited replay.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mas_worker') THEN
    -- System role for the outbox relay. Not used for user queries (CLAUDE.md invariant).
    CREATE ROLE mas_worker NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
GRANT USAGE ON SCHEMA app TO mas_worker;
GRANT EXECUTE ON FUNCTION app.current_tenant(), app.current_account() TO mas_worker;

-- Audit (append-only) ----------------------------------------------------------------------
-- Only identifiers and enumerations: no names, tokens, prompts or free text (threat model).
CREATE TABLE audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES organization(id),
  actor_account_id uuid NOT NULL REFERENCES account(id),
  action text NOT NULL CHECK (action ~ '^[a-z_]+\.[a-z_]+$'),
  resource_type text NOT NULL CHECK (resource_type ~ '^[a-z_]+$'),
  resource_id uuid NOT NULL,
  request_id text CHECK (request_id ~ '^[A-Za-z0-9-]{8,64}$'),
  outcome text NOT NULL CHECK (outcome IN ('succeeded', 'denied', 'failed')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_tenant_time ON audit_log (tenant_id, occurred_at DESC);

CREATE FUNCTION app.reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
-- Applies to every role, including the owner, so history cannot be rewritten by mistake.
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- Transactional outbox ---------------------------------------------------------------------
CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES organization(id),
  event_type text NOT NULL CHECK (event_type ~ '^[a-z_]+\.[a-z_]+$'),
  event_version int NOT NULL CHECK (event_version >= 1),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'dead')),
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  last_error text CHECK (length(last_error) <= 500),
  published_at timestamptz
);
CREATE INDEX outbox_pending ON outbox (available_at) WHERE status = 'pending';

-- Consumer inbox: one row per (consumer, event) makes handlers idempotent under redelivery.
CREATE TABLE inbox (
  consumer text NOT NULL CHECK (consumer ~ '^[a-z_.-]+$'),
  event_id uuid NOT NULL REFERENCES outbox(id),
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

-- Audited manual replay of dead-lettered events.
CREATE TABLE outbox_replay (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES outbox(id),
  requested_by text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  replayed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER outbox_replay_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON outbox_replay
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- Idempotency keys -------------------------------------------------------------------------
-- unique (actor, tenant, scope, key): the tenant is part of the key so the uniqueness scope matches
-- the RLS lookup scope; a key reused in another tenant context is a separate key, never a hidden
-- collision. Request fingerprint; response stored in the same transaction.
CREATE TABLE idempotency_key (
  actor_account_id uuid NOT NULL REFERENCES account(id),
  tenant_id uuid NOT NULL REFERENCES organization(id),
  scope text NOT NULL CHECK (scope ~ '^[a-zA-Z]+$'),
  key text NOT NULL CHECK (length(key) BETWEEN 8 AND 128),
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  response_status int NOT NULL,
  response_body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_account_id, tenant_id, scope, key)
);

-- Affiliation decisions need to record who decided, without overwriting history elsewhere.
ALTER TABLE affiliation
  ADD COLUMN version int NOT NULL DEFAULT 1,
  ADD COLUMN decided_by uuid REFERENCES account(id),
  ADD COLUMN decided_at timestamptz;

-- RLS ------------------------------------------------------------------------------------
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;       ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
ALTER TABLE outbox ENABLE ROW LEVEL SECURITY;          ALTER TABLE outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE inbox ENABLE ROW LEVEL SECURITY;           ALTER TABLE inbox FORCE ROW LEVEL SECURITY;
ALTER TABLE outbox_replay ENABLE ROW LEVEL SECURITY;   ALTER TABLE outbox_replay FORCE ROW LEVEL SECURITY;
ALTER TABLE idempotency_key ENABLE ROW LEVEL SECURITY; ALTER TABLE idempotency_key FORCE ROW LEVEL SECURITY;

-- API (user context): write-only audit and outbox, scoped to the verified actor and tenant.
CREATE POLICY audit_insert ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND tenant_id = app.current_tenant());
CREATE POLICY outbox_insert ON outbox FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY idempotency_own ON idempotency_key TO mas_runtime
  USING (actor_account_id = app.current_account() AND tenant_id = app.current_tenant())
  WITH CHECK (actor_account_id = app.current_account() AND tenant_id = app.current_tenant());

-- Worker (system context): relays every tenant's events; cannot read audit or user tables.
CREATE POLICY worker_outbox ON outbox TO mas_worker USING (true) WITH CHECK (true);
CREATE POLICY worker_inbox ON inbox TO mas_worker USING (true) WITH CHECK (true);
CREATE POLICY worker_replay ON outbox_replay TO mas_worker USING (true) WITH CHECK (true);

GRANT INSERT ON audit_log, outbox TO mas_runtime;
GRANT SELECT, INSERT ON idempotency_key TO mas_runtime;
-- Decision columns only; status transitions are validated by the API and the trigger below.
GRANT UPDATE (status, version, decided_by, decided_at) ON affiliation TO mas_runtime;

GRANT SELECT, UPDATE (status, attempts, available_at, last_error, published_at) ON outbox TO mas_worker;
GRANT SELECT, INSERT ON inbox, outbox_replay TO mas_worker;

-- State machine guard (state_machines.md): requested -> approved/rejected;
-- approved -> inactive/alumni; alumni -> requested. Version must increase by one.
CREATE FUNCTION app.affiliation_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'requested' AND NEW.status IN ('approved', 'rejected'))
    OR (OLD.status = 'approved'  AND NEW.status IN ('inactive', 'alumni'))
    OR (OLD.status = 'alumni'    AND NEW.status = 'requested')) THEN
    RAISE EXCEPTION 'invalid affiliation transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'affiliation version must increment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER affiliation_transition BEFORE UPDATE ON affiliation
  FOR EACH ROW EXECUTE FUNCTION app.affiliation_transition();
