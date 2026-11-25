import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Actor } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { text, techniqueRefs } from '../curricula/curricula.controller';
import { DatabaseService } from '../db/database.service';
import { intInRange, objectBody } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';
import { oneOf, uuid } from '../sessions/sessions.controller';
import { closeGoal } from './graduation.controller';
import {
  loadGoals,
  loadPromotions,
  optionalDate,
  type Goal,
  type Promotion,
  type Rank,
} from './shared';

export interface MyProgress {
  /** Current rank per identity and discipline, from approved promotions only. */
  ranks: (Rank & {
    identity_id: string;
    display_name: string;
    managed: boolean;
    discipline_code: string;
    since: string | null;
  })[];
  promotions: Promotion[];
  goals: Goal[];
}

/**
 * The subject side of E02-02 (no tenant context): the holder, or a minor's verified guardian,
 * sees ranks, approved graduations and goals, and writes personal goals. Evaluations live in
 * /v1/me/evaluations. Client-generated ids make every create safe to retry.
 */
@Controller('v1/me')
export class MyProgressController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get('progress')
  async progress(@Actor() actor: { accountId: string }): Promise<MyProgress> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const ranks = await c.query<MyProgress['ranks'][number] & { since: Date | null }>(
        `SELECT mi.id AS identity_id, mi.display_name,
                coalesce(mi.account_id IS DISTINCT FROM $1, true) AS managed, d.discipline_code,
                cr.scheme_code, cr.level_code, cr.stripes,
                (SELECT max(p.decided_at) FROM promotion p
                  WHERE p.identity_id = mi.id AND p.discipline_code = d.discipline_code
                    AND p.status = 'approved') AS since
           FROM martial_identity mi
           JOIN (SELECT DISTINCT identity_id, discipline_code FROM promotion) d ON d.identity_id = mi.id
           CROSS JOIN LATERAL app.current_rank(mi.id, d.discipline_code) cr
          WHERE app.may_act_for(mi.id)
          ORDER BY managed, mi.display_name, d.discipline_code`,
        [actor.accountId],
      );
      return {
        ranks: ranks.rows.map((r) => ({ ...r, since: r.since ? r.since.toISOString() : null })),
        promotions: await loadPromotions(c, '', [], actor.accountId),
        goals: await loadGoals(c, '', []),
      };
    });
  }

  /** D03-08 personal goal, for oneself or a minor one is the verified guardian of. */
  @Post('goals')
  async createGoal(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Goal> {
    const b = objectBody(body, [
      'goal_id',
      'identity_id',
      'title',
      'description',
      'technique_refs',
      'target_date',
    ]);
    const id = uuid(b.goal_id, 'goal_id');
    const requested = b.identity_id === undefined ? undefined : uuid(b.identity_id, 'identity_id');
    const title = text(b.title, 'title', 120, true)!;
    const description = text(b.description, 'description', 1000, false);
    const refs = techniqueRefs(b.technique_refs, 10);
    const target = optionalDate(b.target_date, 'target_date');
    const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const identity = (
        await c.query<{ id: string }>(
          requested
            ? 'SELECT id FROM martial_identity WHERE id = $1 AND app.may_act_for(id)'
            : 'SELECT id FROM martial_identity WHERE account_id = $1 AND app.may_act_for(id)',
          [requested ?? actor.accountId],
        )
      ).rows[0];
      if (!identity)
        throw new ProblemException(HttpStatus.FORBIDDEN, 'Cannot set goals for this identity');
      const existing = (await loadGoals(c, 'WHERE g.id = $1', [id]))[0];
      if (existing) {
        if (existing.identity_id !== identity.id || existing.title !== title)
          throw new ProblemException(HttpStatus.CONFLICT, 'Goal id already used');
        return { created: false, body: existing };
      }
      try {
        await c.query('SAVEPOINT personal_goal');
        await c.query(
          `INSERT INTO goal (id, identity_id, source, title, description, technique_refs,
                             target_date, created_by)
           VALUES ($1, $2, 'personal', $3, $4, $5, $6, $7)`,
          [id, identity.id, title, description, refs, target, actor.accountId],
        );
      } catch (err) {
        await c.query('ROLLBACK TO SAVEPOINT personal_goal');
        if ((err as { code?: string }).code === '23505')
          throw new ProblemException(HttpStatus.CONFLICT, 'Goal id already used');
        throw err;
      }
      await this.audit.record(c, {
        tenantId: null,
        actorAccountId: actor.accountId,
        action: 'goal.created',
        resourceType: 'martial_identity',
        resourceId: identity.id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { goal_id: id, source: 'personal' },
      });
      return { created: true, body: (await loadGoals(c, 'WHERE g.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  @Post('goals/:id/close')
  @HttpCode(HttpStatus.OK)
  async closeGoal(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<Goal> {
    const b = objectBody(body, ['status', 'expected_version']);
    const status = oneOf(b.status, ['achieved', 'dropped'] as const, 'status');
    const expected = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
    if (expected === 0)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'expected_version required',
      );
    return this.db.withContext({ accountId: actor.accountId }, (c) =>
      closeGoal(c, this.audit, id, status, expected, actor.accountId, null, req),
    );
  }
}
