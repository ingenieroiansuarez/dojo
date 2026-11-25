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
import {
  DIMENSIONS,
  insertScores,
  loadEvaluations,
  loadGoals,
  loadPromotions,
  loadRubrics,
  optionalDate,
  RECOMMENDATIONS,
  REJECT_REASONS,
  scoresFor,
  TEACHING,
  type Evaluation,
  type Goal,
  type Promotion,
  type Rank,
  type Rubric,
} from './shared';

type StaffActor = { accountId: string; tenant: TenantContext };
const MAX_CRITERIA = 30;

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

/**
 * D03-17 rubrics. A rubric is published as it is created and never edited (US06 "versionada"):
 * a new version is a new rubric with based_on, and the old one is archived.
 */
@Controller('v1/rubrics')
export class RubricsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles(...TEACHING)
  async list(@Actor() actor: StaffActor): Promise<{ items: Rubric[] }> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => ({ items: await loadRubrics(c, '', []) }),
    );
  }

  @Get(':id')
  @Roles(...TEACHING)
  async detail(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: StaffActor,
  ): Promise<Rubric> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      (c) => this.load(c, id),
    );
  }

  @Post()
  @Roles(...TEACHING)
  async create(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Rubric> {
    const b = objectBody(body, ['academy_id', 'title', 'description', 'based_on', 'criteria']);
    const academyId = uuid(b.academy_id, 'academy_id');
    const title = text(b.title, 'title', 120, true)!;
    const description = text(b.description, 'description', 1000, false);
    const basedOn =
      b.based_on === undefined || b.based_on === null ? null : uuid(b.based_on, 'based_on');
    if (!Array.isArray(b.criteria) || b.criteria.length < 1 || b.criteria.length > MAX_CRITERIA)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        `criteria: 1-${MAX_CRITERIA}`,
      );
    const criteria = b.criteria.map((x: unknown, i) => {
      const o = objectBody(x, ['dimension', 'title', 'description', 'scale_max']);
      return {
        dimension: oneOf(o.dimension, DIMENSIONS, `criteria[${i}].dimension`),
        title: text(o.title, `criteria[${i}].title`, 120, true)!,
        description: text(o.description, `criteria[${i}].description`, 500, false),
        scale_max: intInRange(o.scale_max, 2, 10, 5, `criteria[${i}].scale_max`),
      };
    });
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<Rubric>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'createRubric',
          key,
          request: { academy_id: academyId, title, description, based_on: basedOn, criteria },
        },
        async () => {
          const academy = await c.query('SELECT 1 FROM academy WHERE id = $1', [academyId]);
          if (academy.rowCount === 0)
            throw new ProblemException(HttpStatus.NOT_FOUND, 'Academy not found');
          if (basedOn) {
            const src = await c.query('SELECT 1 FROM rubric WHERE id = $1 AND academy_id = $2', [
              basedOn,
              academyId,
            ]);
            if (src.rowCount === 0)
              throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
          }
          const id = (
            await c.query<{ id: string }>(
              `INSERT INTO rubric (tenant_id, academy_id, title, description, based_on, created_by)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
              [tenantId, academyId, title, description, basedOn, actor.accountId],
            )
          ).rows[0]!.id;
          for (const [i, cr] of criteria.entries())
            await c.query(
              `INSERT INTO rubric_criterion (tenant_id, rubric_id, position, dimension, title,
                                             description, scale_max)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [tenantId, id, i + 1, cr.dimension, cr.title, cr.description, cr.scale_max],
            );
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'rubric.published',
            resourceType: 'rubric',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { criteria: criteria.length, based_on: basedOn ?? 'none' },
          });
          return { status: 201, body: await this.load(c, id) };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }

  /** published -> archived: no new evaluations on it; past ones keep pointing at it. */
  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @Roles(...TEACHING)
  async archive(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
  ): Promise<Rubric> {
    const expected = expectedVersion(objectBody(body ?? {}, ['expected_version']));
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const cur = (
        await c.query<{ status: string; version: number }>(
          'SELECT status, version FROM rubric WHERE id = $1 FOR UPDATE',
          [id],
        )
      ).rows[0];
      if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
      if (cur.version !== expected) throw versionConflict(cur.version);
      if (cur.status !== 'published')
        throw new ProblemException(HttpStatus.CONFLICT, 'Invalid transition', 'already archived');
      await c.query(`UPDATE rubric SET status = 'archived' WHERE id = $1`, [id]);
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'rubric.archived',
        resourceType: 'rubric',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { version: cur.version + 1 },
      });
      return this.load(c, id);
    });
  }

  private async load(c: PoolClient, id: string): Promise<Rubric> {
    const r = (await loadRubrics(c, 'WHERE r.id = $1', [id]))[0];
    if (!r) throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
    return r;
  }
}

