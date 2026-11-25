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
import { TEACHING } from '../progress/shared';
import { oneOf, uuid } from '../sessions/sessions.controller';
import { StorageService, subjectOwner } from '../storage/storage.service';
import type { JournalMedia } from './media.controller';

export const KINDS = ['diary', 'sparring', 'competition'] as const;
export const MODALITIES = ['gi', 'nogi'] as const;
export const RESULTS = [
  'submitted_partner',
  'was_submitted',
  'points_win',
  'points_loss',
  'draw',
  'flow',
] as const;
const POSITION = /^pos-[a-z0-9-]{2,40}$/;
const DISCIPLINE = /^[a-z][a-z0-9_]{1,31}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Same shape as the database check: an https page the subject points to, never fetched. */
const EVIDENCE_URL = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?(\/\S*)?$/;

export interface SparringRound {
  round_no: number;
  minutes: number;
  partner_label: string | null;
  result: (typeof RESULTS)[number] | null;
  positions: string[];
  notes: string | null;
}

/** D03-11: what the subject typed about one event. A result never promotes anyone. */
export interface CompetitionResult {
  event_name: string;
  organizer: string | null;
  division: string | null;
  /** 1 = gold; null = took part without a placement. */
  placement: number | null;
  matches_won: number;
  matches_lost: number;
  evidence_url: string | null;
}

export interface JournalEntry {
  entry_id: string;
  identity_id: string;
  kind: (typeof KINDS)[number];
  discipline_code: string;
  modality: (typeof MODALITIES)[number];
  occurred_on: string;
  title: string | null;
  notes: string | null;
  tags: string[];
  technique_refs: string[];
  goal_id: string | null;
  /** Who typed it. Imports (D03-15) will add other sources. */
  source: 'self';
  /** 'validated' only while an academy's validation matches the current version. */
  provenance: 'self' | 'validated';
  /** Academies that validated the current version (staff see only their own). */
  validated_by: string[];
  /** Active shares (staff see only their own academy's). */
  shares: { affiliation_id: string; academy_name: string; shared_at: string }[];
  rounds: SparringRound[];
  /** Only for competition entries. */
  competition: CompetitionResult | null;
  /** Photos, voice notes and videos (D03-07); bytes are fetched one by one. */
  media: JournalMedia[];
  version: number;
  created_at: string;
  updated_at: string;
}

type StaffActor = { accountId: string; tenant: TenantContext };

/** Same query on both sides: RLS decides which entries, shares and validations are visible. */
export async function loadEntries(
  c: PoolClient,
  where: string,
  params: unknown[],
): Promise<JournalEntry[]> {
  const { rows } = await c.query<
    Omit<JournalEntry, 'created_at' | 'updated_at' | 'provenance'> & {
      created_at: Date;
      updated_at: Date;
    }
  >(
    `SELECT e.id AS entry_id, e.identity_id, e.kind, e.discipline_code, e.modality,
            to_char(e.occurred_on, 'YYYY-MM-DD') AS occurred_on, e.title, e.notes, e.tags,
            e.technique_refs, e.goal_id, e.source, e.version, e.created_at, e.updated_at,
            coalesce((SELECT json_agg(json_build_object(
                        'round_no', r.round_no, 'minutes', r.minutes,
                        'partner_label', r.partner_label, 'result', r.result,
                        'positions', r.positions, 'notes', r.notes) ORDER BY r.round_no)
                        FROM sparring_round r WHERE r.entry_id = e.id), '[]') AS rounds,
            (SELECT json_build_object(
                      'event_name', cr.event_name, 'organizer', cr.organizer,
                      'division', cr.division, 'placement', cr.placement,
                      'matches_won', cr.matches_won, 'matches_lost', cr.matches_lost,
                      'evidence_url', cr.evidence_url)
               FROM competition_result cr WHERE cr.entry_id = e.id) AS competition,
            coalesce((SELECT json_agg(json_build_object(
                        'affiliation_id', s.affiliation_id, 'academy_name', a.name,
                        'shared_at', s.shared_at) ORDER BY s.shared_at)
                        FROM journal_share s JOIN affiliation af ON af.id = s.affiliation_id
                        JOIN academy a ON a.id = af.academy_id
                       WHERE s.entry_id = e.id AND s.revoked_at IS NULL), '[]') AS shares,
            coalesce((SELECT json_agg(DISTINCT a.name)
                        FROM journal_validation v
                        JOIN journal_share s ON s.entry_id = v.entry_id AND s.tenant_id = v.tenant_id
                        JOIN affiliation af ON af.id = s.affiliation_id
                        JOIN academy a ON a.id = af.academy_id
                       WHERE v.entry_id = e.id AND v.entry_version = e.version), '[]') AS validated_by,
            coalesce((SELECT json_agg(json_build_object(
                        'media_id', m.id, 'entry_id', m.entry_id, 'kind', m.kind,
                        'content_type', m.content_type, 'byte_size', m.byte_size,
                        'created_at', m.created_at) ORDER BY m.created_at, m.id)
                        FROM journal_media m WHERE m.entry_id = e.id), '[]') AS media
       FROM journal_entry e ${where}
      ORDER BY e.occurred_on DESC, e.created_at DESC, e.id
      LIMIT 200`,
    params,
  );
  return rows.map((r) => ({
    ...r,
    provenance: r.validated_by.length > 0 ? 'validated' : 'self',
    shares: r.shares.map((s) => ({ ...s, shared_at: new Date(s.shared_at).toISOString() })),
    media: r.media.map((m) => ({ ...m, created_at: new Date(m.created_at).toISOString() })),
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
  }));
}

