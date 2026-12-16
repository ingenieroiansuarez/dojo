/**
 * Anchor worker (E01-04, 08_BLOCKCHAIN/design.md). Runs inside the worker process as mas_worker.
 *
 * 1. build: credentials without a proof are grouped into a batch once there are `batchMax` of them
 *    or the oldest has waited `batchWaitMs`. Each gets a fresh random nonce; leaves are shuffled so
 *    the order inside a batch says nothing about issue order. The batch id is random too.
 * 2. submit: pending batches go to the registry. Before sending, the chain is asked whether the
 *    batch id is already there (a crash after sending must not double-anchor): retry by batch id.
 * 3. confirm: a submitted batch is anchored once its receipt is `confirmations` blocks deep and the
 *    registry returns the same root. A dropped or reverted transaction sends it back to pending.
 * 4. reconcile: anchored batches are re-read periodically; a root that vanished (reorg, testnet
 *    reset) sends the batch back to pending under the same id, so the holder's proof stays valid.
 */
import { buildMerkleTree, merkleLeaf, newBatchId, newNonce, ANCHOR_SCHEME } from '@mas/vc';
import { randomInt } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AnchorChain } from './chain';

export interface AnchorWorkerOptions {
  batchMax: number;
  batchWaitMs: number;
  confirmations: number;
  /** A submitted transaction with no receipt after this long is considered dropped. */
  dropAfterMs: number;
  reconcileEveryMs: number;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_ANCHOR_OPTIONS: AnchorWorkerOptions = {
  batchMax: 100,
  batchWaitMs: 60_000,
  confirmations: 2,
  dropAfterMs: 10 * 60_000,
  reconcileEveryMs: 15 * 60_000,
  maxAttempts: 8,
  baseDelayMs: 5_000,
  maxDelayMs: 30 * 60_000,
};

export interface AnchorCounts {
  built: number;
  submitted: number;
  anchored: number;
  requeued: number;
  failed: number;
}

/** pg_try_advisory_xact_lock key: one batch builder at a time. */
const BUILDER_LOCK = 4_806_101;

interface BatchRow {
  id: string;
  root: string;
  status: string;
  tx_hash: string | null;
  attempts: number;
  submitted_at: Date | null;
  block_number: string | null;
  network: string | null;
  contract: string | null;
}

function errorCode(err: unknown): string {
  // RpcError messages are fixed codes; anything else is reduced to its class name.
  if (err instanceof Error && err.name === 'RpcError') return err.message.slice(0, 100);
  return (err instanceof Error ? err.name : 'Error').slice(0, 100);
}

function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

export class AnchorWorker {
  constructor(
    private readonly pool: Pool,
    private readonly chain: AnchorChain | null,
    private readonly options: AnchorWorkerOptions = DEFAULT_ANCHOR_OPTIONS,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async runOnce(): Promise<AnchorCounts> {
    const counts: AnchorCounts = { built: 0, submitted: 0, anchored: 0, requeued: 0, failed: 0 };
    counts.built = await this.build();
    if (!this.chain) return counts;
    await this.submit(counts);
    await this.confirm(counts);
    await this.reconcile(counts);
    return counts;
  }

  /** Builds at most one batch; returns how many credentials it holds. */
  async build(): Promise<number> {
    return this.tx(async (c) => {
      const locked = await c.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock($1) AS ok', [
        BUILDER_LOCK,
      ]);
      if (!locked.rows[0]!.ok) return 0;
      const { rows } = await c.query<{ id: string; digest: string; issued_at: Date }>(
        `SELECT cr.id, cr.digest, cr.issued_at FROM credential cr
          WHERE NOT EXISTS (SELECT 1 FROM credential_anchor ca WHERE ca.credential_id = cr.id)
          ORDER BY cr.issued_at, cr.id LIMIT $1`,
        [this.options.batchMax],
      );
      if (rows.length === 0) return 0;
      const oldest = rows[0]!.issued_at.getTime();
      if (
        rows.length < this.options.batchMax &&
        this.now().getTime() - oldest < this.options.batchWaitMs
      )
        return 0;
      const members = shuffle(rows.map((r) => ({ id: r.id, digest: r.digest, nonce: newNonce() })));
      const leaves = await Promise.all(members.map((m) => merkleLeaf(m.nonce, m.digest)));
      const { root, paths } = await buildMerkleTree(leaves);
      const batchId = newBatchId();
      await c.query(
        `INSERT INTO anchor_batch (id, scheme, root, leaf_count) VALUES ($1, $2, $3, $4)`,
        [batchId, ANCHOR_SCHEME, root, members.length],
      );
      for (let i = 0; i < members.length; i++) {
        await c.query(
          `INSERT INTO credential_anchor (credential_id, batch_id, leaf_index, nonce, path)
           VALUES ($1, $2, $3, $4, $5)`,
          [members[i]!.id, batchId, i, members[i]!.nonce, JSON.stringify(paths[i])],
        );
      }
      return members.length;
    });
  }

