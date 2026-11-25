import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Actor } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { DatabaseService } from '../db/database.service';
import { objectBody, optionalUuid } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';

export const EXPERIENCE = ['none', 'lt_1y', 'y1_3', 'y3_5', 'gt_5y'] as const;
export type Experience = (typeof EXPERIENCE)[number];

export interface DisciplineProfile {
  identity_id: string;
  identity_display_name: string;
  /** True for a minor managed by the caller as verified guardian. */
  managed: boolean;
  disciplines: {
    discipline_code: string;
    experience: Experience;
    /** Always 'self_declared': never a rank and never verified. */
    source: 'self_declared';
    updated_at: string;
  }[];
}

const PROFILE = `SELECT mi.id AS identity_id, mi.display_name AS identity_display_name,
         (mi.account_id IS DISTINCT FROM $1) AS managed,
         COALESCE(jsonb_agg(jsonb_build_object(
           'discipline_code', d.discipline_code, 'experience', d.experience,
           'source', d.source, 'updated_at', d.updated_at)
           ORDER BY d.discipline_code) FILTER (WHERE d.identity_id IS NOT NULL), '[]') AS disciplines
    FROM martial_identity mi
    LEFT JOIN identity_discipline d ON d.identity_id = mi.id`;

const CODE = /^[a-z][a-z0-9_]{1,31}$/;

/**
 * D07-07 onboarding: the disciplines a person practices and their self-declared experience. The
 * holder (or a minor's verified guardian) edits it outside any tenant context; it never grants or
 * implies a rank. Staff read it only where they can already read the identity (RLS).
 */
@Controller('v1')
export class DisciplinesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get('disciplines')
  async catalog(@Actor() actor: { accountId: string }): Promise<{ items: { code: string }[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => ({
      items: (
        await c.query<{ code: string }>('SELECT code FROM discipline WHERE active ORDER BY code')
      ).rows,
    }));
  }

  /** Every identity the caller may act for, with its declared disciplines. */
  @Get('me/disciplines')
  async mine(@Actor() actor: { accountId: string }): Promise<{ items: DisciplineProfile[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<DisciplineProfile>(
        `${PROFILE} WHERE app.may_act_for(mi.id) GROUP BY mi.id ORDER BY managed, mi.display_name, mi.id`,
        [actor.accountId],
      );
      return { items: rows };
    });
  }

  @Put('me/disciplines/:code')
  @HttpCode(HttpStatus.OK)
  async set(
    @Param('code') code: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<DisciplineProfile> {
    const b = objectBody(body, ['identity_id', 'experience']);
    const identityId = optionalUuid(b.identity_id, 'identity_id');
    if (!identityId || !EXPERIENCE.includes(b.experience as Experience))
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        `identity_id required; experience must be one of ${EXPERIENCE.join(', ')}`,
      );
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      await this.ensureTarget(c, identityId, code);
      await c.query(
        `INSERT INTO identity_discipline (identity_id, discipline_code, experience, updated_by)
         VALUES ($1, $2, $3, app.current_account())
         ON CONFLICT (identity_id, discipline_code) DO UPDATE
           SET experience = EXCLUDED.experience, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [identityId, code, b.experience],
      );
      await this.audit.record(c, {
        tenantId: null,
        actorAccountId: actor.accountId,
        action: 'identity_discipline.set',
        resourceType: 'martial_identity',
        resourceId: identityId,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { discipline: code, experience: b.experience as Experience },
      });
      return this.profile(c, actor.accountId, identityId);
    });
  }

  @Delete('me/disciplines/:code')
  @HttpCode(HttpStatus.OK)
  async remove(
    @Param('code') code: string,
    @Query('identity_id') rawIdentity: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<DisciplineProfile> {
    const identityId = optionalUuid(rawIdentity, 'identity_id');
    if (!identityId)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid query',
        'identity_id required',
      );
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      await this.ensureTarget(c, identityId, code);
      const { rowCount } = await c.query(
        'DELETE FROM identity_discipline WHERE identity_id = $1 AND discipline_code = $2',
        [identityId, code],
      );
      if (rowCount)
        await this.audit.record(c, {
          tenantId: null,
          actorAccountId: actor.accountId,
          action: 'identity_discipline.removed',
          resourceType: 'martial_identity',
          resourceId: identityId,
          requestId: req.requestId,
          outcome: 'succeeded',
          details: { discipline: code },
        });
      return this.profile(c, actor.accountId, identityId);
    });
  }

  /** Unknown disciplines and identities the caller cannot act for answer the same 404. */
  private async ensureTarget(c: PoolClient, identityId: string, code: string): Promise<void> {
    if (!CODE.test(code)) throw new ProblemException(HttpStatus.NOT_FOUND, 'Not found');
    const ok = await c.query(
      `SELECT 1 WHERE app.may_act_for($1)
                  AND EXISTS (SELECT 1 FROM discipline WHERE code = $2 AND active)`,
      [identityId, code],
    );
    if (ok.rowCount === 0) throw new ProblemException(HttpStatus.NOT_FOUND, 'Not found');
  }

  private async profile(
    c: PoolClient,
    accountId: string,
    identityId: string,
  ): Promise<DisciplineProfile> {
    const { rows } = await c.query<DisciplineProfile>(
      `${PROFILE} WHERE mi.id = $2 GROUP BY mi.id`,
      [accountId, identityId],
    );
    return rows[0]!;
  }
}
