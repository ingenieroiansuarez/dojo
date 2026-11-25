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
  Put,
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
import { expectedVersion, text } from '../curricula/curricula.controller';
import { DatabaseService } from '../db/database.service';
import { objectBody, optionalUuid } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';
import { IdempotencyService } from '../platform/idempotency.service';
import { uuid } from '../sessions/sessions.controller';
import {
  EVALUATORS,
  listRubrics,
  loadRubric,
  type Rubric,
  type RubricDetail,
} from './rubrics.controller';

export const RECOMMENDATIONS = ['ready', 'not_yet', 'needs_work'] as const;
/** Masters decide on official evaluations (D03-04); never the evaluator (DB CHECK). */
const MASTERS = ['owner', 'master_issuer'] as const;

export interface EvaluationScore {
  criterion_id: string;
  position: number;
  dimension: string;
  title: string;
  score: number;
}

export interface Evaluation {
  evaluation_id: string;
  academy_id: string;
  academy_name: string;
  rubric_id: string;
  rubric_title: string;
  rubric_version: number;
  scale_max: number;
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  kind: 'official' | 'self';
  status: 'submitted' | 'approved' | 'returned' | 'self_recorded';
  by_me: boolean;
  comment: string | null;
  evidence: string | null;
  shared_with_academy: boolean;
  decided_at: string | null;
  decision_note: string | null;
  version: number;
  created_at: string;
  scores: EvaluationScore[];
}

export interface EvaluationPrivate {
  recommendation: (typeof RECOMMENDATIONS)[number] | null;
  indicators: string | null;
  updated_at: string;
}

/** Staff view: adds the master's private indicators, or null where RLS hides them. */
export type StaffEvaluation = Evaluation & { private: EvaluationPrivate | null };

interface EvaluationRow extends Omit<Evaluation, 'decided_at' | 'created_at' | 'scores'> {
  decided_at: Date | null;
  created_at: Date;
}

const EVALUATION_SELECT = `
  SELECT e.id AS evaluation_id, e.academy_id, a.name AS academy_name, e.rubric_id,
         r.title AS rubric_title, r.version AS rubric_version, r.scale_max, e.affiliation_id,
         mi.id AS identity_id, mi.display_name, e.kind, e.status,
         e.author_account_id = app.current_account() AS by_me, e.comment, e.evidence,
         e.shared_with_academy, e.decided_at, e.decision_note, e.version, e.created_at
    FROM evaluation e
    JOIN academy a ON a.id = e.academy_id
    JOIN rubric r ON r.id = e.rubric_id
    JOIN affiliation af ON af.id = e.affiliation_id
    JOIN martial_identity mi ON mi.id = af.identity_id`;

async function withScores(c: PoolClient, rows: EvaluationRow[]): Promise<Evaluation[]> {
  if (rows.length === 0) return [];
  const { rows: scores } = await c.query<EvaluationScore & { evaluation_id: string }>(
    `SELECT s.evaluation_id, s.criterion_id, rc.position, rc.dimension, rc.title, s.score
       FROM evaluation_score s JOIN rubric_criterion rc ON rc.id = s.criterion_id
      WHERE s.evaluation_id = ANY($1) ORDER BY rc.position`,
    [rows.map((r) => r.evaluation_id)],
  );
  return rows.map((r) => ({
    ...r,
    decided_at: r.decided_at ? r.decided_at.toISOString() : null,
    created_at: r.created_at.toISOString(),
    scores: scores
      .filter((s) => s.evaluation_id === r.evaluation_id)
      .map(({ evaluation_id: _e, ...s }) => s),
  }));
}

async function loadEvaluation(c: PoolClient, id: string): Promise<Evaluation> {
  const rows = (await c.query<EvaluationRow>(`${EVALUATION_SELECT} WHERE e.id = $1`, [id])).rows;
  const [ev] = await withScores(c, rows);
  if (!ev) throw new ProblemException(HttpStatus.NOT_FOUND, 'Evaluation not found');
  return ev;
}

async function loadPrivate(c: PoolClient, id: string): Promise<EvaluationPrivate | null> {
  const row = (
    await c.query<{
      recommendation: EvaluationPrivate['recommendation'];
      indicators: string | null;
      updated_at: Date;
    }>(
      'SELECT recommendation, indicators, updated_at FROM evaluation_private WHERE evaluation_id = $1',
      [id],
    )
  ).rows[0];
  return row ? { ...row, updated_at: row.updated_at.toISOString() } : null;
}

function recommendation(v: unknown): EvaluationPrivate['recommendation'] {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !(RECOMMENDATIONS as readonly string[]).includes(v))
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      `recommendation: ${RECOMMENDATIONS.join('|')}`,
    );
  return v as EvaluationPrivate['recommendation'];
}