  private async submit(counts: AnchorCounts): Promise<void> {
    const chain = this.chain!;
    const reg = chain.registry;
    await this.forEachBatch(`status = 'pending' AND available_at <= now()`, [], async (c, b) => {
      try {
        const existing = await chain.findAnchor(b.id);
        if (existing && existing.root !== b.root) {
          // A random 256-bit id cannot collide by chance; stop rather than overwrite anything.
          await this.fail(c, b, 'batch_id_taken', counts);
          return;
        }
        const txHash = existing ? existing.txHash : await chain.send(b.id, b.root);
        await c.query(
          `UPDATE anchor_batch SET status = 'submitted', network = $2, contract = $3, tx_hash = $4,
                    block_number = NULL, attempts = attempts + 1, last_error = NULL,
                    submitted_at = $5
              WHERE id = $1`,
          [b.id, reg.network, reg.contract, txHash, this.now()],
        );
        counts.submitted += 1;
      } catch (err) {
        await this.retry(c, b, errorCode(err), counts);
      }
    });
  }

  private async confirm(counts: AnchorCounts): Promise<void> {
    const chain = this.chain!;
    await this.forEachBatch(`status = 'submitted'`, [], async (c, b) => {
      try {
        let receipt = await chain.receipt(b.tx_hash!);
        let txHash = b.tx_hash!;
        if (!receipt || !receipt.ok) {
          // Maybe another attempt landed first (e.g. after a crash): trust the event, not our hash.
          const found = await chain.findAnchor(b.id);
          if (found && found.root === b.root) {
            txHash = found.txHash;
            receipt = { ok: true, blockNumber: found.blockNumber };
          }
        }
        if (!receipt) {
          const age = this.now().getTime() - (b.submitted_at?.getTime() ?? 0);
          if (age >= this.options.dropAfterMs) await this.requeue(c, b.id, 'tx_dropped', counts);
          return;
        }
        if (!receipt.ok) {
          await this.retry(c, b, 'tx_reverted', counts);
          return;
        }
        const depth = (await chain.head()) - receipt.blockNumber + 1;
        if (depth < this.options.confirmations) return;
        if ((await chain.rootOf(b.id)) !== b.root) {
          await this.requeue(c, b.id, 'root_missing', counts);
          return;
        }
        await c.query(
          `UPDATE anchor_batch SET status = 'anchored', tx_hash = $2, block_number = $3,
                  anchored_at = $4, checked_at = $4, last_error = NULL
            WHERE id = $1`,
          [b.id, txHash, receipt.blockNumber, this.now()],
        );
        counts.anchored += 1;
      } catch (err) {
        // Chain unreachable: leave it submitted and look again on the next run.
        await c.query('UPDATE anchor_batch SET last_error = $2 WHERE id = $1', [
          b.id,
          errorCode(err),
        ]);
      }
    });
  }

