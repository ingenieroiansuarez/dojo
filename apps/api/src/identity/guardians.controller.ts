import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import { Actor, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { DatabaseService } from '../db/database.service';
import { AuditService } from '../platform/audit.service';
import { newSecret, objectBody, optionalUuid, presentSecret } from './secrets';

export interface GuardianLinkCreated {
  link_id: string;
  minor_identity_id: string;
  code: string;
  expires_at: string;
}

export interface GuardianLinkView {
  link_id: string;
  minor_identity_id: string;
  minor_display_name: string;
  status: 'verified' | 'revoked';
}

const INVALID = 'Guardian code not valid';

/**
 * D01-05 / US12: a guardian link is confirmed by tenant staff who verified the adult in person,
 * then claimed by that adult's own account. Only verified guardians can act for a minor.
 */
@Controller('v1/guardian-links')
export class GuardiansController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @Roles('owner', 'instructor', 'reception')
  async create(
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<GuardianLinkCreated> {
    const b = objectBody(body, ['minor_identity_id']);
    const minorId = optionalUuid(b.minor_identity_id, 'minor_identity_id');
    if (!minorId)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'minor_identity_id required',
      );
    const tenantId = actor.tenant.tenantId;
    const { secret, hash } = newSecret();
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const minor = await c.query(
        `SELECT 1 FROM martial_identity mi JOIN affiliation af ON af.identity_id = mi.id
          WHERE mi.id = $1 AND mi.is_minor AND af.status = 'approved'`,
        [minorId],
      );
      // Same answer for unknown ids, adults and minors of other tenants.
      if (minor.rowCount === 0) throw new ProblemException(HttpStatus.NOT_FOUND, 'Minor not found');
      const { rows } = await c.query<{ id: string; expires_at: Date }>(
        `INSERT INTO guardian_link (tenant_id, minor_identity_id, code_hash, created_by, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '72 hours') RETURNING id, expires_at`,
        [tenantId, minorId, hash, actor.accountId],
      );
      const link = rows[0]!;
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'guardian_link.created',
        resourceType: 'guardian_link',
        resourceId: link.id,
        requestId: req.requestId,
        outcome: 'succeeded',
      });
      return {
        link_id: link.id,
        minor_identity_id: minorId,
        code: secret,
        expires_at: link.expires_at.toISOString(),
      };
    });
  }

  @Post('claim')
  @HttpCode(HttpStatus.OK)
  async claim(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<GuardianLinkView> {
    const b = objectBody(body, ['code']);
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      await presentSecret(c, b.code, INVALID);
      const link = (
        await c.query<{
          id: string;
          tenant_id: string;
          minor_identity_id: string;
          claimant_is_minor: boolean;
        }>(
          // Guardians are adults: any account that owns a minor identity (this one or another) is refused.
          `SELECT g.id, g.tenant_id, g.minor_identity_id,
                  EXISTS (SELECT 1 FROM martial_identity mi
                           WHERE mi.account_id = app.current_account() AND mi.is_minor) AS claimant_is_minor
             FROM guardian_link g
            WHERE g.code_hash = app.secret_hash() AND g.status = 'pending' AND g.expires_at > now()`,
        )
      ).rows[0];
      if (!link) throw new ProblemException(HttpStatus.NOT_FOUND, INVALID);
      if (link.claimant_is_minor)
        throw new ProblemException(HttpStatus.FORBIDDEN, 'A minor cannot be a guardian');
      const updated = await c.query(
        `UPDATE guardian_link SET guardian_account_id = app.current_account(), status = 'verified', verified_at = now()
          WHERE id = $1 AND code_hash = app.secret_hash() AND status = 'pending'`,
        [link.id],
      );
      if (updated.rowCount === 0) throw new ProblemException(HttpStatus.NOT_FOUND, INVALID);
      await this.audit.record(c, {
        tenantId: link.tenant_id,
        actorAccountId: actor.accountId,
        action: 'guardian_link.verified',
        resourceType: 'guardian_link',
        resourceId: link.id,
        requestId: req.requestId,
        outcome: 'succeeded',
      });
      const minor = await c.query<{ display_name: string }>(
        'SELECT display_name FROM martial_identity WHERE id = $1',
        [link.minor_identity_id],
      );
      return {
        link_id: link.id,
        minor_identity_id: link.minor_identity_id,
        minor_display_name: minor.rows[0]!.display_name,
        status: 'verified',
      };
    });
  }

  /** The guardian can always withdraw (state_machines: revocable). Staff revocation comes next. */
  @Post(':id/revoke')
  @HttpCode(HttpStatus.OK)
  async revoke(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<{ link_id: string; status: 'revoked' }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<{ tenant_id: string }>(
        `UPDATE guardian_link SET status = 'revoked', revoked_at = now()
          WHERE id = $1 AND guardian_account_id = app.current_account() AND status = 'verified'
          RETURNING tenant_id`,
        [id],
      );
      if (!rows[0]) throw new ProblemException(HttpStatus.NOT_FOUND, 'Guardian link not found');
      await this.audit.record(c, {
        tenantId: rows[0].tenant_id,
        actorAccountId: actor.accountId,
        action: 'guardian_link.revoked',
        resourceType: 'guardian_link',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
      });
      return { link_id: id, status: 'revoked' };
    });
  }
}