/** One score per criterion of the rubric, each within 1..scale_max. */
function scoresFor(v: unknown, rubric: RubricDetail): { criterion_id: string; score: number }[] {
  const bad = () =>
    new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid scores',
      `one score per criterion, 1-${rubric.scale_max}`,
    );
  if (!Array.isArray(v) || v.length !== rubric.criteria.length) throw bad();
  const wanted = new Set(rubric.criteria.map((x) => x.criterion_id));
  const seen = new Set<string>();
  const out = v.map((x: unknown) => {
    const s = x as { criterion_id?: unknown; score?: unknown };
    if (
      typeof s !== 'object' ||
      s === null ||
      Object.keys(s).some((k) => k !== 'criterion_id' && k !== 'score') ||
      typeof s.criterion_id !== 'string' ||
      !wanted.has(s.criterion_id) ||
      seen.has(s.criterion_id) ||
      !Number.isInteger(s.score) ||
      (s.score as number) < 1 ||
      (s.score as number) > rubric.scale_max
    )
      throw bad();
    seen.add(s.criterion_id);
    return { criterion_id: s.criterion_id, score: s.score as number };
  });
  return out;
}

async function insertScores(
  c: PoolClient,
  evaluationId: string,
  tenantId: string,
  rubricId: string,
  scores: { criterion_id: string; score: number }[],
) {
  await c.query(
    `INSERT INTO evaluation_score (evaluation_id, rubric_id, criterion_id, tenant_id, score)
     SELECT $1, $2, x.criterion_id, $3, x.score
       FROM jsonb_to_recordset($4::jsonb) AS x(criterion_id uuid, score int)`,
    [evaluationId, rubricId, tenantId, JSON.stringify(scores)],
  );
}

/**
 * E02-02 staff side: official evaluations against a published rubric (US06), the master's
 * decision (D03-04) and the private graduation indicators (D03-18). Nothing here promotes anyone.
 */
