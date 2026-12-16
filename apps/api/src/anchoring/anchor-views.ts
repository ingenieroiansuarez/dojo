/** Read side of anchoring for the runtime role (E01-04, migration 0019). */
import { ANCHOR_SCHEME, type AnchorProof, type AnchorRegistry, type MerkleStep } from '@mas/vc';
import type { PoolClient } from 'pg';

export type AnchorStatus = 'not_batched' | 'pending' | 'anchored';

/** Every registry ever published, never truncated, like the issuer key history. */
export async function loadAnchorRegistries(c: PoolClient): Promise<AnchorRegistry[]> {
  const { rows } = await c.query<{
    network: string;
    contract: string;
    kind: 'testnet' | 'local';
    rpc_url: string | null;
    active_from: Date;
    retired_at: Date | null;
  }>(
    `SELECT network, contract, kind, rpc_url, active_from, retired_at
       FROM anchor_registry ORDER BY active_from DESC`,
  );
  return rows.map((r) => ({
    network: r.network,
    kind: r.kind,
    contract: r.contract,
    rpcUrl: r.rpc_url,
    activeFrom: r.active_from.toISOString(),
    retiredAt: r.retired_at ? r.retired_at.toISOString() : null,
  }));
}

/**
 * The holder's anchor proof, or undefined before the credential is batched. `chain` is set only
 * once the batch is anchored; a pending batch still gives a proof the verifier reports as pending.
 */
export async function loadAnchorProof(
  c: PoolClient,
  credentialId: string,
): Promise<{ status: AnchorStatus; proof?: AnchorProof }> {
  const row = (
    await c.query<{
      batch_id: string;
      nonce: string;
      path: MerkleStep[];
      root: string;
      status: string;
      network: string | null;
      contract: string | null;
      tx_hash: string | null;
      block_number: string | null;
      kind: 'testnet' | 'local' | null;
      digest: string;
    }>(
      `SELECT ca.batch_id, ca.nonce, ca.path, b.root, b.status, b.network, b.contract, b.tx_hash,
              b.block_number, r.kind, cr.digest
         FROM credential_anchor ca
         JOIN credential cr ON cr.id = ca.credential_id
         JOIN anchor_batch b ON b.id = ca.batch_id
         LEFT JOIN anchor_registry r ON r.network = b.network AND r.contract = b.contract
        WHERE ca.credential_id = $1`,
      [credentialId],
    )
  ).rows[0];
  if (!row) return { status: 'not_batched' };
  const anchored = row.status === 'anchored' && row.kind && row.tx_hash && row.block_number;
  return {
    status: anchored ? 'anchored' : 'pending',
    proof: {
      scheme: ANCHOR_SCHEME,
      batchId: row.batch_id,
      nonce: row.nonce,
      digest: row.digest,
      path: row.path,
      root: row.root,
      chain: anchored
        ? {
            network: row.network!,
            kind: row.kind!,
            contract: row.contract!,
            txHash: row.tx_hash!,
            blockNumber: Number(row.block_number),
          }
        : null,
    },
  };
}
