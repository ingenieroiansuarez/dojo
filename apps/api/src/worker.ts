import { Pool } from 'pg';
import { simulatedNotifications } from './outbox/consumers';
import { DEFAULT_RELAY_OPTIONS, OutboxRelay } from './outbox/outbox-relay';

/** Outbox relay process. Runs as the mas_worker login (DATABASE_WORKER_URL), never as owner. */
async function main(): Promise<void> {
  const env = process.env.MAS_ENV ?? 'local';
  if (!['local', 'test', 'demo'].includes(env)) throw new Error(`MAS_ENV=${env} is not configured`);
  const url = process.env.DATABASE_WORKER_URL;
  if (!url) throw new Error('DATABASE_WORKER_URL is required');
  const pollMs = Number(process.env.OUTBOX_POLL_MS ?? 1000);
  const pool = new Pool({ connectionString: url, max: 2 });
  const log = (line: string) => process.stdout.write(`${line}\n`);
  const relay = new OutboxRelay(pool, [simulatedNotifications(log)], DEFAULT_RELAY_OPTIONS);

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
    await new Promise((r) => setTimeout(r, pollMs));
  }
  await pool.end();
}

void main();
