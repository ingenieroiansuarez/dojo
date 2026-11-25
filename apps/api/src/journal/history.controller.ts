import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Actor } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import { DatabaseService } from '../db/database.service';
import { uuid } from '../sessions/sessions.controller';
import { MODALITIES, RESULTS } from './journal.controller';

/**
 * Dates of the timeline are local to the demo's region (as the web formats them). Every academy
 * branch has its own timezone, but branches are not readable outside the tenant.
 */
const TIMEZONE = 'America/Bogota';
const DISCIPLINE = /^[a-z][a-z0-9_]{1,31}$/;
const PERIODS = [30, 90, 365] as const;

export interface HistoryItem {
  kind: 'class' | 'promotion' | 'goal' | 'diary' | 'sparring' | 'competition';
  on: string;
  identity_id: string;
  ref_id: string;
  title: string | null;
  academy_name: string | null;
  modality: (typeof MODALITIES)[number] | null;
  rank: { scheme_code: string; level_code: string; stripes: number } | null;
  rounds: number | null;
  /** Competition entries only: 1 = gold, null = took part without a placement. */
  placement: number | null;
  provenance: 'self' | 'validated' | null;
}

type Results = Record<(typeof RESULTS)[number] | 'none', number>;
export interface ModalityMetrics {
  modality: (typeof MODALITIES)[number];
  classes: number;
  diary_entries: number;
  sparring_entries: number;
  validated_sparring: number;
  /** D03-11: results the subject logged, and those an academy verified at their current version. */
  competitions: number;
  verified_competitions: number;
  /** Placements 1-3. */
  podiums: number;
  matches_won: number;
  matches_lost: number;
  rounds: number;
  minutes: number;
  results: Results;
}

export interface MyMetrics {
  identity_id: string;
  discipline_code: string;
  /** Days back from today, or null for all time. */
  days: number | null;
  modalities: ModalityMetrics[];
  /** Positions named in rounds, most frequent first (at most 10). */
  positions: { position: string; rounds: number }[];
}

/** The identity the caller asks about: their own by default, or a minor they guard. */
async function subject(c: PoolClient, accountId: string, requested?: string): Promise<string> {
  const id = requested === undefined ? undefined : uuid(requested, 'identity_id');
  const row = (
    await c.query<{ id: string }>(
      id
        ? 'SELECT id FROM martial_identity WHERE id = $1 AND app.may_act_for(id)'
        : 'SELECT id FROM martial_identity WHERE account_id = $1 AND app.may_act_for(id)',
      [id ?? accountId],
    )
  ).rows[0];
  if (!row) throw new ProblemException(HttpStatus.NOT_FOUND, 'Identity not found');
  return row.id;
}

function discipline(v: string | undefined): string {
  const d = v ?? 'bjj';
  if (!DISCIPLINE.test(d))
    throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid query', 'discipline_code');
  return d;
}

/**
 * E02-03 part 2, subject side (no tenant context): one timeline and metrics by modality (D03-16)
 * built only from what RLS lets the holder or a minor's guardian see: confirmed attendance,
 * approved graduations, closed goals and their own journal. Nothing here promotes anyone.
 */
@Controller('v1/me')
export class MyHistoryController {
  constructor(private readonly db: DatabaseService) {}

