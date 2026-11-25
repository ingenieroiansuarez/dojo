import {
  Body,
  Controller,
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
import type { PoolClient } from 'pg';
import { Actor, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { DatabaseService } from '../db/database.service';
import { AuditService } from '../platform/audit.service';
import { intInRange, newSecret, objectBody, optionalUuid, presentSecret } from './secrets';

export interface InvitationCreated {
  invitation_id: string;
  academy_id: string;
  token: string;
  max_uses: number;
  expires_at: string;
}

export interface AffiliationRequestResult {
  affiliation_id: string;
  academy_id: string;
  academy_name: string;
  identity_id: string;
  status: string;
}

const INVALID = 'Invitation not valid';

/**
 * D01-04: staff invite into an academy with a one-time secret; the invitee requests affiliation
 * with it. The request is only a request: approval stays with authorized staff (state_machines).
 */
@Controller('v1')
export class InvitationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Post('academies/:academyId/invitations')
  @Roles('owner', 'instructor', 'reception')
  async create(
    @Param('academyId', new ParseUUIDPipe({ version: '4' })) academyId: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<InvitationCreated> {
    const b = objectBody(body ?? {}, ['max_uses', 'expires_in_hours']);
    const maxUses = intInRange(b.max_uses, 1, 500, 1, 'max_uses');
    const hours = intInRange(b.expires_in_hours, 1, 720, 168, 'expires_in_hours');
    const tenantId = actor.tenant.tenantId;
    const { secret, hash } = newSecret();
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const academy = await c.query('SELECT 1 FROM academy WHERE id = $1', [academyId]);
      if (academy.rowCount === 0)
        throw new ProblemException(HttpStatus.NOT_FOUND, 'Academy not found');
      const { rows } = await c.query<{ id: string; expires_at: Date }>(
        `INSERT INTO academy_invitation (tenant_id, academy_id, token_hash, created_by, max_uses, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6)) RETURNING id, expires_at`,
        [tenantId, academyId, hash, actor.accountId, maxUses, hours],
      );
      const inv = rows[0]!;
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'invitation.created',
        resourceType: 'academy_invitation',
        resourceId: inv.id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { max_uses: maxUses, expires_in_hours: hours },
      });
      return {
        invitation_id: inv.id,
        academy_id: academyId,
        token: secret,
        max_uses: maxUses,
        expires_at: inv.expires_at.toISOString(),
      };
    });
  }

  /**
   * Redeem outside any tenant context. Naturally idempotent: an identity that already has an
   * affiliation with the academy gets it back (200) without consuming a use.
   */
  @Post('invitations/redeem')
  @HttpCode(HttpStatus.OK)
  async redeem(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AffiliationRequestResult> {
    const b = objectBody(body, ['token', 'identity_id']);
    const requestedIdentity = optionalUuid(b.identity_id, 'identity_id');
    const run = () =>
      this.db.withContext({ accountId: actor.accountId }, (c) =>
        this.redeemIn(c, b.token, requestedIdentity, actor.accountId, req.requestId),
      );
    let result: { created: boolean; body: AffiliationRequestResult };
    try {
      result = await run();
    } catch (err) {
      // A concurrent redeem by the same identity won the unique constraint: return its row.
      if ((err as { code?: string }).code !== '23505') throw err;
      result = await run();
    }
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.body;
  }

  private async redeemIn(
    c: PoolClient,
    token: unknown,
    requestedIdentity: string | undefined,
    accountId: string,
    requestId: string | undefined,
  ): Promise<{ created: boolean; body: AffiliationRequestResult }> {
    await presentSecret(c, token, INVALID);
    // FOR UPDATE serializes concurrent redeems of one token, so the existing-affiliation check
    // below always sees a request committed by a parallel call (idempotent 200, never a false 404).
    const inv = (
      await c.query<{ tenant_id: string; academy_id: string; academy_name: string }>(
        `SELECT i.tenant_id, i.academy_id, a.name AS academy_name
           FROM academy_invitation i JOIN academy a ON a.id = i.academy_id
          WHERE i.token_hash = app.secret_hash() AND i.revoked_at IS NULL AND i.expires_at > now()
            FOR UPDATE OF i`,
      )
    ).rows[0];
    if (!inv) throw new ProblemException(HttpStatus.NOT_FOUND, INVALID);

    // Whose request: the caller's own adult identity, or a minor they are the verified guardian of.
    const identity = (
      await c.query<{ id: string; own: boolean }>(
        requestedIdentity
          ? `SELECT id, coalesce(account_id = app.current_account(), false) AS own
               FROM martial_identity WHERE id = $1 AND app.may_act_for(id)`
          : `SELECT id, true AS own FROM martial_identity
              WHERE account_id = $1 AND app.may_act_for(id)`,
        [requestedIdentity ?? accountId],
      )
    ).rows[0];
    if (!identity) {
      throw new ProblemException(
        HttpStatus.FORBIDDEN,
        'Cannot request for this identity',
        'Minors are requested by their verified guardian',
      );
    }

    const existing = (
      await c.query<{ id: string; status: string }>(
        'SELECT id, status FROM affiliation WHERE tenant_id = $1 AND academy_id = $2 AND identity_id = $3',
        [inv.tenant_id, inv.academy_id, identity.id],
      )
    ).rows[0];
    const body = (id: string, status: string): AffiliationRequestResult => ({
      affiliation_id: id,
      academy_id: inv.academy_id,
      academy_name: inv.academy_name,
      identity_id: identity.id,
      status,
    });
    if (existing) return { created: false, body: body(existing.id, existing.status) };

    const used = await c.query(
      `UPDATE academy_invitation SET uses = uses + 1
        WHERE token_hash = app.secret_hash() AND uses < max_uses AND revoked_at IS NULL AND expires_at > now()`,
    );
    if (used.rowCount === 0) throw new ProblemException(HttpStatus.NOT_FOUND, INVALID);
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO affiliation (tenant_id, academy_id, identity_id, status)
       VALUES ($1, $2, $3, 'requested') RETURNING id`,
      [inv.tenant_id, inv.academy_id, identity.id],
    );
    const id = rows[0]!.id;
    await this.audit.record(c, {
      tenantId: inv.tenant_id,
      actorAccountId: accountId,
      action: 'affiliation.requested',
      resourceType: 'affiliation',
      resourceId: id,
      requestId,
      outcome: 'succeeded',
      details: { on_behalf_of_minor: !identity.own },
    });
    return { created: true, body: body(id, 'requested') };
  }
}
