import {
  Body,
  Controller,
  Delete,
  Get,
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
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { Actor } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { text } from '../curricula/curricula.controller';
import { DatabaseService } from '../db/database.service';
import { intInRange, objectBody } from '../identity/secrets';
import { guarded } from '../journal/journal.controller';
import { AuditService } from '../platform/audit.service';
import { oneOf, uuid } from '../sessions/sessions.controller';

export const LINEAGE_RELATIONS = ['trained_under', 'promoted_by'] as const;
export const LINEAGE_SIDES = ['teacher', 'student'] as const;
export const LINEAGE_STATUSES = ['pending', 'confirmed', 'rejected', 'withdrawn'] as const;
export const SOURCE_KINDS = ['link', 'citation'] as const;
/**
 * unconfirmed: only one person says it (or it was rejected or withdrawn); confirmed: both people
 * confirmed it; sourced: confirmed and at least one source backs it. Never a rank.
 */
export const LINEAGE_TRUST = ['unconfirmed', 'confirmed', 'sourced'] as const;

const DISCIPLINE = /^[a-z][a-z0-9_]{1,31}$/;
/** /v1/me/lineage: all live statements up to this ceiling, and the latest closed ones. */
const LIVE_LIMIT = 1000;
const CLOSED_LIMIT = 50;
const CODE = /^[a-z][a-z0-9_]{1,31}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Same shape as the database check: an https page, never fetched by the platform. */
const SOURCE_URL = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?(\/\S*)?$/;

export interface LineagePerson {
  identity_id: string;
  /** Null when that person has since hidden their profile (only the two ends can see the edge). */
  display_name: string | null;
}

export interface LineageSource {
  source_id: string;
  kind: (typeof SOURCE_KINDS)[number];
  url: string | null;
  citation: string | null;
  label: string | null;
  added_by_identity: string;
  created_at: string;
}

export interface LineageEdge {
  edge_id: string;
  discipline_code: string;
  relation: (typeof LINEAGE_RELATIONS)[number];
  teacher: LineagePerson;
  student: LineagePerson;
  started_on: string | null;
  ended_on: string | null;
  rank: { scheme_code: string; level_code: string } | null;
  promoted_on: string | null;
  status: (typeof LINEAGE_STATUSES)[number];
  trust: (typeof LINEAGE_TRUST)[number];
  proposed_by_identity: string;
  teacher_confirmed: boolean;
  student_confirmed: boolean;
  /** Which end the caller acts for, if any. */
  my_side: (typeof LINEAGE_SIDES)[number] | null;
  sources: LineageSource[];
  version: number;
  created_at: string;
  closed_at: string | null;
}

export interface LineageProfile {
  identity_id: string;
  display_name: string;
  visible: boolean;
  version: number;
  updated_at: string;
}

type EdgeRow = Omit<LineageEdge, 'rank' | 'teacher' | 'student' | 'created_at' | 'closed_at'> & {
  teacher_identity_id: string;
  teacher_name: string | null;
  student_identity_id: string;
  student_name: string | null;
  scheme_code: string | null;
  level_code: string | null;
  created_at: Date;
  closed_at: Date | null;
  sources: (Omit<LineageSource, 'created_at'> & { created_at: string })[];
};

/** RLS decides which edges show: confirmed ones between visible profiles, and the caller's own. */
export async function loadEdges(
  c: PoolClient,
  where: string,
  params: unknown[],
  limit = 200,
): Promise<LineageEdge[]> {
  const { rows } = await c.query<EdgeRow>(
    `SELECT e.id AS edge_id, e.discipline_code, e.relation,
            e.teacher_identity_id, tp.display_name AS teacher_name,
            e.student_identity_id, sp.display_name AS student_name,
            to_char(e.started_on, 'YYYY-MM-DD') AS started_on,
            to_char(e.ended_on, 'YYYY-MM-DD') AS ended_on, e.scheme_code, e.level_code,
            to_char(e.promoted_on, 'YYYY-MM-DD') AS promoted_on, e.status,
            CASE WHEN e.status <> 'confirmed' THEN 'unconfirmed'
                 WHEN EXISTS (SELECT 1 FROM lineage_source s WHERE s.edge_id = e.id) THEN 'sourced'
                 ELSE 'confirmed' END AS trust,
            e.proposed_by_identity,
            e.teacher_confirmed_at IS NOT NULL AS teacher_confirmed,
            e.student_confirmed_at IS NOT NULL AS student_confirmed,
            CASE WHEN app.may_act_for(e.teacher_identity_id) THEN 'teacher'
                 WHEN app.may_act_for(e.student_identity_id) THEN 'student' END AS my_side,
            coalesce((SELECT json_agg(json_build_object(
                        'source_id', s.id, 'kind', s.kind, 'url', s.url, 'citation', s.citation,
                        'label', s.label, 'added_by_identity', s.added_by_identity,
                        'created_at', s.created_at) ORDER BY s.created_at, s.id)
                        FROM lineage_source s WHERE s.edge_id = e.id), '[]') AS sources,
            e.version, e.created_at, e.closed_at
       FROM lineage_edge e
       LEFT JOIN lineage_profile tp ON tp.identity_id = e.teacher_identity_id
       LEFT JOIN lineage_profile sp ON sp.identity_id = e.student_identity_id
       ${where}
      ORDER BY e.created_at DESC, e.id
      LIMIT ${limit}`,
    params,
  );
  return rows.map(
    ({
      teacher_identity_id,
      teacher_name,
      student_identity_id,
      student_name,
      scheme_code,
      level_code,
      ...r
    }) => ({
      ...r,
      teacher: { identity_id: teacher_identity_id, display_name: teacher_name },
      student: { identity_id: student_identity_id, display_name: student_name },
      rank: scheme_code && level_code ? { scheme_code, level_code } : null,
      sources: r.sources.map((s) => ({ ...s, created_at: new Date(s.created_at).toISOString() })),
      created_at: r.created_at.toISOString(),
      closed_at: r.closed_at ? r.closed_at.toISOString() : null,
    }),
  );
}

async function loadProfile(c: PoolClient, identityId: string): Promise<LineageProfile | null> {
  const row = (
    await c.query<Omit<LineageProfile, 'updated_at'> & { updated_at: Date }>(
      `SELECT identity_id, display_name, visible, version, updated_at
         FROM lineage_profile WHERE identity_id = $1`,
      [identityId],
    )
  ).rows[0];
  return row ? { ...row, updated_at: row.updated_at.toISOString() } : null;
}

function invalid(detail: string): ProblemException {
  return new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid body', detail);
}

function date(v: unknown, field: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !DATE.test(v)) throw invalid(`${field}: date`);
  return v;
}

