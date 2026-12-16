-- E01-04: anchoring issued credentials in Merkle batches (08_BLOCKCHAIN/design.md, D08-07).
--
-- * Leaf = SHA-256(0x00 || random 256-bit nonce || credential.digest); inner nodes use 0x01. Only
--   the batch root and a random batch id leave the database, to the registry contract. Nonce and
--   path go to the holder in the export; nothing on chain names a person, tenant or rank.
-- * Batches mix credentials of every tenant (a larger, mixed crowd per root), so they belong to no
--   tenant. The worker (mas_worker) builds and submits them; the runtime role only reads.
-- * Registries are the contracts the issuer publishes as its own, with history, like issuer keys.
--   A verifier rejects a proof that names any other contract. Only local Anvil (31337) or known
--   testnets are accepted here: never a mainnet chain id without an ADR and Ian's approval.
-- * Batch states (04_DOMAIN_MODELS/state_machines.md, credential anchor_pending → anchored, failed
--   → anchor_pending): pending → submitted → anchored; a dropped or reorged transaction, or a
--   testnet reset found by reconciliation, sends it back to pending under the same batch id.

CREATE TABLE anchor_registry (
  network text NOT NULL CHECK (network ~ '^eip155:[0-9]+$'),
  contract text NOT NULL CHECK (contract ~ '^0x[0-9a-f]{40}$'),
  kind text NOT NULL CHECK (kind IN ('testnet', 'local')),
  -- Public read-only endpoint verifiers may use; never one carrying an API key.
  rpc_url text CHECK (rpc_url ~ '^https?://[^@/?#]+(/[^@?#]*)?$' AND length(rpc_url) <= 200),
  environment text NOT NULL CHECK (environment IN ('local', 'test', 'demo')),
  active_from timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  PRIMARY KEY (network, contract),
  CHECK ((kind = 'local') = (network = 'eip155:31337')),
  -- Base Sepolia, Polygon Amoy, Ethereum Sepolia only.
  CHECK (kind <> 'testnet' OR network IN ('eip155:84532', 'eip155:80002', 'eip155:11155111')),
  CHECK (retired_at IS NULL OR retired_at > active_from)
);
CREATE UNIQUE INDEX anchor_registry_one_active ON anchor_registry ((true)) WHERE retired_at IS NULL;

CREATE FUNCTION app.anchor_registry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.demo_reset', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'anchor registries are history' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL
     OR (NEW.network, NEW.contract, NEW.kind, NEW.rpc_url, NEW.environment, NEW.active_from)
        IS DISTINCT FROM
        (OLD.network, OLD.contract, OLD.kind, OLD.rpc_url, OLD.environment, OLD.active_from) THEN
    RAISE EXCEPTION 'an anchor registry can only be retired, once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER anchor_registry_guard BEFORE UPDATE OR DELETE ON anchor_registry
  FOR EACH ROW EXECUTE FUNCTION app.anchor_registry_guard();

CREATE TABLE anchor_batch (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  scheme text NOT NULL CHECK (scheme = 'mas-merkle-sha256/1'),
  root text NOT NULL UNIQUE CHECK (root ~ '^[0-9a-f]{64}$'),
  leaf_count integer NOT NULL CHECK (leaf_count BETWEEN 1 AND 1024),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'submitted', 'anchored', 'failed')),
  network text,
  contract text,
  tx_hash text CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  block_number bigint CHECK (block_number >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  -- Error class only, never an RPC message (it may echo endpoint details).
  last_error text CHECK (length(last_error) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  anchored_at timestamptz,
  checked_at timestamptz,
  FOREIGN KEY (network, contract) REFERENCES anchor_registry (network, contract),
  CHECK ((network IS NULL) = (contract IS NULL)),
  CHECK (status NOT IN ('submitted', 'anchored') OR (tx_hash IS NOT NULL AND network IS NOT NULL)),
  CHECK (status <> 'anchored' OR (block_number IS NOT NULL AND anchored_at IS NOT NULL))
);
CREATE INDEX anchor_batch_work ON anchor_batch (status, available_at);

CREATE FUNCTION app.anchor_batch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.demo_reset', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'anchor batches are history' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.id, NEW.scheme, NEW.root, NEW.leaf_count, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.scheme, OLD.root, OLD.leaf_count, OLD.created_at) THEN
    RAISE EXCEPTION 'a batch root is fixed once built' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('submitted', 'anchored', 'failed'))
    OR (OLD.status = 'submitted' AND NEW.status IN ('anchored', 'pending', 'failed'))
    OR (OLD.status = 'anchored' AND NEW.status = 'pending')
    OR (OLD.status = 'failed' AND NEW.status = 'pending')) THEN
    RAISE EXCEPTION 'anchor batch cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER anchor_batch_guard BEFORE UPDATE OR DELETE ON anchor_batch
  FOR EACH ROW EXECUTE FUNCTION app.anchor_batch_guard();
