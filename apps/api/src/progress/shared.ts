import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ProblemException } from '../common/problem';

/** Roles that teach inside a tenant (same list as EVALUATORS and the 0011 policies). */
export const TEACHING = ['owner', 'instructor', 'master_issuer'] as const;
export const REJECT_REASONS = ['not_ready', 'needs_evaluation', 'wrong_rank', 'other'] as const;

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
  /** The verifiable credential issued for it (E01-03), if any. */
  credential_id: string | null;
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
            p.reject_reason, p.version, cr.id AS credential_id
       FROM promotion p
       LEFT JOIN credential cr ON cr.promotion_id = p.id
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
