import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { Actor, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { text, techniqueRefs } from '../curricula/curricula.controller';
import { DatabaseService } from '../db/database.service';
import { intInRange, objectBody } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';
import { IdempotencyService } from '../platform/idempotency.service';
import { OutboxService } from '../platform/outbox.service';
import { oneOf, uuid } from '../sessions/sessions.controller';
import { DIMENSIONS } from '../evaluations/rubrics.controller';
import { RECOMMENDATIONS } from '../evaluations/evaluations.controller';
import {
  loadGoals,
  loadPromotions,
  optionalDate,
  REJECT_REASONS,
  TEACHING,
  type Goal,
  type Promotion,
  type Rank,
} from './shared';

type StaffActor = { accountId: string; tenant: TenantContext };

function expectedVersion(b: Record<string, unknown>): number {
  const v = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
  if (v === 0)
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      'expected_version required',
    );
  return v;
}

function versionConflict(current: number): ProblemException {
  return new ProblemException(
    HttpStatus.CONFLICT,
    'Version conflict',
    `current version is ${current}`,
  );
}

/** Global rank catalog (structure only; clients translate the codes). */
@Controller('v1/rank-schemes')
export class RankSchemesController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async list(@Actor() actor: { accountId: string }): Promise<{
    items: {
      scheme_code: string;
      discipline_code: string;
      audience: string;
      levels: { level_code: string; position: number; max_stripes: number }[];
    }[];
  }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<{
        scheme_code: string;
        discipline_code: string;
        audience: string;
        levels: { level_code: string; position: number; max_stripes: number }[];
      }>(
        `SELECT s.code AS scheme_code, s.discipline_code, s.audience,
                json_agg(json_build_object('level_code', l.code, 'position', l.position,
                                           'max_stripes', l.max_stripes) ORDER BY l.position) AS levels
           FROM rank_scheme s JOIN rank_level l ON l.scheme_code = s.code
          WHERE s.active GROUP BY s.code ORDER BY s.discipline_code, s.audience, s.code`,
      );
      return { items: rows };
    });
  }
}

async function currentRank(
  c: PoolClient,
  identityId: string,
  discipline: string,
): Promise<(Rank & { since: string | null; rank_position: number; audience: string }) | null> {
  const r = (
    await c.query<Rank & { rank_position: number; audience: string; since: Date | null }>(
      'SELECT cr.* FROM app.current_rank($1, $2) cr',
      [identityId, discipline],
    )
  ).rows[0];
  return r ? { ...r, since: r.since ? r.since.toISOString() : null } : null;
}

/**
 * Graduations (D01-06, US02). Teaching staff propose on an approved official
 * evaluation; a master issuer
 * of the tenant approves or rejects. No other path creates a rank: never XP, attendance or AI.
 */
