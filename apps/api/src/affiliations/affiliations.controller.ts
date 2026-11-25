import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import type { Response } from 'express';
import { Actor, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { DatabaseService } from '../db/database.service';
import { AuditService } from '../platform/audit.service';
import { IdempotencyService } from '../platform/idempotency.service';
import { OutboxService } from '../platform/outbox.service';

export interface AffiliationDecision {
  affiliation_id: string;
  status: 'approved' | 'rejected';
  version: number;
  decided_at: string;
}

function parseBody(body: unknown): { decision: 'approve' | 'reject'; expected_version: number } {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => k !== 'decision' && k !== 'expected_version');
  if (
    extra.length > 0 ||
    (b.decision !== 'approve' && b.decision !== 'reject') ||
    !Number.isInteger(b.expected_version) ||
    (b.expected_version as number) < 1
  ) {
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid decision',
      'decision: approve|reject, expected_version: integer',
    );
  }
  return { decision: b.decision, expected_version: b.expected_version as number };
}

/**
 * First governed write (US01, state_machines.md "Afiliación"). One transaction holds the
 * state change, the audit row, the outbox event and the idempotency record, so either all of
 * them exist or none does.
 */
@Controller('v1/affiliations')
export class AffiliationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  @Post(':id/decision')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor')
  async decide(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AffiliationDecision> {
    const input = parseBody(body);
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<AffiliationDecision>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'decideAffiliation',
          key,
          request: { id, ...input },
        },
        async () => {
          // RLS hides other tenants' rows, so a foreign id is indistinguishable from a missing one.
          const { rows } = await c.query<{
            status: string;
            version: number;
            subject_is_minor: boolean;
            consented: boolean;
          }>(
            `SELECT status, version, subject_is_minor,
                    app.has_consent(identity_id, tenant_id, 'minor_tenant_participation') AS consented
               FROM affiliation WHERE id = $1 FOR UPDATE`,
            [id],
          );
          const current = rows[0];
          if (!current) throw new ProblemException(HttpStatus.NOT_FOUND, 'Affiliation not found');
          if (current.version !== input.expected_version) {
            throw new ProblemException(
              HttpStatus.CONFLICT,
              'Version conflict',
              `current version is ${current.version}`,
            );
          }
          if (current.status !== 'requested') {
            throw new ProblemException(
              HttpStatus.CONFLICT,
              'Invalid transition',
              `affiliation is ${current.status}`,
            );
          }
          // RLS enforces the same rule (affiliation_minor_approval); this gives a clear answer.
          if (input.decision === 'approve' && current.subject_is_minor && !current.consented) {
            throw new ProblemException(
              HttpStatus.CONFLICT,
              'Guardian consent required',
              'a verified guardian must grant minor_tenant_participation to this academy first',
            );
          }
          const status = input.decision === 'approve' ? 'approved' : 'rejected';
          const updated = await c.query<{ version: number; decided_at: Date }>(
            `UPDATE affiliation SET status = $2, version = version + 1, decided_by = $3, decided_at = now()
              WHERE id = $1 RETURNING version, decided_at`,
            [id, status, actor.accountId],
          );
          const u = updated.rows[0]!;
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: `affiliation.${status}`,
            resourceType: 'affiliation',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { from: 'requested', to: status, version: u.version },
          });
          if (status === 'approved') {
            await this.outbox.enqueue(c, {
              tenantId,
              type: 'affiliation.approved',
              payload: { affiliation_id: id },
            });
          }
          return {
            status: 200,
            body: {
              affiliation_id: id,
              status,
              version: u.version,
              decided_at: u.decided_at.toISOString(),
            },
          };
        },
      ),
    );
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }
}
