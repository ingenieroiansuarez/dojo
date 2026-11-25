import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EVENT_CATALOG, isEventType, type EventType } from '@mas/contracts';
import type { PoolClient } from 'pg';

/**
 * Writes domain events in the caller's transaction (transactional outbox). Events are checked
 * against the canonical catalog so an unknown type or missing payload field fails the whole
 * business transaction instead of producing an event nobody can consume.
 */
@Injectable()
export class OutboxService {
  async enqueue(
    client: PoolClient,
    event: { tenantId: string; type: EventType; payload: Record<string, unknown> },
  ): Promise<string> {
    if (!isEventType(event.type)) throw new Error(`Unknown event type ${String(event.type)}`);
    const spec = EVENT_CATALOG[event.type];
    for (const field of spec.payload_required) {
      if (event.payload[field] === undefined)
        throw new Error(`Event ${event.type} requires ${field}`);
    }
    // The id is generated here: the runtime role is write-only on outbox, so RETURNING
    // (which needs SELECT) is not available to it.
    const id = randomUUID();
    await client.query(
      `INSERT INTO outbox (id, tenant_id, event_type, event_version, payload) VALUES ($1, $2, $3, $4, $5)`,
      [id, event.tenantId, event.type, spec.version, event.payload],
    );
    return id;
  }
}
