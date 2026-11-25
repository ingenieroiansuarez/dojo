/** Audited replay of a dead-lettered outbox event: pnpm --filter @mas/api outbox:replay <id> <who> <reason> */
import { Pool } from 'pg';
import { OutboxRelay } from '../src/outbox/outbox-relay';

async function main(): Promise<void> {
  const [eventId, requestedBy, ...reason] = process.argv.slice(2);
  if (!eventId || !requestedBy || reason.length === 0)
    throw new Error('usage: outbox-replay <event-id> <requested-by> <reason>');
  const pool = new Pool({ connectionString: process.env.DATABASE_WORKER_URL });
  try {
    await new OutboxRelay(pool, []).replay(eventId, requestedBy, reason.join(' '));
    console.log(`replayed ${eventId}`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