  @Get('history')
  async history(
    @Actor() actor: { accountId: string },
    @Query('identity_id') identityId?: string,
  ): Promise<{ identity_id: string; items: HistoryItem[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const id = await subject(c, actor.accountId, identityId);
      const { rows } = await c.query<HistoryItem>(
        `SELECT * FROM (
           SELECT 'class' AS kind, to_char(s.starts_at AT TIME ZONE $2, 'YYYY-MM-DD') AS "on",
                  af.identity_id, at.id AS ref_id, s.title, a.name AS academy_name, s.modality,
                  NULL::json AS rank, NULL::int AS rounds, NULL::int AS placement,
                  NULL::text AS provenance
             FROM attendance at
             JOIN affiliation af ON af.id = at.affiliation_id
             JOIN academy a ON a.id = af.academy_id
             JOIN class_session s ON s.id = at.session_id
            WHERE af.identity_id = $1 AND at.status = 'confirmed'
           UNION ALL
           SELECT 'promotion', to_char(p.decided_at AT TIME ZONE $2, 'YYYY-MM-DD'), p.identity_id,
                  p.id, NULL, a.name, NULL,
                  json_build_object('scheme_code', p.scheme_code, 'level_code', p.level_code,
                                    'stripes', p.stripes),
                  NULL, NULL, NULL
             FROM promotion p
             JOIN affiliation af ON af.id = p.affiliation_id
             JOIN academy a ON a.id = af.academy_id
            WHERE p.identity_id = $1 AND p.status = 'approved'
           UNION ALL
           SELECT 'goal', to_char(g.closed_at AT TIME ZONE $2, 'YYYY-MM-DD'), g.identity_id, g.id,
                  g.title, a.name, NULL, NULL, NULL, NULL, NULL
             FROM goal g
             LEFT JOIN affiliation af ON af.id = g.affiliation_id
             LEFT JOIN academy a ON a.id = af.academy_id
            WHERE g.identity_id = $1 AND g.status = 'achieved'
           UNION ALL
           SELECT e.kind, to_char(e.occurred_on, 'YYYY-MM-DD'), e.identity_id, e.id,
                  coalesce(e.title, cr.event_name), NULL, e.modality, NULL,
                  CASE WHEN e.kind = 'sparring'
                       THEN (SELECT count(*)::int FROM sparring_round r WHERE r.entry_id = e.id) END,
                  cr.placement,
                  CASE WHEN EXISTS (SELECT 1 FROM journal_validation v
                                     WHERE v.entry_id = e.id AND v.entry_version = e.version)
                       THEN 'validated' ELSE 'self' END
             FROM journal_entry e
             LEFT JOIN competition_result cr ON cr.entry_id = e.id
            WHERE e.identity_id = $1
         ) h
         ORDER BY h."on" DESC, h.kind, h.ref_id
         LIMIT 300`,
        [id, TIMEZONE],
      );
      return { identity_id: id, items: rows };
    });
  }

  @Get('metrics')
  async metrics(
    @Actor() actor: { accountId: string },
    @Query('identity_id') identityId?: string,
    @Query('discipline_code') disciplineCode?: string,
    @Query('days') daysParam?: string,
  ): Promise<MyMetrics> {
    const code = discipline(disciplineCode);
    let days: number | null = null;
    if (daysParam !== undefined) {
      days = Number(daysParam);
      if (!(PERIODS as readonly number[]).includes(days))
        throw new ProblemException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'Invalid query',
          `days: ${PERIODS.join('|')}`,
        );
    }
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const id = await subject(c, actor.accountId, identityId);
      // Local "today" minus the period; null means all time.
      const since = days === null ? null : days;
      const params = [id, code, since, TIMEZONE];
      const SINCE = `($3::int IS NULL OR %s >= (now() AT TIME ZONE $4)::date - $3::int)`;
      const classes = (
        await c.query<{ modality: string; n: number }>(
          `SELECT s.modality, count(*)::int AS n
             FROM attendance at
             JOIN affiliation af ON af.id = at.affiliation_id
             JOIN class_session s ON s.id = at.session_id
            WHERE af.identity_id = $1 AND at.status = 'confirmed' AND s.discipline_code = $2
              AND ${SINCE.replace('%s', `(s.starts_at AT TIME ZONE $4)::date`)}
            GROUP BY s.modality`,
          params,
        )
      ).rows;
      const entries = (
        await c.query<{
          modality: string;
          diary: number;
          sparring: number;
          validated: number;
          competitions: number;
          verified: number;
          podiums: number;
          won: number;
          lost: number;
        }>(
          `SELECT e.modality,
                  count(*) FILTER (WHERE e.kind = 'diary')::int AS diary,
                  count(*) FILTER (WHERE e.kind = 'sparring')::int AS sparring,
                  count(*) FILTER (WHERE e.kind = 'sparring' AND EXISTS (
                    SELECT 1 FROM journal_validation v
                     WHERE v.entry_id = e.id AND v.entry_version = e.version))::int AS validated,
                  count(cr.entry_id)::int AS competitions,
                  count(cr.entry_id) FILTER (WHERE EXISTS (
                    SELECT 1 FROM journal_validation v
                     WHERE v.entry_id = e.id AND v.entry_version = e.version))::int AS verified,
                  count(cr.entry_id) FILTER (WHERE cr.placement <= 3)::int AS podiums,
                  coalesce(sum(cr.matches_won), 0)::int AS won,
                  coalesce(sum(cr.matches_lost), 0)::int AS lost
             FROM journal_entry e
             LEFT JOIN competition_result cr ON cr.entry_id = e.id
            WHERE e.identity_id = $1 AND e.discipline_code = $2
              AND ${SINCE.replace('%s', 'e.occurred_on')}
            GROUP BY e.modality`,
          params,
        )
      ).rows;
      const rounds = (
        await c.query<{ modality: string; result: string | null; n: number; minutes: number }>(
          `SELECT e.modality, r.result, count(*)::int AS n, sum(r.minutes)::int AS minutes
             FROM sparring_round r JOIN journal_entry e ON e.id = r.entry_id
            WHERE e.identity_id = $1 AND e.discipline_code = $2
              AND ${SINCE.replace('%s', 'e.occurred_on')}
            GROUP BY e.modality, r.result`,
          params,
        )
      ).rows;
      const positions = (
        await c.query<{ position: string; rounds: number }>(
          `SELECT p AS position, count(*)::int AS rounds
             FROM sparring_round r JOIN journal_entry e ON e.id = r.entry_id
             CROSS JOIN LATERAL unnest(r.positions) p
            WHERE e.identity_id = $1 AND e.discipline_code = $2
              AND ${SINCE.replace('%s', 'e.occurred_on')}
            GROUP BY p ORDER BY rounds DESC, p LIMIT 10`,
          params,
        )
      ).rows;
      const modalities = MODALITIES.map((m): ModalityMetrics => {
        const e = entries.find((x) => x.modality === m);
        const results = Object.fromEntries(
          [...RESULTS, 'none' as const].map((r) => [
            r,
            rounds
              .filter((x) => x.modality === m && (x.result ?? 'none') === r)
              .reduce((s, x) => s + x.n, 0),
          ]),
        ) as Results;
        const mine = rounds.filter((x) => x.modality === m);
        return {
          modality: m,
          classes: classes.find((x) => x.modality === m)?.n ?? 0,
          diary_entries: e?.diary ?? 0,
          sparring_entries: e?.sparring ?? 0,
          validated_sparring: e?.validated ?? 0,
          competitions: e?.competitions ?? 0,
          verified_competitions: e?.verified ?? 0,
          podiums: e?.podiums ?? 0,
          matches_won: e?.won ?? 0,
          matches_lost: e?.lost ?? 0,
          rounds: mine.reduce((s, x) => s + x.n, 0),
          minutes: mine.reduce((s, x) => s + x.minutes, 0),
          results,
        };
      });
      return { identity_id: id, discipline_code: code, days, modalities, positions };
    });
  }
}
