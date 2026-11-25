import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';

export interface AuditEntry {
  /** null only for global data outside any tenant (e.g. the identity profile). */
  tenantId: string | null;
  actorAccountId: string;
  action: `${string}.${string}`;
  resourceType: string;
  resourceId: string;
  requestId?: string;
  outcome: 'succeeded' | 'denied' | 'failed';
  /** Identifiers and enumerations only. Never names, tokens or free text. */
  details?: Record<string, string | number | boolean>;
}

/** Append-only audit trail written in the same transaction as the change it describes. */
@Injectable()
export class AuditService {
  async record(client: PoolClient, e: AuditEntry): Promise<void> {
    await client.query(
      `INSERT INTO audit_log (tenant_id, actor_account_id, action, resource_type, resource_id, request_id, outcome, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        e.tenantId,
        e.actorAccountId,
        e.action,
        e.resourceType,
        e.resourceId,
        e.requestId ?? null,
        e.outcome,
        e.details ?? {},
      ],
    );
  }
}