@Controller('v1/evaluations')
export class EvaluationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles(...EVALUATORS)
  async list(
    @Query('affiliation_id') affiliationId: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ items: Evaluation[] }> {
    const af = affiliationId === undefined ? null : uuid(affiliationId, 'affiliation_id');
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        const { rows } = await c.query<EvaluationRow>(
          `${EVALUATION_SELECT} WHERE ($1::uuid IS NULL OR e.affiliation_id = $1)
           ORDER BY e.created_at DESC, e.id LIMIT 200`,
          [af],
        );
        return { items: await withScores(c, rows) };
      },
    );
  }

  @Get(':id')
  @Roles(...EVALUATORS)
  async detail(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<StaffEvaluation> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => ({ ...(await loadEvaluation(c, id)), private: await loadPrivate(c, id) }),
    );
  }

  @Post()
  @Roles(...EVALUATORS)
  async create(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StaffEvaluation> {
    const b = objectBody(body, [
      'affiliation_id',
      'rubric_id',
      'scores',
      'comment',
      'evidence',
      'recommendation',
      'indicators',
    ]);
    const affiliationId = uuid(b.affiliation_id, 'affiliation_id');
    const rubricId = uuid(b.rubric_id, 'rubric_id');
    const comment = text(b.comment, 'comment', 2000, false);
    const evidence = text(b.evidence, 'evidence', 2000, false);
    const rec = recommendation(b.recommendation);
    const indicators = text(b.indicators, 'indicators', 2000, false);
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<StaffEvaluation>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'createEvaluation',
          key,
          request: { ...b, comment, evidence, recommendation: rec, indicators },
        },
        async () => {
          const rubric = await loadRubric(c, rubricId);
          if (rubric.status !== 'published')
            throw new ProblemException(
              HttpStatus.CONFLICT,
              'Rubric not published',
              'evaluate with a published rubric',
            );
          const scores = scoresFor(b.scores, rubric);
          const af = (
            await c.query<{ academy_id: string; status: string }>(
              'SELECT academy_id, status FROM affiliation WHERE id = $1',
              [affiliationId],
            )
          ).rows[0];
          if (!af) throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
          if (af.status !== 'approved' || af.academy_id !== rubric.academy_id)
            throw new ProblemException(
              HttpStatus.CONFLICT,
              'Not a member of the rubric academy',
              'an approved affiliation of the rubric academy is required',
            );
          // Minors without live guardian consent are refused by RLS (evaluation_minor_consent).
          const visible = await c.query(
            `SELECT 1 FROM affiliation af
              WHERE af.id = $1 AND (NOT af.subject_is_minor
                    OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))`,
            [affiliationId],
          );
          if (visible.rowCount === 0)
            throw new ProblemException(HttpStatus.CONFLICT, 'Guardian consent required');
          const id = (
            await c.query<{ id: string }>(
              `INSERT INTO evaluation (tenant_id, academy_id, rubric_id, affiliation_id, kind, status,
                                       author_account_id, comment, evidence)
               VALUES ($1, $2, $3, $4, 'official', 'submitted', $5, $6, $7) RETURNING id`,
              [
                tenantId,
                rubric.academy_id,
                rubricId,
                affiliationId,
                actor.accountId,
                comment,
                evidence,
              ],
            )
          ).rows[0]!.id;
          await insertScores(c, id, tenantId, rubricId, scores);
          if (rec !== null || indicators !== null)
            await c.query(
              `INSERT INTO evaluation_private (evaluation_id, tenant_id, recommendation, indicators, updated_by)
               VALUES ($1, $2, $3, $4, $5)`,
              [id, tenantId, rec, indicators, actor.accountId],
            );
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'evaluation.submitted',
            resourceType: 'evaluation',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { rubric_id: rubricId, criteria: scores.length },
          });
          return {
            status: 201,
            body: { ...(await loadEvaluation(c, id)), private: await loadPrivate(c, id) },
          };
        },
      ),
    );
    // A replay names a person: only return it while the evaluation is still visible (consent).
    if (result.replayed)
      await this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
        await loadEvaluation(c, result.body.evaluation_id);
      });
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }

  /** submitted -> approved | returned, by a master who did not write the evaluation. */
  @Post(':id/decision')
  @HttpCode(HttpStatus.OK)
  @Roles(...MASTERS)
  async decide(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<StaffEvaluation> {
    const b = objectBody(body, ['decision', 'note', 'expected_version']);
    if (b.decision !== 'approve' && b.decision !== 'return')
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'decision: approve|return',
      );
    const to = b.decision === 'approve' ? 'approved' : 'returned';
    const note = text(b.note, 'note', 1000, false);
    const expected = expectedVersion({ expected_version: b.expected_version });
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const cur = (
        await c.query<{ status: string; version: number; mine: boolean; kind: string }>(
          `SELECT status, version, kind, author_account_id = $2 AS mine
             FROM evaluation WHERE id = $1 FOR UPDATE`,
          [id, actor.accountId],
        )
      ).rows[0];
      if (!cur || cur.kind !== 'official')
        throw new ProblemException(HttpStatus.NOT_FOUND, 'Evaluation not found');
      if (cur.mine)
        throw new ProblemException(
          HttpStatus.FORBIDDEN,
          'Evaluator cannot decide',
          'another master approves or returns this evaluation',
        );
      if (cur.version !== expected)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Version conflict',
          `current version is ${cur.version}`,
        );
      if (cur.status !== 'submitted')
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Invalid transition',
          `evaluation is ${cur.status}`,
        );
      await c.query(
        `UPDATE evaluation SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
          WHERE id = $1`,
        [id, to, actor.accountId, note],
      );
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: `evaluation.${to}`,
        resourceType: 'evaluation',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { from: 'submitted', to, version: cur.version + 1 },
      });
      return { ...(await loadEvaluation(c, id)), private: await loadPrivate(c, id) };
    });
  }

  /** The master's private recommendation and graduation indicators (D03-18). */
  @Put(':id/private')
  @Roles(...EVALUATORS)
  async setPrivate(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<StaffEvaluation> {
    const b = objectBody(body, ['recommendation', 'indicators']);
    const rec = recommendation(b.recommendation);
    const indicators = text(b.indicators, 'indicators', 2000, false);
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const ev = await loadEvaluation(c, id);
      if (ev.kind !== 'official')
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Self-assessment',
          'indicators belong to official evaluations',
        );
      await c.query(
        `INSERT INTO evaluation_private (evaluation_id, tenant_id, recommendation, indicators, updated_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (evaluation_id) DO UPDATE
           SET recommendation = EXCLUDED.recommendation, indicators = EXCLUDED.indicators,
               updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [id, tenantId, rec, indicators, actor.accountId],
      );
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'evaluation.indicators_set',
        resourceType: 'evaluation',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        // Never the content: the audit log is read by people the indicators are hidden from.
        details: { has_recommendation: rec !== null, has_indicators: indicators !== null },
      });
      return { ...ev, private: await loadPrivate(c, id) };
    });
  }
}

/**
 * E02-02 subject side: the student (or a minor's verified guardian) reads the published rubrics of
 * their academies, their approved official evaluations and their own self-assessments, and records
 * self-assessments (D03-03), outside any tenant context. Never the master's indicators.
 */
@Controller('v1/me')
export class MyEvaluationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get('rubrics')
  async rubrics(@Actor() actor: { accountId: string }): Promise<{ items: Rubric[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => ({
      items: await listRubrics(c, `WHERE r.status = 'published'`),
    }));
  }

  @Get('rubrics/:id')
  async rubric(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string },
  ): Promise<RubricDetail> {
    return this.db.withContext({ accountId: actor.accountId }, (c) => loadRubric(c, id));
  }

  @Get('evaluations')
  async evaluations(@Actor() actor: { accountId: string }): Promise<{ items: Evaluation[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<EvaluationRow>(
        `${EVALUATION_SELECT} ORDER BY e.created_at DESC, e.id LIMIT 200`,
      );
      return { items: await withScores(c, rows) };
    });
  }

  @Post('self-assessments')
  @HttpCode(HttpStatus.CREATED)
  async selfAssess(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<Evaluation> {
    const b = objectBody(body, [
      'rubric_id',
      'identity_id',
      'scores',
      'comment',
      'shared_with_academy',
    ]);
    const rubricId = uuid(b.rubric_id, 'rubric_id');
    const requested = optionalUuid(b.identity_id, 'identity_id');
    const comment = text(b.comment, 'comment', 2000, false);
    if (b.shared_with_academy !== undefined && typeof b.shared_with_academy !== 'boolean')
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'shared_with_academy: boolean',
      );
    const shared = b.shared_with_academy === true;
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const rubric = await loadRubric(c, rubricId);
      if (rubric.status !== 'published')
        throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
      const scores = scoresFor(b.scores, rubric);
      const identity = (
        await c.query<{ id: string }>(
          requested
            ? 'SELECT id FROM martial_identity WHERE id = $1 AND app.may_act_for(id)'
            : 'SELECT id FROM martial_identity WHERE account_id = $1 AND app.may_act_for(id)',
          [requested ?? actor.accountId],
        )
      ).rows[0];
      if (!identity)
        throw new ProblemException(
          HttpStatus.FORBIDDEN,
          'Cannot assess this identity',
          'minors are assessed by their verified guardian',
        );
      const af = (
        await c.query<{ id: string; tenant_id: string; ok: boolean }>(
          `SELECT af.id, af.tenant_id,
                  (NOT af.subject_is_minor
                   OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation')) AS ok
             FROM affiliation af
            WHERE af.academy_id = $1 AND af.identity_id = $2 AND af.status = 'approved'`,
          [rubric.academy_id, identity.id],
        )
      ).rows[0];
      if (!af)
        throw new ProblemException(
          HttpStatus.FORBIDDEN,
          'Not an active member of this academy',
          'an approved affiliation is required',
        );
      if (!af.ok) throw new ProblemException(HttpStatus.CONFLICT, 'Guardian consent required');
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO evaluation (tenant_id, academy_id, rubric_id, affiliation_id, kind, status,
                                   author_account_id, comment, shared_with_academy)
           VALUES ($1, $2, $3, $4, 'self', 'self_recorded', $5, $6, $7) RETURNING id`,
          [af.tenant_id, rubric.academy_id, rubricId, af.id, actor.accountId, comment, shared],
        )
      ).rows[0]!.id;
      await insertScores(c, id, af.tenant_id, rubricId, scores);
      await this.audit.record(c, {
        tenantId: af.tenant_id,
        actorAccountId: actor.accountId,
        action: 'self_assessment.recorded',
        resourceType: 'evaluation',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { shared },
      });
      return loadEvaluation(c, id);
    });
  }

  /** Share a self-assessment with the academy, or stop sharing it. */
  @Put('self-assessments/:id/share')
  async share(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<Evaluation> {
    const b = objectBody(body, ['shared']);
    if (typeof b.shared !== 'boolean')
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'shared: boolean',
      );
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const cur = (
        await c.query<{ tenant_id: string; shared_with_academy: boolean }>(
          `SELECT tenant_id, shared_with_academy FROM evaluation WHERE id = $1 AND kind = 'self' FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Self-assessment not found');
      if (cur.shared_with_academy !== b.shared) {
        await c.query('UPDATE evaluation SET shared_with_academy = $2 WHERE id = $1', [
          id,
          b.shared,
        ]);
        await this.audit.record(c, {
          tenantId: cur.tenant_id,
          actorAccountId: actor.accountId,
          action: b.shared ? 'self_assessment.shared' : 'self_assessment.unshared',
          resourceType: 'evaluation',
          resourceId: id,
          requestId: req.requestId,
          outcome: 'succeeded',
        });
      }
      return loadEvaluation(c, id);
    });
  }
}
