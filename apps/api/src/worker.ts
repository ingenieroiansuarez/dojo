import { Pool } from 'pg';
import { activeRegistry, AnchorWorker } from './anchoring/anchor-worker';
import { JsonRpcAnchorChain } from './anchoring/chain';
import { loadAnchoringConfig } from './anchoring/config';
import { simulatedNotifications } from './outbox/consumers';
import { DEFAULT_RELAY_OPTIONS, OutboxRelay } from './outbox/outbox-relay';

/**
 * Worker process: outbox relay and, behind CREDENTIAL_ANCHORING, the credential anchor worker.
 * Runs as the mas_worker login (DATABASE_WORKER_URL), never as owner.
 */
async function main(): Promise<void> {
  const env = process.env.MAS_ENV ?? 'local';
  if (!['local', 'test', 'demo'].includes(env)) throw new Error(`MAS_ENV=${env} is not configured`);
  const url = process.env.DATABASE_WORKER_URL;
  if (!url) throw new Error('DATABASE_WORKER_URL is required');
  const pollMs = Number(process.env.OUTBOX_POLL_MS ?? 1000);
  const pool = new Pool({ connectionString: url, max: 2 });
  const log = (line: string) => process.stdout.write(`${line}\n`);
  const relay = new OutboxRelay(pool, [simulatedNotifications(log)], DEFAULT_RELAY_OPTIONS);
  const anchoring = loadAnchoringConfig();
  let anchorWorker: AnchorWorker | null = null;
  const ensureAnchorWorker = async (): Promise<AnchorWorker | null> => {
    if (anchoring.mode === 'off' || anchorWorker) return anchorWorker;
    const registry = await activeRegistry(pool);
    if (!registry || registry.kind !== 'local') return null;
    const chain = await JsonRpcAnchorChain.local(registry, anchoring.rpcUrl!);
    anchorWorker = new AnchorWorker(pool, chain, anchoring.options);
    log(
      JSON.stringify({
        ts: new Date().toISOString(),
        msg: 'anchoring_on',
        network: registry.network,
      }),
    );
    return anchorWorker;
  };

  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  while (!stopping) {
    try {
      const counts = await relay.runOnce();
      if (counts.published + counts.retried + counts.dead > 0) {
        log(JSON.stringify({ ts: new Date().toISOString(), msg: 'outbox_batch', ...counts }));
      }
    } catch (err) {
      log(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: 'error',
          msg: 'outbox_batch_failed',
          error: err instanceof Error ? err.name : 'Error',
        }),
      );
    }
    try {
      const worker = await ensureAnchorWorker();
      const counts = worker ? await worker.runOnce() : null;
      if (counts && Object.values(counts).some((n) => n > 0)) {
        log(JSON.stringify({ ts: new Date().toISOString(), msg: 'anchor_batch', ...counts }));
      }
    } catch (err) {
      log(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: 'error',
          msg: 'anchor_run_failed',
          error: err instanceof Error ? err.name : 'Error',
        }),
      );
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  await pool.end();
}

void main();
