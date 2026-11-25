import { Client, Pool } from 'pg';
import { OutboxConsumer, OutboxEvent, OutboxRelay } from '../../src/outbox/outbox-relay';
import { asOwner, TENANT_A } from './helpers';

const workerUrl = () => {
  const url = process.env.DATABASE_WORKER_URL;
  if (!url) throw new Error('DATABASE_WORKER_URL is required for integration tests');
  return url;
};

async function cleanOutbox(): Promise<void> {
  await asOwner(async (c) => {
    await c.query('DELETE FROM inbox');
    await c.query('DELETE FROM outbox WHERE id NOT IN (SELECT event_id FROM outbox_replay)');
    await c.query(
      `UPDATE outbox SET status = 'published' WHERE id IN (SELECT event_id FROM outbox_replay)`,
    );
  });
}

async function addEvent(type = 'affiliation.approved'): Promise<string> {
  const { rows } = await asOwner((c) =>
    c.query<{ id: string }>(
      `INSERT INTO outbox (tenant_id, event_type, event_version, payload) VALUES ($1, $2, 1, $3) RETURNING id`,
      [TENANT_A, type, { affiliation_id: '3a000000-0000-4000-8000-000000000007' }],
    ),
  );
  return rows[0]!.id;
}

const row = (id: string) =>
  asOwner(
    async (c) =>
      (await c.query('SELECT status, attempts, last_error FROM outbox WHERE id = $1', [id]))
        .rows[0],
  );

function recorder(name = 'test.recorder', fail = 0): OutboxConsumer & { seen: string[] } {
  let failures = fail;
  const seen: string[] = [];
  return {
    name,
    handles: ['affiliation.approved'],
    seen,
    async handle(e: OutboxEvent) {
      if (failures > 0) {
        failures -= 1;
        throw new TypeError('boom with payload 3a000000-0000-4000-8000-000000000007');
      }
      seen.push(e.id);
    },
  };
}

describe('Outbox relay (mas_worker role)', () => {
  let pool: Pool;
  const fast = { batchSize: 50, maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0 };

  beforeAll(() => {
    pool = new Pool({ connectionString: workerUrl(), max: 4 });
  });
  afterAll(async () => pool.end());
  beforeEach(cleanOutbox);

  it('publishes pending events and records one inbox row per consumer', async () => {
    const id = await addEvent();
    const a = recorder('test.a');
    const b = recorder('test.b');
    await expect(new OutboxRelay(pool, [a, b], fast).runOnce()).resolves.toEqual({
      published: 1,
      retried: 0,
      dead: 0,
    });
    expect(a.seen).toEqual([id]);
    expect(b.seen).toEqual([id]);
    expect(await row(id)).toMatchObject({ status: 'published', attempts: 0 });
  });

  it('redelivery does not re-run a consumer that already processed the event (inbox)', async () => {
    const id = await addEvent();
    const a = recorder('test.a');
    const relay = new OutboxRelay(pool, [a], fast);
    await relay.runOnce();
    await asOwner((c) => c.query(`UPDATE outbox SET status = 'pending' WHERE id = $1`, [id]));
    await relay.runOnce();
    expect(a.seen).toEqual([id]);
    expect(await row(id)).toMatchObject({ status: 'published' });
  });

  it('a failing consumer is retried with backoff, without re-running consumers that succeeded', async () => {
    const id = await addEvent();
    const ok = recorder('test.ok');
    const flaky = recorder('test.flaky', 1);
    const relay = new OutboxRelay(pool, [ok, flaky], fast);
    await expect(relay.runOnce()).resolves.toEqual({ published: 0, retried: 1, dead: 0 });
    expect(await row(id)).toEqual({ status: 'pending', attempts: 1, last_error: 'TypeError' });
    await expect(relay.runOnce()).resolves.toEqual({ published: 1, retried: 0, dead: 0 });
    expect(ok.seen).toEqual([id]);
    expect(flaky.seen).toEqual([id]);
  });

  it('respects the backoff delay before retrying', async () => {
    const id = await addEvent();
    const relay = new OutboxRelay(pool, [recorder('test.slow', 5)], {
      ...fast,
      baseDelayMs: 60_000,
      maxDelayMs: 60_000,
    });
    await relay.runOnce();
    await expect(relay.runOnce()).resolves.toEqual({ published: 0, retried: 0, dead: 0 });
    expect(await row(id)).toMatchObject({ attempts: 1 });
  });

  it('dead-letters after maxAttempts and stores only the error class (no payload data)', async () => {
    const id = await addEvent();
    const relay = new OutboxRelay(pool, [recorder('test.broken', 99)], fast);
    for (let i = 0; i < 3; i++) await relay.runOnce();
    expect(await row(id)).toEqual({ status: 'dead', attempts: 3, last_error: 'TypeError' });
    await expect(relay.runOnce()).resolves.toEqual({ published: 0, retried: 0, dead: 0 });
  });

  it('replay re-queues a dead event once, with an append-only record', async () => {
    const id = await addEvent();
    const broken = new OutboxRelay(pool, [recorder('test.broken', 99)], fast);
    for (let i = 0; i < 3; i++) await broken.runOnce();
    await broken.replay(id, 'ops-demo', 'consumer fixed in test');
    await expect(broken.replay(id, 'ops-demo', 'twice')).rejects.toThrow(/Only dead-lettered/);
    const fixed = recorder('test.broken');
    await new OutboxRelay(pool, [fixed], fast).runOnce();
    expect(fixed.seen).toEqual([id]);
    const replays = await asOwner((c) =>
      c.query('SELECT requested_by, reason FROM outbox_replay WHERE event_id = $1', [id]),
    );
    expect(replays.rows).toEqual([{ requested_by: 'ops-demo', reason: 'consumer fixed in test' }]);
    await expect(asOwner((c) => c.query('DELETE FROM outbox_replay'))).rejects.toThrow(
      /append-only/,
    );
  });

  it('concurrent relays never deliver the same event twice (SKIP LOCKED)', async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, () => addEvent()));
    const shared = recorder('test.shared');
    const slow: OutboxConsumer = {
      ...shared,
      async handle(e) {
        await new Promise((r) => setTimeout(r, 20));
        await shared.handle(e);
      },
    };
    const r1 = new OutboxRelay(pool, [slow], { ...fast, batchSize: 4 });
    const r2 = new OutboxRelay(pool, [slow], { ...fast, batchSize: 4 });
    for (let i = 0; i < 3; i++) await Promise.all([r1.runOnce(), r2.runOnce()]);
    expect([...shared.seen].sort()).toEqual([...ids].sort());
  });

  it('worker role is not privileged and cannot read user data or audit', async () => {
    const c = new Client({ connectionString: workerUrl() });
    await c.connect();
    try {
      const r = await c.query(
        'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
      );
      expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
      for (const t of [
        'audit_log',
        'affiliation',
        'martial_identity',
        'account',
        'idempotency_key',
      ]) {
        await expect(c.query(`SELECT 1 FROM ${t} LIMIT 1`)).rejects.toThrow(/permission denied/);
      }
      await expect(c.query(`UPDATE outbox SET payload = '{}'`)).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await c.end();
    }
  });
});