  private async reconcile(counts: AnchorCounts): Promise<void> {
    const chain = this.chain!;
    const reg = chain.registry;
    await this.forEachBatch(
      `status = 'anchored' AND ((network, contract) IS DISTINCT FROM ($1, $2)
       OR checked_at IS NULL OR checked_at <= now() - ($3 || ' milliseconds')::interval)`,
      [reg.network, reg.contract, String(Math.floor(this.options.reconcileEveryMs))],
      async (c, b) => {
        if (b.network !== reg.network || b.contract !== reg.contract) {
          // The registry was rotated (or a local/testnet chain was reset and redeployed):
          // anchor the same root again, under the same batch id, on the active one.
          await this.requeue(c, b.id, 'registry_rotated', counts);
          return;
        }
        try {
          if ((await chain.rootOf(b.id)) === b.root) {
            const found = await chain.findAnchor(b.id);
            await c.query(
              `UPDATE anchor_batch SET checked_at = $2, tx_hash = COALESCE($3, tx_hash),
                      block_number = COALESCE($4, block_number)
                WHERE id = $1`,
              [b.id, this.now(), found?.txHash ?? null, found?.blockNumber ?? null],
            );
            return;
          }
          await this.requeue(c, b.id, 'root_vanished', counts);
        } catch (err) {
          await c.query('UPDATE anchor_batch SET last_error = $2 WHERE id = $1', [
            b.id,
            errorCode(err),
          ]);
        }
      },
    );
  }

  private async requeue(c: PoolClient, id: string, reason: string, counts: AnchorCounts) {
    await c.query(
      `UPDATE anchor_batch SET status = 'pending', tx_hash = NULL, block_number = NULL,
              anchored_at = NULL, available_at = now(), last_error = $2
        WHERE id = $1`,
      [id, reason],
    );
    counts.requeued += 1;
  }

  private async retry(c: PoolClient, b: BatchRow, reason: string, counts: AnchorCounts) {
    const attempts = b.attempts + 1;
    if (attempts >= this.options.maxAttempts) {
      await this.fail(c, b, reason, counts);
      return;
    }
    const delay = Math.min(this.options.maxDelayMs, this.options.baseDelayMs * 2 ** (attempts - 1));
    await c.query(
      `UPDATE anchor_batch SET status = 'pending', tx_hash = NULL, block_number = NULL,
              attempts = $2, last_error = $3,
              available_at = now() + ($4 || ' milliseconds')::interval
        WHERE id = $1`,
      [b.id, attempts, reason, String(delay)],
    );
    counts.requeued += 1;
  }

  private async fail(c: PoolClient, b: BatchRow, reason: string, counts: AnchorCounts) {
    await c.query(
      `UPDATE anchor_batch SET status = 'failed', attempts = attempts + 1, last_error = $2
        WHERE id = $1`,
      [b.id, reason],
    );
    counts.failed += 1;
  }

  /** Locks a few batches at a time (SKIP LOCKED) so several workers never handle the same one. */
  private async forEachBatch(
    where: string,
    params: unknown[],
    handle: (c: PoolClient, b: BatchRow) => Promise<void>,
  ): Promise<void> {
    await this.tx(async (c) => {
      const { rows } = await c.query<BatchRow>(
        `SELECT id, root, status, tx_hash, attempts, submitted_at, block_number, network, contract
           FROM anchor_batch
          WHERE ${where} ORDER BY created_at, id LIMIT 10 FOR UPDATE SKIP LOCKED`,
        params,
      );
      for (const b of rows) await handle(c, b);
    });
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }
}

/** The active registry, as the worker sees it. */
export async function activeRegistry(pool: Pool) {
  const { rows } = await pool.query<{
    network: string;
    contract: string;
    kind: 'testnet' | 'local';
    rpc_url: string | null;
  }>(`SELECT network, contract, kind, rpc_url FROM anchor_registry WHERE retired_at IS NULL`);
  const r = rows[0];
  return r ? { network: r.network, contract: r.contract, kind: r.kind, rpcUrl: r.rpc_url } : null;
}
