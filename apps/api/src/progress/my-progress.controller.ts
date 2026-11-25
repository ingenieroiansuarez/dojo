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
import type { PoolClient } from 'pg';
import { Actor } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { text, techniqueRefs } from '../curricula/curricula.controller';
import { DatabaseService } from '../db/database.service';
import { intInRange, objectBody } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';
import { oneOf, uuid } from '../sessions/sessions.controller';
import { closeGoal } from './academy-progress.controller';
import {
  insertScores,
  loadEvaluations,
  loadGoals,
  loadPromotions,
  loadRubrics,
  optionalDate,
  scoresFor,
  type Evaluation,
  type Goal,
  type Promotion,
  type Rank,
  type Rubric,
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
  /** Official evaluations and own self-assessments. Never the teacher's private indicators. */
  evaluations: Evaluation[];
  goals: Goal[];
}

/**
 * The subject side of E02-02 (no tenant context): the holder, or a minor's verified guardian,
 * sees ranks, approved graduations, evaluations and goals. Adults write self-assessments and
 * personal goals. Client-generated ids make every create safe to retry.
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
        evaluations: await loadEvaluations(c, '', [], actor.accountId, false),
        goals: await loadGoals(c, '', []),
      };
    });
  }

  /** Published rubrics of the academies where the caller is an approved adult student. */
  @Get('rubrics')
  async rubrics(@Actor() actor: { accountId: string }): Promise<{ items: Rubric[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => ({
      items: await loadRubrics(c, '', []),
    }));
  }

  /** D03-03: an adult's own assessment, labelled 'self', private unless shared with the academy. */
  @Post('self-assessments')
  async selfAssess(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Evaluation> {
    const b = objectBody(body, [
      'evaluation_id',
      'affiliation_id',
      'rubric_id',
      'scores',
      'comment',
      'share_with_academy',
    ]);
    const id = uuid(b.evaluation_id, 'evaluation_id');
    const affiliationId = uuid(b.affiliation_id, 'affiliation_id');
    const rubricId = uuid(b.rubric_id, 'rubric_id');
    const comment = text(b.comment, 'comment', 2000, false);
    if (b.share_with_academy !== undefined && typeof b.share_with_academy !== 'boolean')
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'share_with_academy: boolean',
      );
    const share = b.share_with_academy === true;
    const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const existing = await this.replay(c, id, actor.accountId);
      if (existing) {
        if (existing.affiliation_id !== affiliationId || existing.rubric_id !== rubricId)
          throw new ProblemException(HttpStatus.CONFLICT, 'Evaluation id already used');
        return { created: false, body: existing };
      }
      const af = (
        await c.query<{ tenant_id: string; academy_id: string; mine: boolean; status: string }>(
          `SELECT af.tenant_id, af.academy_id, af.status,
                  (mi.account_id = $2 AND NOT mi.is_minor) AS mine
             FROM affiliation af JOIN martial_identity mi ON mi.id = af.identity_id
            WHERE af.id = $1`,
          [affiliationId, actor.accountId],
        )
      ).rows[0];
      if (!af) throw new ProblemException(HttpStatus.NOT_FOUND, 'Affiliation not found');
      if (!af.mine)
        throw new ProblemException(
          HttpStatus.FORBIDDEN,
          'Self-assessment is personal',
          'only an adult student assesses themselves',
        );
      if (af.status !== 'approved')
        throw new ProblemException(HttpStatus.CONFLICT, 'Affiliation not active');
      const rubric = (
        await loadRubrics(c, 'WHERE r.id = $1 AND r.academy_id = $2', [rubricId, af.academy_id])
      )[0];
      if (!rubric) throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
      const scores = scoresFor(b.scores, rubric.criteria);
      try {
        await c.query('SAVEPOINT self_assess');
        await c.query(
          `INSERT INTO evaluation (id, tenant_id, affiliation_id, rubric_id, kind, shared_with_academy,
                                   comment, evaluator_account_id)
           VALUES ($1, $2, $3, $4, 'self', $5, $6, $7)`,
          [id, af.tenant_id, affiliationId, rubricId, share, comment, actor.accountId],
        );
      } catch (err) {
        await c.query('ROLLBACK TO SAVEPOINT self_assess');
        if ((err as { code?: string }).code === '23505')
          throw new ProblemException(HttpStatus.CONFLICT, 'Evaluation id already used');
        throw err;
      }
      await insertScores(c, id, af.tenant_id, rubricId, scores);
      await this.audit.record(c, {
        tenantId: af.tenant_id,
        actorAccountId: actor.accountId,
        action: 'evaluation.self_recorded',
        resourceType: 'evaluation',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { affiliation_id: affiliationId, rubric_id: rubricId, shared: share },
      });
      return { created: true, body: (await this.replay(c, id, actor.accountId))! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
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

  private async replay(c: PoolClient, id: string, accountId: string): Promise<Evaluation | null> {
    return (await loadEvaluations(c, 'WHERE e.id = $1', [id], accountId, false))[0] ?? null;
  }
}