function invalid(detail: string): ProblemException {
  return new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid body', detail);
}

function tags(v: unknown): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 10 || v.some((t) => typeof t !== 'string'))
    throw invalid('tags: up to 10 strings of 1-30 characters');
  const out = [...new Set((v as string[]).map((t) => t.trim().toLowerCase()))];
  if (out.some((t) => t.length < 1 || t.length > 30))
    throw invalid('tags: up to 10 strings of 1-30 characters');
  return out;
}

function rounds(v: unknown, kind: (typeof KINDS)[number]): SparringRound[] {
  if (kind !== 'sparring') {
    if (v !== undefined && !(Array.isArray(v) && v.length === 0))
      throw invalid('rounds: only for sparring');
    return [];
  }
  if (!Array.isArray(v) || v.length < 1 || v.length > 30) throw invalid('rounds: 1-30 rounds');
  return v.map((raw, i) => {
    const r = objectBody(raw, ['minutes', 'partner_label', 'result', 'positions', 'notes']);
    const positions = r.positions === undefined ? [] : r.positions;
    if (
      !Array.isArray(positions) ||
      positions.length > 10 ||
      positions.some((p) => typeof p !== 'string' || !POSITION.test(p))
    )
      throw invalid('positions: up to 10 position ids (pos-closed-guard)');
    return {
      round_no: i + 1,
      minutes: requiredMinutes(r.minutes),
      partner_label: text(r.partner_label, 'partner_label', 60, false),
      result:
        r.result === undefined || r.result === null ? null : oneOf(r.result, RESULTS, 'result'),
      positions: [...new Set(positions as string[])],
      notes: text(r.notes, 'round notes', 500, false),
    };
  });
}

function count(v: unknown, name: string): number {
  if (v === undefined || v === null) return 0;
  if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 30)
    throw invalid(`${name}: integer 0-30`);
  return v as number;
}

function competition(v: unknown, kind: (typeof KINDS)[number]): CompetitionResult | null {
  if (kind !== 'competition') {
    if (v !== undefined && v !== null) throw invalid('competition: only for competition entries');
    return null;
  }
  const c = objectBody(v, [
    'event_name',
    'organizer',
    'division',
    'placement',
    'matches_won',
    'matches_lost',
    'evidence_url',
  ]);
  const eventName = text(c.event_name, 'event_name', 120, true);
  let placement: number | null = null;
  if (c.placement !== undefined && c.placement !== null) {
    if (
      !Number.isInteger(c.placement) ||
      (c.placement as number) < 1 ||
      (c.placement as number) > 999
    )
      throw invalid('placement: integer 1-999 (1 = gold)');
    placement = c.placement as number;
  }
  const url = text(c.evidence_url, 'evidence_url', 500, false);
  if (url !== null && !EVIDENCE_URL.test(url)) throw invalid('evidence_url: an https:// address');
  return {
    event_name: eventName!,
    organizer: text(c.organizer, 'organizer', 120, false),
    division: text(c.division, 'division', 120, false),
    placement,
    matches_won: count(c.matches_won, 'matches_won'),
    matches_lost: count(c.matches_lost, 'matches_lost'),
    evidence_url: url,
  };
}

function requiredMinutes(v: unknown): number {
  if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 30)
    throw invalid('minutes: integer 1-30');
  return v as number;
}

interface EntryFields {
  discipline: string;
  modality: (typeof MODALITIES)[number];
  occurredOn: string;
  title: string | null;
  notes: string | null;
  tags: string[];
  refs: string[];
  goalId: string | null;
  rounds: SparringRound[];
  competition: CompetitionResult | null;
}