/**
 * D03-04 official evaluations, with their private part (US06, D03-18). Teaching staff only; the
 * private part is never returned on any other route.
 */
@Controller('v1/evaluations')
export class EvaluationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles(...TEACHING)
  async list(
    @Query('affiliation_id') affiliationId: string | undefined,
    @Actor() actor: StaffActor,
  ): Promise<{ items: Evaluation[] }> {
    const af = uuid(affiliationId, 'affiliation_id');
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => ({
        items: await loadEvaluations(c, 'WHERE e.affiliation_id = $1', [af], actor.accountId, true),
      }),
    );
  }

  @Get(':id')
  @Roles(...TEACHING)
  async detail(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: StaffActor,
  ): Promise<Evaluation> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      (c) => this.load(c, id, actor.accountId),
    );
  }

  @Post()
  @Roles(...TEACHING)
  async create(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Evaluation> {
    const b = objectBody(body, [
      'affiliation_id',
      'rubric_id',
      'scores',
      'comment',
      'evidence_note',
      'session_id',
      'private',
    ]);
    const affiliationId = uuid(b.affiliation_id, 'affiliation_id');
    const rubricId = uuid(b.rubric_id, 'rubric_id');
    const comment = text(b.comment, 'comment', 2000, false);
    const evidence = text(b.evidence_note, 'evidence_note', 1000, false);
    const sessionId =
      b.session_id === undefined || b.session_id === null ? null : uuid(b.session_id, 'session_id');
    const p = objectBody(b.private, ['recommendation', 'note']);
    const recommendation = oneOf(p.recommendation, RECOMMENDATIONS, 'private.recommendation');
    const note = text(p.note, 'private.note', 1000, false);
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<Evaluation>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'recordEvaluation',
          key,
          request: { ...b },
        },
        async () => {
          const student = (
            await c.query<{ academy_id: string; status: string }>(
              'SELECT academy_id, status FROM affiliation WHERE id = $1',
              [affiliationId],
            )
          ).rows[0];
          // A minor without consent is invisible here too: same 404 as an unknown student.
          const visible = await c.query(
            'SELECT 1 FROM martial_identity WHERE id = (SELECT identity_id FROM affiliation WHERE id = $1)',
            [affiliationId],
          );
          if (!student || visible.rowCount === 0)
            throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
          if (student.status !== 'approved')
            throw new ProblemException(HttpStatus.CONFLICT, 'Student not active');
          const rubric = (
            await loadRubrics(c, 'WHERE r.id = $1 AND r.academy_id = $2', [
              rubricId,
              student.academy_id,
            ])
          )[0];
          if (!rubric) throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
          if (rubric.status !== 'published')
            throw new ProblemException(HttpStatus.CONFLICT, 'Rubric archived');
          const scores = scoresFor(b.scores, rubric.criteria);
          if (sessionId) {
            const s = await c.query(
              'SELECT 1 FROM class_session WHERE id = $1 AND academy_id = $2',
              [sessionId, student.academy_id],
            );
            if (s.rowCount === 0)
              throw new ProblemException(HttpStatus.NOT_FOUND, 'Session not found');
          }
          const id = (
            await c.query<{ id: string }>(
              `INSERT INTO evaluation (tenant_id, affiliation_id, rubric_id, kind, session_id, comment,
                                       evidence_note, evaluator_account_id)
               VALUES ($1, $2, $3, 'official', $4, $5, $6, $7) RETURNING id`,
              [tenantId, affiliationId, rubricId, sessionId, comment, evidence, actor.accountId],
            )
          ).rows[0]!.id;
          await insertScores(c, id, tenantId, rubricId, scores);
          await c.query(
            `INSERT INTO evaluation_private (evaluation_id, tenant_id, recommendation, note, created_by)
             VALUES ($1, $2, $3, $4, $5)`,
            [id, tenantId, recommendation, note, actor.accountId],
          );
          // The recommendation is private: it never reaches audit details or events.
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'evaluation.recorded',
            resourceType: 'evaluation',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { affiliation_id: affiliationId, rubric_id: rubricId, kind: 'official' },
          });
          return { status: 201, body: await this.load(c, id, actor.accountId) };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    if (result.replayed)
      // A replay re-reads under RLS: a minor whose consent ended is not named again.
      return this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
        this.load(c, result.body.evaluation_id, actor.accountId),
      );
    return result.body;
  }

  private async load(c: PoolClient, id: string, accountId: string): Promise<Evaluation> {
    const e = (await loadEvaluations(c, 'WHERE e.id = $1', [id], accountId, true))[0];
    if (!e) throw new ProblemException(HttpStatus.NOT_FOUND, 'Evaluation not found');
    return e;
  }
}

