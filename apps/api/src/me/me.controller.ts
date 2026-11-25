import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { isRole, type AccountContext } from '@mas/contracts';
import { Actor } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { DatabaseService } from '../db/database.service';
import { AuditService } from '../platform/audit.service';

/** Context picker (D07-09): lists only tenants where the account holds a role. */
@Controller('v1/me')
export class MeController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get('contexts')
  async contexts(@Actor() actor: { accountId: string }): Promise<{ items: AccountContext[] }> {
    const items = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<{ tenant_id: string; tenant_name: string; roles: string[] }>(
        `SELECT o.id AS tenant_id, o.name AS tenant_name, array_agg(DISTINCT ra.role ORDER BY ra.role) AS roles
           FROM role_assignment ra JOIN organization o ON o.id = ra.tenant_id
          WHERE ra.account_id = $1
          GROUP BY o.id, o.name ORDER BY o.name`,
        [actor.accountId],
      );
      return rows.map((r) => ({
        tenant_id: r.tenant_id,
        tenant_name: r.tenant_name,
        roles: r.roles.filter(isRole),
      }));
    });
    return { items };
  }

  /**
   * Lifelong passport view (D02-01, D02-08): the caller's affiliations in every academy, plus those
   * of minors they are the verified guardian of. Runs without tenant context; RLS limits the rows.
   */
  @Get('affiliations')
  async affiliations(@Actor() actor: { accountId: string }): Promise<{ items: MyAffiliation[] }> {
    const items = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<MyAffiliation>(
        `${MY_AFFILIATIONS} ORDER BY managed, a.name, af.created_at`,
        [actor.accountId],
      );
      return rows;
    });
    return { items };
  }

  /**
   * D02-08: the holder (or a minor's verified guardian) picks one primary academy among the
   * identity's approved affiliations. The previous primary, if any, is cleared in the same commit.
   */
  @Post('affiliations/:id/primary')
  @HttpCode(HttpStatus.OK)
  async makePrimary(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<MyAffiliation> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const target = (
        await c.query<{
          identity_id: string;
          tenant_id: string;
          status: string;
          is_primary: boolean;
        }>('SELECT identity_id, tenant_id, status, is_primary FROM affiliation WHERE id = $1', [id])
      ).rows[0];
      // Only affiliations of identities the caller may act for are visible (affiliation_own).
      if (!target) throw new ProblemException(HttpStatus.NOT_FOUND, 'Affiliation not found');
      // Serialize primary changes for this identity.
      await c.query('SELECT id FROM affiliation WHERE identity_id = $1 ORDER BY id FOR UPDATE', [
        target.identity_id,
      ]);
      const current = (
        await c.query<{ status: string; is_primary: boolean }>(
          'SELECT status, is_primary FROM affiliation WHERE id = $1',
          [id],
        )
      ).rows[0]!;
      if (current.status !== 'approved')
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Affiliation not approved',
          'only an approved affiliation can be primary',
        );
      if (!current.is_primary) {
        const previous = await c.query<{ id: string }>(
          `UPDATE affiliation SET is_primary = false, version = version + 1
            WHERE identity_id = $1 AND is_primary AND id <> $2 RETURNING id`,
          [target.identity_id, id],
        );
        await c.query(
          'UPDATE affiliation SET is_primary = true, version = version + 1 WHERE id = $1',
          [id],
        );
        await this.audit.record(c, {
          tenantId: target.tenant_id,
          actorAccountId: actor.accountId,
          action: 'affiliation.primary_set',
          resourceType: 'affiliation',
          resourceId: id,
          requestId: req.requestId,
          outcome: 'succeeded',
          details: { replaced_previous: (previous.rowCount ?? 0) > 0 },
        });
      }
      return (
        await c.query<MyAffiliation>(`${MY_AFFILIATIONS} WHERE af.id = $2`, [actor.accountId, id])
      ).rows[0]!;
    });
  }
}

const MY_AFFILIATIONS = `SELECT af.id AS affiliation_id, af.tenant_id, af.academy_id, a.name AS academy_name, af.identity_id,
         mi.display_name AS identity_display_name, (mi.account_id IS DISTINCT FROM $1) AS managed,
         af.status, af.is_primary
    FROM affiliation af
    JOIN academy a ON a.id = af.academy_id
    JOIN martial_identity mi ON mi.id = af.identity_id`;

export interface MyAffiliation {
  affiliation_id: string;
  tenant_id: string;
  academy_id: string;
  academy_name: string;
  identity_id: string;
  identity_display_name: string;
  /** True for a minor managed by the caller as verified guardian. */
  managed: boolean;
  status: string;
  is_primary: boolean;
}