function entryFields(b: Record<string, unknown>, kind: (typeof KINDS)[number]): EntryFields {
  const discipline = b.discipline_code === undefined ? 'bjj' : b.discipline_code;
  if (typeof discipline !== 'string' || !DISCIPLINE.test(discipline))
    throw invalid('discipline_code: code');
  if (typeof b.occurred_on !== 'string' || !DATE.test(b.occurred_on))
    throw invalid('occurred_on: date');
  const title = text(b.title, 'title', 120, false);
  const notes = text(b.notes, 'notes', 4000, false);
  if (kind === 'diary' && !title && !notes) throw invalid('diary: title or notes required');
  return {
    discipline,
    modality: oneOf(b.modality, MODALITIES, 'modality'),
    occurredOn: b.occurred_on,
    title,
    notes,
    tags: tags(b.tags),
    refs: techniqueRefs(b.technique_refs, 10),
    goalId: b.goal_id === undefined || b.goal_id === null ? null : uuid(b.goal_id, 'goal_id'),
    rounds: rounds(b.rounds, kind),
    competition: competition(b.competition, kind),
  };
}

/** Maps trigger and constraint errors to problems; anything else is rethrown. */
export async function guarded<T>(c: PoolClient, name: string, fn: () => Promise<T>): Promise<T> {
  await c.query(`SAVEPOINT ${name}`);
  try {
    const out = await fn();
    await c.query(`RELEASE SAVEPOINT ${name}`);
    return out;
  } catch (err) {
    await c.query(`ROLLBACK TO SAVEPOINT ${name}`);
    const e = err as { code?: string; message?: string };
    if (e.code === '23505') throw new ProblemException(HttpStatus.CONFLICT, 'Already exists');
    if (e.code === '23503') throw invalid('unknown discipline, goal or affiliation');
    if (e.code === '23514' || e.code === '22007' || e.code === '22008')
      throw invalid(e.message ?? 'rejected');
    if (e.code === '42501')
      throw new ProblemException(HttpStatus.FORBIDDEN, 'Not allowed for this identity');
    throw err;
  }
}

async function insertRounds(
  c: PoolClient,
  entryId: string,
  identityId: string,
  list: SparringRound[],
): Promise<void> {
  // The trigger takes identity_id from the entry anyway; passing it keeps the intent readable.
  for (const r of list)
    await c.query(
      `INSERT INTO sparring_round (entry_id, identity_id, round_no, minutes, partner_label, result,
                                   positions, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [entryId, identityId, r.round_no, r.minutes, r.partner_label, r.result, r.positions, r.notes],
    );
}

async function insertCompetition(
  c: PoolClient,
  entryId: string,
  identityId: string,
  r: CompetitionResult | null,
): Promise<void> {
  if (!r) return;
  await c.query(
    `INSERT INTO competition_result (entry_id, identity_id, event_name, organizer, division,
                                     placement, matches_won, matches_lost, evidence_url)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      entryId,
      identityId,
      r.event_name,
      r.organizer,
      r.division,
      r.placement,
      r.matches_won,
      r.matches_lost,
      r.evidence_url,
    ],
  );
}

/**
 * The subject side of E02-03 (no tenant context): the holder, or a minor's verified guardian,
 * keeps a private diary and sparring log, and shares single entries with an academy, revocably.
 * Client-generated ids make every create safe to retry.
 */