async function currentRank(
  c: PoolClient,
  identityId: string,
  discipline: string,
): Promise<(Rank & { since: string | null; rank_position: number; audience: string }) | null> {
  const r = (
    await c.query<Rank & { rank_position: number; audience: string; since: Date | null }>(
      `SELECT cr.*, (SELECT max(p.decided_at) FROM promotion p
                      WHERE p.identity_id = $1 AND p.discipline_code = $2 AND p.status = 'approved') AS since
         FROM app.current_rank($1, $2) cr`,
      [identityId, discipline],
    )
  ).rows[0];
  return r ? { ...r, since: r.since ? r.since.toISOString() : null } : null;
}

/**
 * Graduations (D01-06, US02). Teaching staff propose on an official evaluation; a master issuer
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
            `SELECT 1 FROM evaluation WHERE id = $1 AND affiliation_id = $2 AND kind = 'official'`,
            [evaluationId, affiliationId],
          );
          if (ev.rowCount === 0)
            throw new ProblemException(
              HttpStatus.UNPROCESSABLE_ENTITY,
              'Evaluation required',
              'a graduation rests on an official evaluation of the same student',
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
   * decision; nothing reads them to promote anyone.
   */
  indicators: {
    attendance_since_rank: number;
    days_at_rank: number | null;
    evaluations: number;
    last_recommendation: (typeof RECOMMENDATIONS)[number] | null;
    last_dimension_percent: Evaluation['dimension_percent'] | null;
  };
  evaluations: Evaluation[];
  goals: Goal[];
  promotions: Promotion[];
}

/** One student's progress as the teaching staff see it, private indicators included. */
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
        const evaluations = await loadEvaluations(
          c,
          'WHERE e.affiliation_id = $1',
          [id],
          actor.accountId,
          true,
        );
        const lastOfficial = evaluations.find((e) => e.kind === 'official');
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
            evaluations: evaluations.filter((e) => e.kind === 'official').length,
            last_recommendation: lastOfficial?.private?.recommendation ?? null,
            last_dimension_percent: lastOfficial?.dimension_percent ?? null,
          },
          evaluations,
          goals: await loadGoals(c, 'WHERE g.affiliation_id = $1', [id]),
          promotions: await loadPromotions(c, 'WHERE p.affiliation_id = $1', [id], actor.accountId),
        };
      },
    );
  }
}