function code(v: unknown, field: string, pattern: RegExp): string {
  if (typeof v !== 'string' || !pattern.test(v)) throw invalid(`${field}: code`);
  return v;
}

function notFound(): ProblemException {
  return new ProblemException(HttpStatus.NOT_FOUND, 'Lineage statement not found');
}

/**
 * The identity the caller acts for: the one named (holder or a minor's guardian, though minors
 * never get a lineage profile) or, by default, the caller's own.
 */
async function actingIdentity(
  c: PoolClient,
  accountId: string,
  requested: string | undefined,
): Promise<string> {
  const row = (
    await c.query<{ id: string }>(
      requested
        ? 'SELECT id FROM martial_identity WHERE id = $1 AND app.may_act_for(id)'
        : 'SELECT id FROM martial_identity WHERE account_id = $1 AND app.may_act_for(id)',
      [requested ?? accountId],
    )
  ).rows[0];
  if (!row) throw new ProblemException(HttpStatus.FORBIDDEN, 'Not allowed for this identity');
  return row.id;
}

/**
 * E01-02 part 2 (D02-07), subject side: an adult publishes a lineage profile, proposes
 * teacher-student statements with another visible profile, confirms or rejects what others
 * propose, withdraws, and backs statements with sources. Client ids make creates safe to retry.
 */
