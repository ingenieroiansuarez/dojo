import type { Pool, PoolClient } from 'pg';

export interface OutboxEvent {
  id: string;
  tenant_id: string | null;
  event_type: string;
  event_version: number;
  payload: Record<string, unknown>;
  occurred_at: Date;
  attempts: number;
}

export interface OutboxConsumer {
  /** Stable name; stored in the inbox to make the handler idempotent under redelivery. */
  name: string;
  handles: readonly string[];
  handle(event: OutboxEvent): Promise<void>;
}

export interface RelayOptions {
  batchSize: number;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RELAY_OPTIONS: RelayOptions = {
  batchSize: 50,
  maxAttempts: 8,
  baseDelayMs: 1_000,
  maxDelayMs: 5 * 60_000,
};

export function backoffMs(
  attempt: number,
  o: Pick<RelayOptions, 'baseDelayMs' | 'maxDelayMs'>,
): number {
  return Math.min(o.maxDelayMs, o.baseDelayMs * 2 ** Math.max(0, attempt - 1));
}

/**
 * Outbox relay (architecture.md): at-least-once delivery, one inbox row per (consumer, event),
 * exponential backoff, dead-letter after maxAttempts, audited manual replay. Uses SKIP LOCKED so
 * several workers can run without double-processing a batch. Connects as the mas_worker role.
 */
export class OutboxRelay {
  constructor(
    private readonly pool: Pool,
    private readonly consumers: readonly OutboxConsumer[],
    private readonly options: RelayOptions = DEFAULT_RELAY_OPTIONS,
  ) {
    const names = consumers.map((c) => c.name);
    if (new Set(names).size !== names.length) throw new Error('Consumer names must be unique');
  }

  /** Processes one batch. Returns counts for observability (no payloads). */
  async runOnce(): Promise<{ published: number; retried: number; dead: number }> {
    const client = await this.pool.connect();
    const counts = { published: 0, retried: 0, dead: 0 };
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<OutboxEvent>(
        `SELECT id, tenant_id, event_type, event_version, payload, occurred_at, attempts FROM outbox
          WHERE status = 'pending' AND available_at <= now()
          ORDER BY occurred_at, id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [this.options.batchSize],
      );
      for (const event of rows) {
        const outcome = await this.deliver(client, event);
        counts[outcome] += 1;
      }
      await client.query('COMMIT');
      return counts;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async deliver(
    client: PoolClient,
    event: OutboxEvent,
  ): Promise<'published' | 'retried' | 'dead'> {
    let failure: unknown;
    for (const consumer of this.consumers.filter((c) => c.handles.includes(event.event_type))) {
      const done = await client.query('SELECT 1 FROM inbox WHERE consumer = $1 AND event_id = $2', [
        consumer.name,
        event.id,
      ]);
      if (done.rowCount) continue;
      try {
        await client.query('SAVEPOINT consumer');
        await consumer.handle(event);
        await client.query('INSERT INTO inbox (consumer, event_id) VALUES ($1, $2)', [
          consumer.name,
          event.id,
        ]);
        await client.query('RELEASE SAVEPOINT consumer');
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT consumer');
        failure = err;
        break;
      }
    }
    if (failure === undefined) {
      await client.query(
        `UPDATE outbox SET status = 'published', published_at = now(), last_error = NULL WHERE id = $1`,
        [event.id],
      );
      return 'published';
    }
    const attempts = event.attempts + 1;
    // Error class only: messages may echo payload data.
    const lastError = (failure instanceof Error ? failure.name : 'Error').slice(0, 100);
    if (attempts >= this.options.maxAttempts) {
      await client.query(
        `UPDATE outbox SET status = 'dead', attempts = $2, last_error = $3 WHERE id = $1`,
        [event.id, attempts, lastError],
      );
      return 'dead';
    }
    await client.query(
      `UPDATE outbox SET attempts = $2, last_error = $3, available_at = now() + ($4 || ' milliseconds')::interval WHERE id = $1`,
      [event.id, attempts, lastError, String(backoffMs(attempts, this.options))],
    );
    return 'retried';
  }

  /** Re-queues a dead-lettered event and records who asked and why (append-only). */
  async replay(eventId: string, requestedBy: string, reason: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `UPDATE outbox SET status = 'pending', attempts = 0, available_at = now() WHERE id = $1 AND status = 'dead'`,
        [eventId],
      );
      if (res.rowCount !== 1) throw new Error('Only dead-lettered events can be replayed');
      await client.query(
        'INSERT INTO outbox_replay (event_id, requested_by, reason) VALUES ($1, $2, $3)',
        [eventId, requestedBy, reason],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
