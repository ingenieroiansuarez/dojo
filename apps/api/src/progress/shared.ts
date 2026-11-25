import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ProblemException } from '../common/problem';

/** Roles that teach and grade inside a tenant. Policies in 0010 check the same list. */
export const TEACHING = ['owner', 'instructor', 'master_issuer'] as const;

export const DIMENSIONS = ['execution', 'comprehension', 'application'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const RECOMMENDATIONS = ['not_ready', 'progressing', 'ready'] as const;
export const REJECT_REASONS = ['not_ready', 'needs_evaluation', 'wrong_rank', 'other'] as const;

export interface RubricCriterion {
  criterion_id: string;
  position: number;
  dimension: Dimension;
  title: string;
  description: string | null;
  scale_max: number;
}

export interface Rubric {
  rubric_id: string;
  academy_id: string;
  academy_name: string;
  discipline_code: string;
  title: string;
  description: string | null;
  status: 'published' | 'archived';
  based_on: string | null;
  version: number;
  created_at: string;
  criteria: RubricCriterion[];
}

export interface EvaluationScore {
  criterion_id: string;
  position: number;
  dimension: Dimension;
  title: string;
  scale_max: number;
  score: number;
}

export interface Evaluation {
  evaluation_id: string;
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  academy_id: string;
  academy_name: string;
  rubric_id: string;
  rubric_title: string;
  /** 'self' is the student's own view, never an official result (D03-03). */
  kind: 'official' | 'self';
  shared_with_academy: boolean;
  session_id: string | null;
  comment: string | null;
  evidence_note: string | null;
  evaluated_by_me: boolean;
  created_at: string;
  scores: EvaluationScore[];
  /** Per dimension, sum of scores over sum of scale maxima, 0-100; null when not assessed. */
  dimension_percent: Record<Dimension, number | null>;
  /**
   * Teaching staff only (US06, D03-18). The key is absent everywhere else: RLS returns no row to
   * students, guardians or other staff, and the API never adds it on those routes.
   */
  private?: { recommendation: (typeof RECOMMENDATIONS)[number]; note: string | null } | null;
}

export interface Rank {
  scheme_code: string;
  level_code: string;
  stripes: number;
}

export interface Promotion extends Rank {
  promotion_id: string;
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  academy_name: string;
  discipline_code: string;
  evaluation_id: string;
  status: 'proposed' | 'approved' | 'rejected';
  from: Rank | null;
  proposed_by_me: boolean;
  proposed_at: string;
  decided_at: string | null;
  reject_reason: string | null;
  version: number;
}

export interface Goal {
  goal_id: string;
  identity_id: string;
  affiliation_id: string | null;
  source: 'personal' | 'instructor';
  title: string;
  description: string | null;
  technique_refs: string[];
  target_date: string | null;
  status: 'open' | 'achieved' | 'dropped';
  created_at: string;
  closed_at: string | null;
  version: number;
}

const RUBRIC_SELECT = `
  SELECT r.id AS rubric_id, r.academy_id, a.name AS academy_name, r.discipline_code, r.title,
         r.description, r.status, r.based_on, r.version, r.created_at
    FROM rubric r JOIN academy a ON a.id = r.academy_id`;

export async function loadRubrics(
  c: PoolClient,
  where: string,
  params: unknown[],
): Promise<Rubric[]> {
  const { rows } = await c.query<Omit<Rubric, 'criteria' | 'created_at'> & { created_at: Date }>(
    `${RUBRIC_SELECT} ${where} ORDER BY r.status, r.created_at DESC, r.id`,
    params,
  );
  if (rows.length === 0) return [];
  const crit = await c.query<RubricCriterion & { rubric_id: string }>(
    `SELECT rubric_id, id AS criterion_id, position, dimension, title, description, scale_max
       FROM rubric_criterion WHERE rubric_id = ANY($1) ORDER BY rubric_id, position`,
    [rows.map((r) => r.rubric_id)],
  );
  return rows.map((r) => ({
    ...r,
    created_at: r.created_at.toISOString(),
    criteria: crit.rows
      .filter((x) => x.rubric_id === r.rubric_id)
      .map(({ rubric_id: _ignored, ...x }) => x),
  }));
}

export function percentByDimension(scores: EvaluationScore[]): Record<Dimension, number | null> {
  const out = {} as Record<Dimension, number | null>;
  for (const d of DIMENSIONS) {
    const of = scores.filter((s) => s.dimension === d);
    const max = of.reduce((n, s) => n + s.scale_max, 0);
    out[d] = max === 0 ? null : Math.round((100 * of.reduce((n, s) => n + s.score, 0)) / max);
  }
  return out;
}

/**
 * Evaluations visible to the caller under RLS, newest first. `withPrivate` adds the private part
 * (teaching staff routes only); RLS still decides whether a row comes back.
 */
export async function loadEvaluations(
  c: PoolClient,
  where: string,
  params: unknown[],
  accountId: string,
  withPrivate: boolean,
): Promise<Evaluation[]> {
  const { rows } = await c.query<
    Omit<Evaluation, 'scores' | 'dimension_percent' | 'private' | 'created_at'> & {
      created_at: Date;
      recommendation: string | null;
      private_note: string | null;
      has_private: boolean;
    }
  >(
    `SELECT e.id AS evaluation_id, e.affiliation_id, af.identity_id, mi.display_name, af.academy_id,
            a.name AS academy_name, e.rubric_id, r.title AS rubric_title, e.kind,
            e.shared_with_academy, e.session_id, e.comment, e.evidence_note,
            e.evaluator_account_id = $${params.length + 1} AS evaluated_by_me, e.created_at,
            ${
              withPrivate
                ? 'p.recommendation, p.note AS private_note, p.evaluation_id IS NOT NULL AS has_private'
                : 'NULL::text AS recommendation, NULL::text AS private_note, false AS has_private'
            }
       FROM evaluation e
       JOIN affiliation af ON af.id = e.affiliation_id
       JOIN martial_identity mi ON mi.id = af.identity_id
       JOIN academy a ON a.id = af.academy_id
       JOIN rubric r ON r.id = e.rubric_id
       ${withPrivate ? 'LEFT JOIN evaluation_private p ON p.evaluation_id = e.id' : ''}
      ${where}
      ORDER BY e.created_at DESC, e.id
      LIMIT 100`,
    [...params, accountId],
  );
  if (rows.length === 0) return [];
  const sc = await c.query<EvaluationScore & { evaluation_id: string }>(
    `SELECT s.evaluation_id, s.criterion_id, c.position, c.dimension, c.title, c.scale_max, s.score
       FROM evaluation_score s JOIN rubric_criterion c ON c.id = s.criterion_id
      WHERE s.evaluation_id = ANY($1) ORDER BY s.evaluation_id, c.position`,
    [rows.map((r) => r.evaluation_id)],
  );
  return rows.map(({ recommendation, private_note, has_private, created_at, ...r }) => {
    const scores = sc.rows
      .filter((s) => s.evaluation_id === r.evaluation_id)
      .map(({ evaluation_id: _ignored, ...s }) => s);
    const e: Evaluation = {
      ...r,
      created_at: created_at.toISOString(),
      scores,
      dimension_percent: percentByDimension(scores),
    };
    if (withPrivate)
      e.private = has_private
        ? {
            recommendation: recommendation as (typeof RECOMMENDATIONS)[number],
            note: private_note,
          }
        : null;
    return e;
  });
}

export async function loadPromotions(
  c: PoolClient,
  where: string,
  params: unknown[],
  accountId: string,
): Promise<Promotion[]> {
  const { rows } = await c.query<
    Omit<Promotion, 'from' | 'proposed_at' | 'decided_at'> & {
      proposed_at: Date;
      decided_at: Date | null;
      from_scheme_code: string | null;
      from_level_code: string | null;
      from_stripes: number | null;
    }
  >(
    `SELECT p.id AS promotion_id, p.affiliation_id, p.identity_id, mi.display_name,
            a.name AS academy_name, p.discipline_code, p.evaluation_id, p.scheme_code, p.level_code,
            p.stripes, p.status, p.from_scheme_code, p.from_level_code, p.from_stripes,
            p.proposed_by = $${params.length + 1} AS proposed_by_me, p.proposed_at, p.decided_at,
            p.reject_reason, p.version
       FROM promotion p
       JOIN affiliation af ON af.id = p.affiliation_id
       JOIN academy a ON a.id = af.academy_id
       JOIN martial_identity mi ON mi.id = p.identity_id
      ${where}
      ORDER BY coalesce(p.decided_at, p.proposed_at) DESC, p.id
      LIMIT 100`,
    [...params, accountId],
  );
  return rows.map(({ from_scheme_code, from_level_code, from_stripes, ...r }) => ({
    ...r,
    from:
      from_scheme_code && from_level_code
        ? { scheme_code: from_scheme_code, level_code: from_level_code, stripes: from_stripes! }
        : null,
    proposed_at: r.proposed_at.toISOString(),
    decided_at: r.decided_at ? r.decided_at.toISOString() : null,
  }));
}

export async function loadGoals(c: PoolClient, where: string, params: unknown[]): Promise<Goal[]> {
  const { rows } = await c.query<
    Omit<Goal, 'created_at' | 'closed_at' | 'target_date'> & {
      created_at: Date;
      closed_at: Date | null;
      target_date: string | null;
    }
  >(
    `SELECT g.id AS goal_id, g.identity_id, g.affiliation_id, g.source, g.title, g.description,
            g.technique_refs, to_char(g.target_date, 'YYYY-MM-DD') AS target_date, g.status,
            g.created_at, g.closed_at, g.version
       FROM goal g ${where}
      ORDER BY g.status = 'open' DESC, g.created_at DESC, g.id
      LIMIT 100`,
    params,
  );
  return rows.map((r) => ({
    ...r,
    created_at: r.created_at.toISOString(),
    closed_at: r.closed_at ? r.closed_at.toISOString() : null,
  }));
}

/** Validates scores against the rubric's criteria: every criterion once, inside its scale. */
export function scoresFor(
  v: unknown,
  criteria: RubricCriterion[],
): { criterion_id: string; score: number }[] {
  const bad = () =>
    new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      'scores: one {criterion_id, score} per criterion of the rubric, 0..scale_max',
    );
  if (!Array.isArray(v) || v.length !== criteria.length) throw bad();
  const seen = new Set<string>();
  return v.map((x: unknown) => {
    const o = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
    const cr = criteria.find((c) => c.criterion_id === o.criterion_id);
    if (
      Object.keys(o).some((k) => k !== 'criterion_id' && k !== 'score') ||
      !cr ||
      seen.has(cr.criterion_id) ||
      !Number.isInteger(o.score) ||
      (o.score as number) < 0 ||
      (o.score as number) > cr.scale_max
    )
      throw bad();
    seen.add(cr.criterion_id);
    return { criterion_id: cr.criterion_id, score: o.score as number };
  });
}

export function optionalDate(v: unknown, field: string): string | null {
  if (v === undefined || v === null) return null;
  if (
    typeof v !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    Number.isNaN(new Date(`${v}T00:00:00Z`).getTime())
  )
    throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid body', `${field}: date`);
  return v;
}

export async function insertScores(
  c: PoolClient,
  evaluationId: string,
  tenantId: string,
  rubricId: string,
  scores: { criterion_id: string; score: number }[],
): Promise<void> {
  await c.query(
    `INSERT INTO evaluation_score (evaluation_id, tenant_id, rubric_id, criterion_id, score)
     SELECT $1, $2, $3, x.criterion_id, x.score
       FROM unnest($4::uuid[], $5::int[]) AS x(criterion_id, score)`,
    [
      evaluationId,
      tenantId,
      rubricId,
      scores.map((s) => s.criterion_id),
      scores.map((s) => s.score),
    ],
  );
}