@Controller('v1/me/lineage')
export class MyLineageController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  /** The caller's profile and every statement they are an end of, in any state. */
  @Get()
  async mine(
    @Actor() actor: { accountId: string },
    @Query('identity_id') identityId?: string,
  ): Promise<{ identity_id: string; profile: LineageProfile | null; edges: LineageEdge[] }> {
    const requested = identityId === undefined ? undefined : uuid(identityId, 'identity_id');
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const id = await actingIdentity(c, actor.accountId, requested);
      return {
        identity_id: id,
        profile: await loadProfile(c, id),
        // Every live statement (each one can still be answered or withdrawn), then the most
        // recent closed ones. A person has far fewer than 1000 live statements in practice.
        edges: [
          ...(await loadEdges(
            c,
            `WHERE $1 IN (e.teacher_identity_id, e.student_identity_id)
               AND e.status IN ('pending', 'confirmed')`,
            [id],
            LIVE_LIMIT,
          )),
          ...(await loadEdges(
            c,
            `WHERE $1 IN (e.teacher_identity_id, e.student_identity_id)
               AND e.status IN ('rejected', 'withdrawn')`,
            [id],
            CLOSED_LIMIT,
          )),
        ],
      };
    });
  }

  /** Create or change the profile. Hiding it needs every confirmed statement withdrawn first. */
  @Put('profile')
  async profile(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<LineageProfile> {
    const b = objectBody(body, ['identity_id', 'display_name', 'visible', 'expected_version']);
    const requested = b.identity_id === undefined ? undefined : uuid(b.identity_id, 'identity_id');
    const name = text(b.display_name, 'display_name', 120, true)!;
    if (name.length < 2) throw invalid('display_name: 2-120');
    if (b.visible !== undefined && typeof b.visible !== 'boolean')
      throw invalid('visible: boolean');
    const visible = b.visible === undefined ? true : b.visible;
    const expected = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const id = await actingIdentity(c, actor.accountId, requested);
      const cur = (
        await c.query<{ version: number }>(
          'SELECT version FROM lineage_profile WHERE identity_id = $1 FOR UPDATE',
          [id],
        )
      ).rows[0];
      if (!cur) {
        await guarded(c, 'lineage_profile', () =>
          c.query(
            `INSERT INTO lineage_profile (identity_id, display_name, visible, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $4)`,
            [id, name, visible, actor.accountId],
          ),
        );
      } else {
        if (expected !== 0 && expected !== cur.version)
          throw new ProblemException(
            HttpStatus.CONFLICT,
            'Version conflict',
            `current version is ${cur.version}`,
          );
        await guarded(c, 'lineage_profile', () =>
          c.query(
            `UPDATE lineage_profile SET display_name = $2, visible = $3, updated_by = $4,
                    updated_at = now(), version = version + 1
              WHERE identity_id = $1`,
            [id, name, visible, actor.accountId],
          ),
        );
      }
      await this.record(c, actor.accountId, id, 'lineage.profile_saved', req, {
        visible,
        created: !cur,
      });
      return (await loadProfile(c, id))!;
    });
  }

  /** Propose "teacher -> student". The proposing end counts as confirmed. Safe to retry. */
  @Post('edges')
  async propose(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LineageEdge> {
    const b = objectBody(body, [
      'edge_id',
      'identity_id',
      'counterpart_identity_id',
      'my_side',
      'discipline_code',
      'relation',
      'started_on',
      'ended_on',
      'scheme_code',
      'level_code',
      'promoted_on',
    ]);
    const edgeId = uuid(b.edge_id, 'edge_id');
    const requested = b.identity_id === undefined ? undefined : uuid(b.identity_id, 'identity_id');
    const other = uuid(b.counterpart_identity_id, 'counterpart_identity_id');
    const side = oneOf(b.my_side, LINEAGE_SIDES, 'my_side');
    const discipline =
      b.discipline_code === undefined
        ? 'bjj'
        : code(b.discipline_code, 'discipline_code', DISCIPLINE);
    const relation = oneOf(b.relation, LINEAGE_RELATIONS, 'relation');
    const startedOn = date(b.started_on, 'started_on');
    const endedOn = date(b.ended_on, 'ended_on');
    const promotedOn = date(b.promoted_on, 'promoted_on');
    let scheme: string | null = null;
    let level: string | null = null;
    if (relation === 'promoted_by') {
      scheme = code(b.scheme_code, 'scheme_code', CODE);
      level = code(b.level_code, 'level_code', CODE);
      if (startedOn || endedOn) throw invalid('promoted_by takes promoted_on, not a period');
    } else if (b.scheme_code !== undefined || b.level_code !== undefined || promotedOn) {
      throw invalid('trained_under takes a period, not a rank');
    }
    if (startedOn && endedOn && endedOn < startedOn) throw invalid('ended_on before started_on');
    const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const me = await actingIdentity(c, actor.accountId, requested);
      if (other === me) throw invalid('a person is not their own teacher');
      const teacher = side === 'teacher' ? me : other;
      const student = side === 'teacher' ? other : me;
      const existing = (await loadEdges(c, 'WHERE e.id = $1', [edgeId]))[0];
      if (existing) {
        if (
          existing.proposed_by_identity !== me ||
          existing.teacher.identity_id !== teacher ||
          existing.student.identity_id !== student ||
          existing.relation !== relation
        )
          throw new ProblemException(HttpStatus.CONFLICT, 'Edge id already used');
        return { created: false, body: existing };
      }
      const counterpart = (
        await c.query<{ visible: boolean }>(
          'SELECT visible FROM lineage_profile WHERE identity_id = $1',
          [other],
        )
      ).rows[0];
      if (!counterpart?.visible)
        throw new ProblemException(HttpStatus.NOT_FOUND, 'No visible lineage profile');
      await guarded(c, 'lineage_propose', () =>
        c.query(
          `INSERT INTO lineage_edge (id, discipline_code, teacher_identity_id, student_identity_id,
                                     relation, started_on, ended_on, scheme_code, level_code,
                                     promoted_on, proposed_by_identity, proposed_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            edgeId,
            discipline,
            teacher,
            student,
            relation,
            startedOn,
            endedOn,
            scheme,
            level,
            promotedOn,
            me,
            actor.accountId,
          ],
        ),
      );
      await this.record(c, actor.accountId, me, 'lineage.proposed', req, {
        edge_id: edgeId,
        relation,
        side,
      });
      return { created: true, body: (await loadEdges(c, 'WHERE e.id = $1', [edgeId]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  @Post('edges/:id/confirm')
  @HttpCode(HttpStatus.OK)
  confirm(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<LineageEdge> {
    return this.transition(id, body, actor.accountId, req, 'confirm');
  }

  @Post('edges/:id/reject')
  @HttpCode(HttpStatus.OK)
  reject(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<LineageEdge> {
    return this.transition(id, body, actor.accountId, req, 'reject');
  }

  @Post('edges/:id/withdraw')
  @HttpCode(HttpStatus.OK)
  withdraw(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<LineageEdge> {
    return this.transition(id, body, actor.accountId, req, 'withdraw');
  }

  /** Back a statement with a link or a citation. Safe to retry with the same source_id. */
  @Post('edges/:id/sources')
  async addSource(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LineageEdge> {
    const b = objectBody(body, ['source_id', 'identity_id', 'kind', 'url', 'citation', 'label']);
    const sourceId = uuid(b.source_id, 'source_id');
    const requested = b.identity_id === undefined ? undefined : uuid(b.identity_id, 'identity_id');
    const kind = oneOf(b.kind, SOURCE_KINDS, 'kind');
    let url: string | null = null;
    let citation: string | null = null;
    if (kind === 'link') {
      if (typeof b.url !== 'string' || b.url.length > 500 || !SOURCE_URL.test(b.url))
        throw invalid('url: https link');
      if (b.citation !== undefined) throw invalid('a link takes no citation');
      url = b.url;
    } else {
      citation = text(b.citation, 'citation', 300, true)!;
      if (citation.length < 3) throw invalid('citation: 3-300');
      if (b.url !== undefined) throw invalid('a citation takes no url');
    }
    const label = text(b.label, 'label', 120, false);
    const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const me = await actingIdentity(c, actor.accountId, requested);
      const edge = (await loadEdges(c, 'WHERE e.id = $1', [id]))[0];
      if (!edge || edge.my_side === null) throw notFound();
      const prior = edge.sources.find((s) => s.source_id === sourceId);
      if (prior) return { created: false, body: edge };
      await guarded(c, 'lineage_source', () =>
        c.query(
          `INSERT INTO lineage_source (id, edge_id, added_by_identity, added_by, kind, url,
                                       citation, label)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [sourceId, id, me, actor.accountId, kind, url, citation, label],
        ),
      );
      await this.record(c, actor.accountId, me, 'lineage.source_added', req, {
        edge_id: id,
        kind,
      });
      return { created: true, body: (await loadEdges(c, 'WHERE e.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  /** Only whoever added a source removes it. */
  @Delete('edges/:id/sources/:sourceId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeSource(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('sourceId', new ParseUUIDPipe({ version: '4' })) sourceId: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<void> {
    await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const gone = (
        await c.query<{ added_by_identity: string; kind: string }>(
          `DELETE FROM lineage_source WHERE id = $1 AND edge_id = $2
           RETURNING added_by_identity, kind`,
          [sourceId, id],
        )
      ).rows[0];
      if (!gone) throw new ProblemException(HttpStatus.NOT_FOUND, 'Source not found');
      await this.record(c, actor.accountId, gone.added_by_identity, 'lineage.source_removed', req, {
        edge_id: id,
        kind: gone.kind,
      });
    });
  }

  private async transition(
    id: string,
    body: unknown,
    accountId: string,
    req: WithRequestId,
    action: 'confirm' | 'reject' | 'withdraw',
  ): Promise<LineageEdge> {
    const b = objectBody(body ?? {}, ['expected_version']);
    const expected = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
    if (expected === 0) throw invalid('expected_version required');
    return this.db.withContext({ accountId }, async (c) => {
      const cur = (
        await c.query<{
          status: string;
          version: number;
          teacher_identity_id: string;
          student_identity_id: string;
          me_teacher: boolean;
          me_student: boolean;
        }>(
          `SELECT status, version, teacher_identity_id, student_identity_id,
                  app.may_act_for(teacher_identity_id) AS me_teacher,
                  app.may_act_for(student_identity_id) AS me_student
             FROM lineage_edge WHERE id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!cur || (!cur.me_teacher && !cur.me_student)) throw notFound();
      if (cur.version !== expected)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Version conflict',
          `current version is ${cur.version}`,
        );
      const actingAs = cur.me_teacher ? cur.teacher_identity_id : cur.student_identity_id;
      if (action === 'confirm') {
        await guarded(c, 'lineage_confirm', () =>
          c.query(
            `UPDATE lineage_edge SET status = 'confirmed', version = version + 1,
                    teacher_confirmed_at = CASE WHEN teacher_confirmed_at IS NULL AND $2
                                                THEN now() ELSE teacher_confirmed_at END,
                    student_confirmed_at = CASE WHEN student_confirmed_at IS NULL AND $3
                                                THEN now() ELSE student_confirmed_at END
              WHERE id = $1`,
            [id, cur.me_teacher, cur.me_student],
          ),
        );
      } else {
        await guarded(c, `lineage_${action}`, () =>
          c.query(
            `UPDATE lineage_edge SET status = $2, closed_by = $3, closed_at = now(),
                    version = version + 1
              WHERE id = $1`,
            [id, action === 'reject' ? 'rejected' : 'withdrawn', accountId],
          ),
        );
      }
      await this.record(c, accountId, actingAs, `lineage.${action}ed`, req, { edge_id: id });
      return (await loadEdges(c, 'WHERE e.id = $1', [id]))[0]!;
    });
  }

  private record(
    c: PoolClient,
    accountId: string,
    identityId: string,
    action: `lineage.${string}`,
    req: WithRequestId,
    details: Record<string, string | number | boolean>,
  ): Promise<void> {
    return this.audit.record(c, {
      tenantId: null,
      actorAccountId: accountId,
      action,
      resourceType: 'martial_identity',
      resourceId: identityId,
      requestId: req.requestId,
      outcome: 'succeeded',
      details,
    });
  }
}

/**
 * Exploring the lineage (D02-07): anyone signed in finds visible profiles and walks confirmed
 * statements up (teachers) and down (students). Unconfirmed statements never show here.
 */
@Controller('v1/lineage')
export class LineageController {
  constructor(private readonly db: DatabaseService) {}

  @Get('profiles')
  async search(
    @Actor() actor: { accountId: string },
    @Query('q') q?: string,
  ): Promise<{ items: LineagePerson[] }> {
    const term = typeof q === 'string' ? q.trim() : '';
    if (term.length < 2 || term.length > 60)
      throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid query', 'q: 2-60');
    const pattern = `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    return this.db.withContext({ accountId: actor.accountId }, async (c) => ({
      items: (
        await c.query<LineagePerson>(
          `SELECT identity_id, display_name FROM lineage_profile
            WHERE visible AND display_name ILIKE $1
            ORDER BY lower(display_name), identity_id LIMIT 20`,
          [pattern],
        )
      ).rows,
    }));
  }

  @Get(':identityId')
  async graph(
    @Param('identityId', new ParseUUIDPipe()) identityId: string,
    @Actor() actor: { accountId: string },
    @Query('discipline') disciplineQ?: string,
    @Query('up') upQ?: string,
    @Query('down') downQ?: string,
  ): Promise<{ root: LineagePerson; discipline_code: string; edges: LineageEdge[] }> {
    const discipline =
      disciplineQ === undefined ? 'bjj' : code(disciplineQ, 'discipline', DISCIPLINE);
    const up = depth(upQ, 4, 6, 'up');
    const down = depth(downQ, 2, 3, 'down');
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const root = (
        await c.query<LineagePerson>(
          'SELECT identity_id, display_name FROM lineage_profile WHERE identity_id = $1',
          [identityId],
        )
      ).rows[0];
      if (!root) throw new ProblemException(HttpStatus.NOT_FOUND, 'No visible lineage profile');
      const ids = (
        await c.query<{ id: string }>(
          `WITH RECURSIVE
             above (identity_id, edge_id, depth) AS (
               SELECT e.teacher_identity_id, e.id, 1 FROM lineage_edge e
                WHERE e.student_identity_id = $1 AND e.status = 'confirmed'
                  AND e.discipline_code = $2
               UNION
               SELECT e.teacher_identity_id, e.id, a.depth + 1
                 FROM lineage_edge e JOIN above a ON e.student_identity_id = a.identity_id
                WHERE e.status = 'confirmed' AND e.discipline_code = $2 AND a.depth < $3),
             below (identity_id, edge_id, depth) AS (
               SELECT e.student_identity_id, e.id, 1 FROM lineage_edge e
                WHERE e.teacher_identity_id = $1 AND e.status = 'confirmed'
                  AND e.discipline_code = $2
               UNION
               SELECT e.student_identity_id, e.id, b.depth + 1
                 FROM lineage_edge e JOIN below b ON e.teacher_identity_id = b.identity_id
                WHERE e.status = 'confirmed' AND e.discipline_code = $2 AND b.depth < $4)
           SELECT DISTINCT edge_id AS id FROM above
           UNION SELECT DISTINCT edge_id FROM below
           LIMIT 500`,
          [identityId, discipline, up, down],
        )
      ).rows.map((r) => r.id);
      const edges = ids.length
        ? await loadEdges(c, 'WHERE e.id = ANY($1::uuid[])', [ids], 500)
        : [];
      return { root, discipline_code: discipline, edges };
    });
  }
}

function depth(v: string | undefined, fallback: number, max: number, field: string): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max)
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid query',
      `${field}: 1-${max}`,
    );
  return n;
}