@Controller('v1/promotions')
export class PromotionsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  @Get()
  @Roles(...TEACHING)
  async list(
    @Query('status') status: string | undefined,
    @Actor() actor: StaffActor,
  ): Promise<{ items: Promotion[] }> {
    const s =
      status === undefined
        ? null
        : oneOf(status, ['proposed', 'approved', 'rejected'] as const, 'status');
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => ({
        items: await loadPromotions(
          c,
          s ? 'WHERE p.status = $1' : '',
          s ? [s] : [],
          actor.accountId,
        ),
      }),
    );
  }

  @Post()
  @Roles(...TEACHING)
  async propose(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Promotion> {
    const b = objectBody(body, [
      'affiliation_id',
      'evaluation_id',
      'scheme_code',
      'level_code',
      'stripes',
    ]);
    const affiliationId = uuid(b.affiliation_id, 'affiliation_id');
    const evaluationId = uuid(b.evaluation_id, 'evaluation_id');
    if (typeof b.scheme_code !== 'string' || typeof b.level_code !== 'string')
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'scheme_code and level_code required',
      );
    const stripes = intInRange(b.stripes, 0, 10, 0, 'stripes');
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<Promotion>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'proposePromotion',
          key,
          request: { ...b, stripes },
        },
        async () => {
          const student = (
            await c.query<{ identity_id: string; status: string; is_minor: boolean }>(
              `SELECT af.identity_id, af.status, mi.is_minor
                 FROM affiliation af JOIN martial_identity mi ON mi.id = af.identity_id
                WHERE af.id = $1`,
              [affiliationId],
            )
          ).rows[0];
          if (!student) throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
          if (student.status !== 'approved')
            throw new ProblemException(HttpStatus.CONFLICT, 'Student not active');
          const ev = await c.query(
            `SELECT 1 FROM evaluation
              WHERE id = $1 AND affiliation_id = $2 AND kind = 'official' AND status = 'approved'`,
            [evaluationId, affiliationId],
          );
          if (ev.rowCount === 0)
            throw new ProblemException(
              HttpStatus.UNPROCESSABLE_ENTITY,
              'Evaluation required',
              'a graduation rests on an official evaluation of the same student, approved by a master',
            );
          const lvl = (
            await c.query<{
              discipline_code: string;
              audience: string;
              position: number;
              max_stripes: number;
            }>(
              `SELECT s.discipline_code, s.audience, l.position, l.max_stripes
                 FROM rank_level l JOIN rank_scheme s ON s.code = l.scheme_code
                WHERE l.scheme_code = $1 AND l.code = $2 AND s.active`,
              [b.scheme_code, b.level_code],
            )
          ).rows[0];
          if (!lvl || stripes > lvl.max_stripes || (lvl.audience === 'youth' && !student.is_minor))
            throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid rank');
          const cur = await currentRank(c, student.identity_id, lvl.discipline_code);
          if (cur && !isHigher(cur, { ...lvl, scheme_code: b.scheme_code as string, stripes }))
            throw new ProblemException(
              HttpStatus.CONFLICT,
              'Not a promotion',
              'the new rank must be higher than the current one',
            );
          let id: string;
          try {
            await c.query('SAVEPOINT propose');
            id = (
              await c.query<{ id: string }>(
                `INSERT INTO promotion (tenant_id, affiliation_id, identity_id, discipline_code,
                                        evaluation_id, scheme_code, level_code, stripes, proposed_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
                [
                  tenantId,
                  affiliationId,
                  student.identity_id,
                  lvl.discipline_code,
                  evaluationId,
                  b.scheme_code,
                  b.level_code,
                  stripes,
                  actor.accountId,
                ],
              )
            ).rows[0]!.id;
          } catch (err) {
            await c.query('ROLLBACK TO SAVEPOINT propose');
            const code = (err as { code?: string }).code;
            if (code === '23505')
              throw new ProblemException(
                HttpStatus.CONFLICT,
                'Proposal pending',
                'this student already has a graduation waiting for a decision',
              );
            if (code === '23514')
              throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid promotion');
            throw err;
          }
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'promotion.proposed',
            resourceType: 'promotion',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: {
              affiliation_id: affiliationId,
              evaluation_id: evaluationId,
              scheme: b.scheme_code as string,
              level: b.level_code as string,
              stripes,
            },
          });
          return { status: 201, body: await this.load(c, id, actor.accountId) };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    if (result.replayed)
      return this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
        this.load(c, result.body.promotion_id, actor.accountId),
      );
    return result.body;
  }

  /** proposed -> approved | rejected, by a master issuer of the tenant (never the student). */
  @Post(':id/decision')
  @HttpCode(HttpStatus.OK)
  @Roles('master_issuer')
  async decide(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
  ): Promise<Promotion> {
    const b = objectBody(body, ['decision', 'reason', 'expected_version']);
    const decision = oneOf(b.decision, ['approve', 'reject'] as const, 'decision');
    const reason =
      decision === 'reject' ? oneOf(b.reason, REJECT_REASONS, 'reason') : (b.reason ?? null);
    if (decision === 'approve' && reason !== null)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'reason only when rejecting',
      );
    const expected = expectedVersion(b);
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const p = (
        await c.query<{
          status: string;
          version: number;
          identity_id: string;
          discipline_code: string;
          scheme_code: string;
          level_code: string;
          stripes: number;
          subject_account: string | null;
        }>(
          `SELECT p.status, p.version, p.identity_id, p.discipline_code, p.scheme_code, p.level_code,
                  p.stripes, mi.account_id AS subject_account
             FROM promotion p JOIN martial_identity mi ON mi.id = p.identity_id
            WHERE p.id = $1 FOR UPDATE OF p`,
          [id],
        )
      ).rows[0];
      if (!p) throw new ProblemException(HttpStatus.NOT_FOUND, 'Promotion not found');
      if (p.version !== expected) throw versionConflict(p.version);
      if (p.status !== 'proposed')
        throw new ProblemException(HttpStatus.CONFLICT, 'Already decided', `status ${p.status}`);
      if (p.subject_account === actor.accountId)
        throw new ProblemException(HttpStatus.FORBIDDEN, 'Nobody decides their own promotion');
      if (decision === 'approve') {
        // Same lock as promotion_guard: concurrent approvals in two academies run one after the other.
        await c.query('SELECT app.lock_rank($1, $2)', [p.identity_id, p.discipline_code]);
        const cur = await currentRank(c, p.identity_id, p.discipline_code);
        const lvl = (
          await c.query<{ position: number; audience: string }>(
            `SELECT l.position, s.audience FROM rank_level l JOIN rank_scheme s ON s.code = l.scheme_code
              WHERE l.scheme_code = $1 AND l.code = $2`,
            [p.scheme_code, p.level_code],
          )
        ).rows[0]!;
        if (cur && !isHigher(cur, { ...lvl, scheme_code: p.scheme_code, stripes: p.stripes }))
          throw new ProblemException(
            HttpStatus.CONFLICT,
            'Not a promotion',
            'the student already holds this rank or a higher one; reject the proposal',
          );
      }
      await c.query(
        `UPDATE promotion SET status = $2, decided_by = $3, decided_at = now(), reject_reason = $4,
                version = version + 1
          WHERE id = $1`,
        [id, decision === 'approve' ? 'approved' : 'rejected', actor.accountId, reason],
      );
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: decision === 'approve' ? 'promotion.approved' : 'promotion.rejected',
        resourceType: 'promotion',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { version: p.version + 1, ...(reason ? { reason: reason as string } : {}) },
      });
      if (decision === 'approve')
        // E01-03 turns an approved promotion into a signed credential; ids only, no PII.
        await this.outbox.enqueue(c, {
          tenantId,
          type: 'promotion.approved',
          payload: { promotion_id: id, student_id: p.identity_id },
        });
      return this.load(c, id, actor.accountId);
    });
  }

  private async load(c: PoolClient, id: string, accountId: string): Promise<Promotion> {
    const p = (await loadPromotions(c, 'WHERE p.id = $1', [id], accountId))[0];
    if (!p) throw new ProblemException(HttpStatus.NOT_FOUND, 'Promotion not found');
    return p;
  }
}

function isHigher(
  cur: { scheme_code: string; rank_position: number; stripes: number; audience: string },
  next: { scheme_code: string; position: number; stripes: number; audience: string },
): boolean {
  if (cur.scheme_code === next.scheme_code)
    return (
      next.position > cur.rank_position ||
      (next.position === cur.rank_position && next.stripes > cur.stripes)
    );
  return cur.audience === 'youth' && next.audience === 'adult';
}

/** D03-08 goals the teacher sets for a student. */
@Controller('v1/goals')
export class GoalsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @Roles(...TEACHING)
  async create(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Goal> {
    const b = objectBody(body, [
      'affiliation_id',
      'title',
      'description',
      'technique_refs',
      'target_date',
    ]);
    const affiliationId = uuid(b.affiliation_id, 'affiliation_id');
    const title = text(b.title, 'title', 120, true)!;
    const description = text(b.description, 'description', 1000, false);
    const refs = techniqueRefs(b.technique_refs, 10);
    const target = optionalDate(b.target_date, 'target_date');
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<Goal>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'createGoal',
          key,
          request: { affiliation_id: affiliationId, title, description, refs, target },
        },
        async () => {
          const student = (
            await c.query<{ identity_id: string; status: string }>(
              `SELECT af.identity_id, af.status FROM affiliation af
                 JOIN martial_identity mi ON mi.id = af.identity_id WHERE af.id = $1`,
              [affiliationId],
            )
          ).rows[0];
          if (!student) throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
          if (student.status !== 'approved')
            throw new ProblemException(HttpStatus.CONFLICT, 'Student not active');
          const id = (
            await c.query<{ id: string }>(
              `INSERT INTO goal (identity_id, tenant_id, affiliation_id, source, title, description,
                                 technique_refs, target_date, created_by)
               VALUES ($1, $2, $3, 'instructor', $4, $5, $6, $7, $8) RETURNING id`,
              [
                student.identity_id,
                tenantId,
                affiliationId,
                title,
                description,
                refs,
                target,
                actor.accountId,
              ],
            )
          ).rows[0]!.id;
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'goal.created',
            resourceType: 'goal',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { affiliation_id: affiliationId, source: 'instructor' },
          });
          return { status: 201, body: (await loadGoals(c, 'WHERE g.id = $1', [id]))[0]! };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    // A replay re-reads under RLS: a minor whose consent was revoked since is not served from cache.
    if (result.replayed)
      return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
        const g = (await loadGoals(c, 'WHERE g.id = $1', [result.body.goal_id]))[0];
        if (!g) throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
        return g;
      });
    return result.body;
  }

  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  @Roles(...TEACHING)
  async close(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
  ): Promise<Goal> {
    const b = objectBody(body, ['status', 'expected_version']);
    const status = oneOf(b.status, ['achieved', 'dropped'] as const, 'status');
    const expected = expectedVersion(b);
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      closeGoal(c, this.audit, id, status, expected, actor.accountId, tenantId, req),
    );
  }
}

export async function closeGoal(
  c: PoolClient,
  audit: AuditService,
  id: string,
  status: 'achieved' | 'dropped',
  expected: number,
  accountId: string,
  tenantId: string | null,
  req: WithRequestId,
): Promise<Goal> {
  const g = (
    await c.query<{ status: string; version: number; identity_id: string; source: string }>(
      'SELECT status, version, identity_id, source FROM goal WHERE id = $1 FOR UPDATE',
      [id],
    )
  ).rows[0];
  // From the subject side only personal goals can be closed; instructor goals belong to the academy.
  if (!g || (tenantId === null && g.source !== 'personal'))
    throw new ProblemException(HttpStatus.NOT_FOUND, 'Goal not found');
  if (g.version !== expected) throw versionConflict(g.version);
  if (g.status !== 'open')
    throw new ProblemException(HttpStatus.CONFLICT, 'Goal closed', `status ${g.status}`);
  await c.query(
    `UPDATE goal SET status = $2, closed_by = $3, closed_at = now(), version = version + 1
      WHERE id = $1`,
    [id, status, accountId],
  );
  await audit.record(c, {
    tenantId,
    actorAccountId: accountId,
    action: `goal.${status}`,
    resourceType: tenantId ? 'goal' : 'martial_identity',
    resourceId: tenantId ? id : g.identity_id,
    requestId: req.requestId,
    outcome: 'succeeded',
    details: { goal_id: id, version: g.version + 1 },
  });
  return (await loadGoals(c, 'WHERE g.id = $1', [id]))[0]!;
}

type Dimension = (typeof DIMENSIONS)[number];

export interface StudentProgress {
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  is_minor: boolean;
  academy_id: string;
  academy_name: string;
  current_rank: (Rank & { since: string | null }) | null;
  /**
   * Private graduation indicators (D03-18): teaching staff only. Facts to inform a human
   * decision; nothing reads them to promote anyone. Evaluations count only once a master approved.
   */
  indicators: {
    attendance_since_rank: number;
    days_at_rank: number | null;
    approved_evaluations: number;
    last_evaluation_id: string | null;
    last_recommendation: (typeof RECOMMENDATIONS)[number] | null;
    last_dimension_percent: Record<Dimension, number | null> | null;
  };
  goals: Goal[];
  promotions: Promotion[];
}

/** One student's progress as the teaching staff see it. Evaluations: GET /v1/evaluations. */
@Controller('v1/students')
export class StudentProgressController {
  constructor(private readonly db: DatabaseService) {}

  @Get(':id/progress')
  @Roles(...TEACHING)
  async progress(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: StaffActor,
  ): Promise<StudentProgress> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        const s = (
          await c.query<{
            identity_id: string;
            display_name: string;
            is_minor: boolean;
            academy_id: string;
            academy_name: string;
          }>(
            `SELECT af.identity_id, mi.display_name, mi.is_minor, af.academy_id, a.name AS academy_name
               FROM affiliation af JOIN martial_identity mi ON mi.id = af.identity_id
               JOIN academy a ON a.id = af.academy_id
              WHERE af.id = $1`,
            [id],
          )
        ).rows[0];
        if (!s) throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
        const rank = await currentRank(c, s.identity_id, 'bjj');
        const attended = (
          await c.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM attendance at JOIN class_session cs ON cs.id = at.session_id
              WHERE at.affiliation_id = $1 AND at.status = 'confirmed'
                AND ($2::timestamptz IS NULL OR cs.starts_at > $2)`,
            [id, rank?.since ?? null],
          )
        ).rows[0]!.n;
        const approved = (
          await c.query<{ id: string; recommendation: (typeof RECOMMENDATIONS)[number] | null }>(
            `SELECT e.id, p.recommendation
               FROM evaluation e LEFT JOIN evaluation_private p ON p.evaluation_id = e.id
              WHERE e.affiliation_id = $1 AND e.kind = 'official' AND e.status = 'approved'
              ORDER BY e.decided_at DESC, e.id`,
            [id],
          )
        ).rows;
        const last = approved[0];
        let percent: Record<Dimension, number | null> | null = null;
        if (last) {
          const dims = (
            await c.query<{ dimension: Dimension; pct: number }>(
              `SELECT rc.dimension, round(100.0 * sum(s.score) / sum(r.scale_max))::int AS pct
                 FROM evaluation_score s
                 JOIN rubric_criterion rc ON rc.id = s.criterion_id
                 JOIN rubric r ON r.id = s.rubric_id
                WHERE s.evaluation_id = $1 GROUP BY rc.dimension`,
              [last.id],
            )
          ).rows;
          percent = Object.fromEntries(
            DIMENSIONS.map((d) => [d, dims.find((x) => x.dimension === d)?.pct ?? null]),
          ) as Record<Dimension, number | null>;
        }
        return {
          affiliation_id: id,
          ...s,
          current_rank: rank
            ? {
                scheme_code: rank.scheme_code,
                level_code: rank.level_code,
                stripes: rank.stripes,
                since: rank.since,
              }
            : null,
          indicators: {
            attendance_since_rank: attended,
            days_at_rank: rank?.since
              ? Math.floor((Date.now() - new Date(rank.since).getTime()) / 86_400_000)
              : null,
            approved_evaluations: approved.length,
            last_evaluation_id: last?.id ?? null,
            last_recommendation: last?.recommendation ?? null,
            last_dimension_percent: percent,
          },
          goals: await loadGoals(c, 'WHERE g.affiliation_id = $1', [id]),
          promotions: await loadPromotions(c, 'WHERE p.affiliation_id = $1', [id], actor.accountId),
        };
      },
    );
  }
}