@Controller('v1/me/journal')
export class MyJournalController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  async list(
    @Actor() actor: { accountId: string },
    @Query('kind') kind?: string,
    @Query('identity_id') identityId?: string,
  ): Promise<{ items: JournalEntry[] }> {
    const k = kind === undefined ? null : oneOf(kind, KINDS, 'kind');
    const id = identityId === undefined ? null : uuid(identityId, 'identity_id');
    return this.db.withContext({ accountId: actor.accountId }, async (c) => ({
      items: await loadEntries(
        c,
        'WHERE ($1::text IS NULL OR e.kind = $1) AND ($2::uuid IS NULL OR e.identity_id = $2)',
        [k, id],
      ),
    }));
  }

  @Post()
  async create(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JournalEntry> {
    const b = objectBody(body, [
      'entry_id',
      'identity_id',
      'kind',
      'discipline_code',
      'modality',
      'occurred_on',
      'title',
      'notes',
      'tags',
      'technique_refs',
      'goal_id',
      'rounds',
      'competition',
    ]);
    const id = uuid(b.entry_id, 'entry_id');
    const requested = b.identity_id === undefined ? undefined : uuid(b.identity_id, 'identity_id');
    const kind = oneOf(b.kind, KINDS, 'kind');
    const f = entryFields(b, kind);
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
        throw new ProblemException(HttpStatus.FORBIDDEN, 'Cannot keep a journal for this identity');
      const existing = (await loadEntries(c, 'WHERE e.id = $1', [id]))[0];
      if (existing) {
        if (existing.identity_id !== identity.id || existing.kind !== kind)
          throw new ProblemException(HttpStatus.CONFLICT, 'Entry id already used');
        return { created: false, body: existing };
      }
      await guarded(c, 'journal_create', async () => {
        await c.query(
          `INSERT INTO journal_entry (id, identity_id, kind, discipline_code, modality, occurred_on,
                                      title, notes, tags, technique_refs, goal_id, created_by,
                                      updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)`,
          [
            id,
            identity.id,
            kind,
            f.discipline,
            f.modality,
            f.occurredOn,
            f.title,
            f.notes,
            f.tags,
            f.refs,
            f.goalId,
            actor.accountId,
          ],
        );
        await insertRounds(c, id, identity.id, f.rounds);
        await insertCompetition(c, id, identity.id, f.competition);
      });
      await this.record(c, actor.accountId, identity.id, 'journal.created', req, {
        entry_id: id,
        kind,
      });
      return { created: true, body: (await loadEntries(c, 'WHERE e.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  /** Replaces the entry's content and rounds. Validations name the version they saw. */
  @Put(':id')
  async update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<JournalEntry> {
    const b = objectBody(body, [
      'expected_version',
      'discipline_code',
      'modality',
      'occurred_on',
      'title',
      'notes',
      'tags',
      'technique_refs',
      'goal_id',
      'rounds',
      'competition',
    ]);
    const expected = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
    if (expected === 0) throw invalid('expected_version required');
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const cur = (
        await c.query<{ identity_id: string; kind: (typeof KINDS)[number]; version: number }>(
          'SELECT identity_id, kind, version FROM journal_entry WHERE id = $1 FOR UPDATE',
          [id],
        )
      ).rows[0];
      if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Entry not found');
      if (cur.version !== expected)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Version conflict',
          `current version is ${cur.version}`,
        );
      const f = entryFields(b, cur.kind);
      await guarded(c, 'journal_update', async () => {
        await c.query(
          `UPDATE journal_entry SET discipline_code = $2, modality = $3, occurred_on = $4,
                  title = $5, notes = $6, tags = $7, technique_refs = $8, goal_id = $9,
                  updated_by = $10, updated_at = now(), version = version + 1
            WHERE id = $1`,
          [
            id,
            f.discipline,
            f.modality,
            f.occurredOn,
            f.title,
            f.notes,
            f.tags,
            f.refs,
            f.goalId,
            actor.accountId,
          ],
        );
        await c.query('DELETE FROM sparring_round WHERE entry_id = $1', [id]);
        await insertRounds(c, id, cur.identity_id, f.rounds);
        await c.query('DELETE FROM competition_result WHERE entry_id = $1', [id]);
        await insertCompetition(c, id, cur.identity_id, f.competition);
      });
      await this.record(c, actor.accountId, cur.identity_id, 'journal.updated', req, {
        entry_id: id,
        kind: cur.kind,
      });
      return (await loadEntries(c, 'WHERE e.id = $1', [id]))[0]!;
    });
  }

  /** Deleting an entry removes its rounds, shares and validations with it. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<void> {
    const files = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      // Same lock as media uploads: an upload in flight commits first and its key is listed here.
      await c.query('SELECT 1 FROM journal_entry WHERE id = $1 FOR UPDATE', [id]);
      const keys = (
        await c.query<{ storage_key: string }>(
          'SELECT storage_key FROM journal_media WHERE entry_id = $1',
          [id],
        )
      ).rows.map((r) => r.storage_key);
      const gone = (
        await c.query<{ identity_id: string; kind: string }>(
          'DELETE FROM journal_entry WHERE id = $1 RETURNING identity_id, kind',
          [id],
        )
      ).rows[0];
      if (!gone) throw new ProblemException(HttpStatus.NOT_FOUND, 'Entry not found');
      await this.record(c, actor.accountId, gone.identity_id, 'journal.deleted', req, {
        entry_id: id,
        kind: gone.kind,
        media: keys.length,
      });
      return { owner: subjectOwner(gone.identity_id), keys };
    });
    // After commit: the media rows went with the entry (cascade); now their bytes go too.
    for (const key of files.keys) await this.storage.remove(key, files.owner);
  }

  /** D03-06: share one entry with one of the subject's academies. Safe to retry. */
  @Post(':id/shares')
  async share(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JournalEntry> {
    const b = objectBody(body, ['affiliation_id']);
    const affiliationId = uuid(b.affiliation_id, 'affiliation_id');
    const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const entry = (await loadEntries(c, 'WHERE e.id = $1', [id]))[0];
      if (!entry) throw new ProblemException(HttpStatus.NOT_FOUND, 'Entry not found');
      if (entry.shares.some((s) => s.affiliation_id === affiliationId))
        return { created: false, body: entry };
      const af = (
        await c.query<{ tenant_id: string }>('SELECT tenant_id FROM affiliation WHERE id = $1', [
          affiliationId,
        ])
      ).rows[0];
      if (!af) throw new ProblemException(HttpStatus.NOT_FOUND, 'Affiliation not found');
      await guarded(c, 'journal_share', () =>
        c.query(
          `INSERT INTO journal_share (entry_id, identity_id, tenant_id, affiliation_id, shared_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, entry.identity_id, af.tenant_id, affiliationId, actor.accountId],
        ),
      );
      await this.record(c, actor.accountId, entry.identity_id, 'journal.shared', req, {
        entry_id: id,
        affiliation_id: affiliationId,
      });
      return { created: true, body: (await loadEntries(c, 'WHERE e.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  /** Revocation takes effect at once: the academy stops seeing the entry. */
  @Delete(':id/shares/:affiliationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unshare(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('affiliationId', new ParseUUIDPipe({ version: '4' })) affiliationId: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<void> {
    await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const revoked = (
        await c.query<{ identity_id: string }>(
          `UPDATE journal_share SET revoked_by = $3, revoked_at = now()
            WHERE entry_id = $1 AND affiliation_id = $2 AND revoked_at IS NULL
            RETURNING identity_id`,
          [id, affiliationId, actor.accountId],
        )
      ).rows[0];
      if (!revoked) throw new ProblemException(HttpStatus.NOT_FOUND, 'Share not found');
      await this.record(c, actor.accountId, revoked.identity_id, 'journal.share_revoked', req, {
        entry_id: id,
        affiliation_id: affiliationId,
      });
    });
  }

  private record(
    c: PoolClient,
    accountId: string,
    identityId: string,
    action: `journal.${string}`,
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

/** Teaching staff: entries a student shared with this academy, and verifying sparring and results. */
@Controller('v1')
export class StaffJournalController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get('students/:id/journal')
  @Roles(...TEACHING)
  async shared(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: StaffActor,
  ): Promise<{ items: JournalEntry[] }> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        const found = await c.query('SELECT 1 FROM affiliation WHERE id = $1', [id]);
        if (found.rowCount === 0)
          throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
        return {
          items: await loadEntries(
            c,
            `WHERE e.id IN (SELECT s.entry_id FROM journal_share s
                             WHERE s.affiliation_id = $1 AND s.revoked_at IS NULL)`,
            [id],
          ),
        };
      },
    );
  }

  /**
   * US05 "distingue auto/validado" and D03-11 "competencias verificadas": the academy confirms a
   * shared sparring or competition entry as it is now. Verifying a result promotes nobody.
   */
  @Post('journal/:id/validation')
  @Roles(...TEACHING)
  async validate(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JournalEntry> {
    const b = objectBody(body, ['expected_version']);
    const expected = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
    if (expected === 0) throw invalid('expected_version required');
    const tenantId = actor.tenant.tenantId;
    const out = await this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const entry = (await loadEntries(c, 'WHERE e.id = $1', [id]))[0];
      if (!entry) throw new ProblemException(HttpStatus.NOT_FOUND, 'Entry not found');
      if (entry.kind === 'diary')
        throw invalid('only sparring and competition entries are validated');
      if (entry.version !== expected)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Version conflict',
          `current version is ${entry.version}`,
        );
      const done = await c.query(
        'SELECT 1 FROM journal_validation WHERE entry_id = $1 AND tenant_id = $2 AND entry_version = $3',
        [id, tenantId, expected],
      );
      if (done.rowCount) return { created: false, body: entry };
      await guarded(c, 'journal_validate', () =>
        c.query(
          `INSERT INTO journal_validation (entry_id, tenant_id, entry_version, identity_id, validated_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, tenantId, expected, entry.identity_id, actor.accountId],
        ),
      );
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'journal.validated',
        resourceType: 'journal_entry',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { entry_version: expected },
      });
      return { created: true, body: (await loadEntries(c, 'WHERE e.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }
}