CREATE TRIGGER anchor_batch_no_truncate BEFORE TRUNCATE ON anchor_batch
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- One row per credential: the holder's half of the proof. Fixed once written.
CREATE TABLE credential_anchor (
  credential_id uuid PRIMARY KEY REFERENCES credential(id),
  batch_id text NOT NULL REFERENCES anchor_batch(id),
  leaf_index integer NOT NULL CHECK (leaf_index >= 0),
  nonce text NOT NULL UNIQUE CHECK (nonce ~ '^[0-9a-f]{64}$'),
  path jsonb NOT NULL CHECK (jsonb_typeof(path) = 'array' AND jsonb_array_length(path) <= 64),
  UNIQUE (batch_id, leaf_index)
);
CREATE INDEX credential_anchor_batch ON credential_anchor (batch_id);
CREATE TRIGGER credential_anchor_append_only BEFORE UPDATE OR TRUNCATE ON credential_anchor
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();
CREATE FUNCTION app.credential_anchor_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.demo_reset', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'anchor proofs are history' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER credential_anchor_no_delete BEFORE DELETE ON credential_anchor
  FOR EACH ROW EXECUTE FUNCTION app.credential_anchor_no_delete();

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE anchor_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE anchor_registry FORCE ROW LEVEL SECURITY;
ALTER TABLE anchor_batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE anchor_batch FORCE ROW LEVEL SECURITY;
ALTER TABLE credential_anchor ENABLE ROW LEVEL SECURITY;
ALTER TABLE credential_anchor FORCE ROW LEVEL SECURITY;

-- Registries and batches hold only what is public on chain anyway.
CREATE POLICY anchor_registry_read ON anchor_registry FOR SELECT TO mas_runtime, mas_worker
  USING (true);
CREATE POLICY anchor_batch_read ON anchor_batch FOR SELECT TO mas_runtime USING (true);
-- The proof is visible to whoever may read the credential (holder, guardian, issuing staff):
-- the subquery runs under credential's own policies.
CREATE POLICY credential_anchor_read ON credential_anchor FOR SELECT TO mas_runtime
  USING (EXISTS (SELECT 1 FROM credential c WHERE c.id = credential_anchor.credential_id));

-- Worker: reads only id, digest and issue time of credentials; builds and drives batches.
CREATE POLICY worker_credential_digest ON credential FOR SELECT TO mas_worker USING (true);
CREATE POLICY worker_anchor_batch ON anchor_batch TO mas_worker USING (true) WITH CHECK (true);
CREATE POLICY worker_credential_anchor ON credential_anchor TO mas_worker
  USING (true) WITH CHECK (true);

GRANT SELECT ON anchor_registry, anchor_batch, credential_anchor TO mas_runtime;
GRANT SELECT ON anchor_registry TO mas_worker;
GRANT SELECT (id, digest, issued_at) ON credential TO mas_worker;
GRANT SELECT, INSERT ON anchor_batch, credential_anchor TO mas_worker;
GRANT UPDATE (status, network, contract, tx_hash, block_number, attempts, available_at, last_error,
              submitted_at, anchored_at, checked_at) ON anchor_batch TO mas_worker;
