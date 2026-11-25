import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import { Actor, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { DatabaseService } from '../db/database.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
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

export interface GuardianLinkStaffView {
  link_id: string;
  minor_identity_id: string;
  status: 'pending' | 'verified' | 'revoked';
  created_at: string;
  expires_at: string;
  verified_at: string | null;
  revoked_at: string | null;
}

/** Closed list, so the audit log never holds free text (and no PII typed by staff). */
export const STAFF_REVOKE_REASONS = [
  'verification_error',
  'guardian_request',
  'legal_order',
  'other',
] as const;
type StaffRevokeReason = (typeof STAFF_REVOKE_REASONS)[number];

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
    private readonly outbox: OutboxService,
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
        // The affiliation carries the minor flag, so no consent is needed to issue the first code.
        `SELECT 1 FROM affiliation WHERE identity_id = $1 AND subject_is_minor AND status = 'approved'`,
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
      // While still authorized, end the consents this guardian gave on the strength of this link.
      // (They would stop counting anyway: app.has_consent() requires the link to be verified.)
      const ended = await c.query<{ id: string; tenant_id: string }>(
        `UPDATE consent SET status = 'revoked', revoked_by = app.current_account(), revoked_at = now(),
                end_reason = 'guardian_removed'
          WHERE guardian_link_id = $1 AND status = 'granted'
            AND EXISTS (SELECT 1 FROM guardian_link g WHERE g.id = $1
                          AND g.guardian_account_id = app.current_account() AND g.status = 'verified')
          RETURNING id, tenant_id`,
        [id],
      );
      // Recorded before the link goes: afterwards the guardian can no longer see these consents.
      for (const consent of ended.rows) {
        await this.audit.record(c, {
          tenantId: consent.tenant_id,
          actorAccountId: actor.accountId,
          action: 'consent.revoked',
          resourceType: 'consent',
          resourceId: consent.id,
          requestId: req.requestId,
          outcome: 'succeeded',
          details: { reason: 'guardian_removed' },
        });
        await this.outbox.enqueue(c, {
          tenantId: consent.tenant_id,
          type: 'consent.revoked',
          payload: { consent_id: consent.id },
        });
      }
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

  /** Staff of the link's tenant list the links of one minor (to revoke a mistaken verification). */
  @Get()
  @Roles('owner', 'instructor', 'reception')
  async list(
    @Query('minor_identity_id') minor: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ items: GuardianLinkStaffView[] }> {
    const minorId = optionalUuid(minor, 'minor_identity_id');
    if (!minorId)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid query',
        'minor_identity_id required',
      );
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        const { rows } = await c.query<{
          id: string;
          minor_identity_id: string;
          status: GuardianLinkStaffView['status'];
          created_at: Date;
          expires_at: Date;
          verified_at: Date | null;
          revoked_at: Date | null;
        }>(
          `SELECT id, minor_identity_id, status, created_at, expires_at, verified_at, revoked_at
             FROM guardian_link WHERE minor_identity_id = $1 ORDER BY created_at DESC LIMIT 50`,
          [minorId],
        );
        return {
          items: rows.map((r) => ({
            link_id: r.id,
            minor_identity_id: r.minor_identity_id,
            status: r.status,
            created_at: r.created_at.toISOString(),
            expires_at: r.expires_at.toISOString(),
            verified_at: r.verified_at?.toISOString() ?? null,
            revoked_at: r.revoked_at?.toISOString() ?? null,
          })),
        };
      },
    );
  }

  /**
   * Staff of the tenant that issued the link revoke it (pending or verified), with a coded reason.
   * The guardian immediately loses access to the minor (RLS reads only verified links).
   */
  @Post(':id/staff-revoke')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor', 'reception')
  async staffRevoke(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<{ link_id: string; status: 'revoked' }> {
    const b = objectBody(body, ['reason']);
    if (!STAFF_REVOKE_REASONS.includes(b.reason as StaffRevokeReason))
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        `reason must be one of ${STAFF_REVOKE_REASONS.join(', ')}`,
      );
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const { rows } = await c.query<{ previous: string }>(
        `UPDATE guardian_link g SET status = 'revoked', revoked_at = now()
           FROM (SELECT id, status FROM guardian_link WHERE id = $1 FOR UPDATE) old
          WHERE g.id = old.id AND g.status IN ('pending', 'verified')
          RETURNING old.status AS previous`,
        [id],
      );
      // Unknown, other-tenant and already revoked links answer the same.
      if (!rows[0]) throw new ProblemException(HttpStatus.NOT_FOUND, 'Guardian link not found');
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'guardian_link.revoked_by_staff',
        resourceType: 'guardian_link',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { reason: b.reason as StaffRevokeReason, previous_status: rows[0].previous },
      });
      return { link_id: id, status: 'revoked' };
    });
  }
}
