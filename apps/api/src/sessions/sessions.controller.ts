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
import { DatabaseService } from '../db/database.service';
import { intInRange, newSecret, objectBody } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';
import { IdempotencyService, type IdempotentResult } from '../platform/idempotency.service';
import { OutboxService } from '../platform/outbox.service';

/** A code lives at most this long (DB caps it at 60 s); screens ask for a new one well before. */
export const CODE_TTL_SECONDS = 45;
export const CODE_REFRESH_SECONDS = 15;
/** Manual registration stays open this long after the end (late paperwork at reception). */
const MANUAL_GRACE_DAYS = 7;

export const MANUAL_REASONS = [
  'no_device',
  'qr_unavailable',
  'late_arrival',
  'guardian_request',
  'other',
] as const;
export const CORRECTION_REASONS = [
  'not_present',
  'wrong_person',
  'wrong_session',
  'duplicate',
  'other',
] as const;

export interface ClassSession {
  session_id: string;
  academy_id: string;
  academy_name: string;
  branch_id: string;
  branch_name: string;
  timezone: string;
  discipline_code: string;
  modality: 'gi' | 'nogi';
  title: string;
  starts_at: string;
  ends_at: string;
  checkin_opens_at: string;
  capacity: number;
  seats_taken: number;
  status: string;
  /** The curriculum unit this class is planned on (D03-13), or null. */
  plan: SessionPlan | null;
}

export interface SessionPlan {
  curriculum_id: string;
  curriculum_title: string;
  unit_id: string;
  unit_position: number;
  unit_title: string;
  objectives: string | null;
  technique_refs: string[];
}

export interface AttendanceRow {
  attendance_id: string;
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  is_minor: boolean;
  status: string;
  method: string;
  manual_reason: string | null;
  correction_reason: string | null;
  version: number;
  recorded_at: string;
}

interface SessionRow {
  session_id: string;
  academy_id: string;
  academy_name: string;
  branch_id: string;
  branch_name: string;
  timezone: string;
  discipline_code: string;
  modality: 'gi' | 'nogi';
  title: string;
  starts_at: Date;
  ends_at: Date;
  checkin_opens_at: Date;
  capacity: number;
  seats_taken: number;
  status: string;
  curriculum_id: string | null;
  curriculum_title: string | null;
  unit_id: string | null;
  unit_position: number | null;
  unit_title: string | null;
  objectives: string | null;
  technique_refs: string[] | null;
}

const SESSION_SELECT = `
  SELECT s.id AS session_id, s.academy_id, a.name AS academy_name, s.branch_id, b.name AS branch_name,
         b.timezone, s.discipline_code, s.modality, s.title, s.starts_at, s.ends_at,
         s.starts_at - make_interval(mins => s.checkin_opens_minutes) AS checkin_opens_at,
         s.capacity, s.seats_taken, s.status,
         cu.id AS curriculum_id, cu.title AS curriculum_title, u.id AS unit_id,
         u.position AS unit_position, u.title AS unit_title, u.objectives, u.technique_refs
    FROM class_session s
    JOIN academy a ON a.id = s.academy_id
    JOIN branch b ON b.id = s.branch_id
    LEFT JOIN curriculum_unit u ON u.id = s.curriculum_unit_id
    LEFT JOIN curriculum cu ON cu.id = u.curriculum_id`;

const toSession = ({
  curriculum_id,
  curriculum_title,
  unit_id,
  unit_position,
  unit_title,
  objectives,
  technique_refs,
  ...r
}: SessionRow): ClassSession => ({
  ...r,
  starts_at: r.starts_at.toISOString(),
  ends_at: r.ends_at.toISOString(),
  checkin_opens_at: r.checkin_opens_at.toISOString(),
  plan:
    curriculum_id && unit_id
      ? {
          curriculum_id,
          curriculum_title: curriculum_title!,
          unit_id,
          unit_position: unit_position!,
          unit_title: unit_title!,
          objectives,
          technique_refs: technique_refs ?? [],
        }
      : null,
});

function isoDate(v: unknown, field: string): Date {
  const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime()))
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      `${field}: ISO 8601 date-time`,
    );
  return d;
}

export function oneOf<T extends string>(v: unknown, values: readonly T[], field: string): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v))
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      `${field}: ${values.join('|')}`,
    );
  return v as T;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function uuid(v: unknown, field: string): string {
  if (typeof v !== 'string' || !UUID.test(v))
    throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid body', `${field}: uuid`);
  return v;
}

export async function loadAttendance(c: PoolClient, id: string): Promise<AttendanceRow> {
  const row = (
    await c.query<AttendanceRow & { recorded_at: Date }>(
      `SELECT at.id AS attendance_id, at.affiliation_id, mi.id AS identity_id, mi.display_name,
              mi.is_minor, at.status, at.method, at.manual_reason, at.correction_reason,
              at.version, at.recorded_at
         FROM attendance at
         JOIN affiliation af ON af.id = at.affiliation_id
         JOIN martial_identity mi ON mi.id = af.identity_id
        WHERE at.id = $1`,
      [id],
    )
  ).rows[0];
  if (!row) throw new ProblemException(HttpStatus.NOT_FOUND, 'Attendance not found');
  return { ...row, recorded_at: row.recorded_at.toISOString() };
}

/**
 * An idempotent replay returns the stored response without running the handler. For attendance
 * that response names a person, so it is only returned while the attendance is still visible to
 * the caller (RLS): e.g. a minor whose guardian revoked consent is not revealed by a retry.
 */
async function replayVisible(
  c: PoolClient,
  run: Promise<IdempotentResult<AttendanceRow>>,
): Promise<IdempotentResult<AttendanceRow>> {
  const result = await run;
  if (result.replayed) {
    const seen = await c.query('SELECT 1 FROM attendance WHERE id = $1', [
      result.body.attendance_id,
    ]);
    if (seen.rowCount === 0)
      throw new ProblemException(HttpStatus.NOT_FOUND, 'Attendance not found');
  }
  return result;
}

/**
 * E02-01 staff side: class sessions, the rotating check-in code shown in the room, manual check-in
 * with a reason and versioned corrections (US04, D03-01, D06-08). Every route runs in the active
 * tenant; RLS scopes rows and hides minors whose guardian consent is not live.
 */
@Controller('v1/sessions')
export class SessionsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  @Get()
  @Roles('owner', 'instructor', 'reception')
  async list(
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ items: ClassSession[] }> {
    const start = from ? isoDate(from, 'from') : new Date(Date.now() - 24 * 3600_000);
    const end = to ? isoDate(to, 'to') : new Date(start.getTime() + 8 * 24 * 3600_000);
    if (end <= start || end.getTime() - start.getTime() > 62 * 24 * 3600_000)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid range',
        'to must be after from, at most 62 days',
      );
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        const { rows } = await c.query<SessionRow>(
          `${SESSION_SELECT} WHERE s.starts_at >= $1 AND s.starts_at < $2 ORDER BY s.starts_at, s.id`,
          [start, end],
        );
        return { items: rows.map(toSession) };
      },
    );
  }

  @Post()
  @Roles('owner', 'instructor')
  async create(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ClassSession> {
    const b = objectBody(body, [
      'branch_id',
      'title',
      'starts_at',
      'ends_at',
      'capacity',
      'checkin_opens_minutes',
      'discipline_code',
      'modality',
    ]);
    const modality =
      b.modality === undefined ? 'gi' : oneOf(b.modality, ['gi', 'nogi'] as const, 'modality');
    const branchId = uuid(b.branch_id, 'branch_id');
    if (typeof b.title !== 'string' || b.title.trim().length < 1 || b.title.trim().length > 120)
      throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid body', 'title: 1-120');
    const title = b.title.trim();
    const startsAt = isoDate(b.starts_at, 'starts_at');
    const endsAt = isoDate(b.ends_at, 'ends_at');
    const duration = endsAt.getTime() - startsAt.getTime();
    if (duration <= 0 || duration > 8 * 3600_000)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'ends_at: after starts_at, at most 8 hours',
      );
    const capacity = intInRange(b.capacity, 1, 500, 20, 'capacity');
    const opens = intInRange(b.checkin_opens_minutes, 0, 120, 30, 'checkin_opens_minutes');
    const discipline = b.discipline_code === undefined ? 'bjj' : b.discipline_code;
    if (typeof discipline !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(discipline))
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'discipline_code',
      );
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<ClassSession>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'createSession',
          key,
          request: { ...b, title, capacity, checkin_opens_minutes: opens, discipline, modality },
        },
        async () => {
          const branch = (
            await c.query<{ academy_id: string }>('SELECT academy_id FROM branch WHERE id = $1', [
              branchId,
            ])
          ).rows[0];
          if (!branch) throw new ProblemException(HttpStatus.NOT_FOUND, 'Branch not found');
          const known = await c.query('SELECT 1 FROM discipline WHERE code = $1 AND active', [
            discipline,
          ]);
          if (known.rowCount === 0)
            throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Unknown discipline');
          const { rows } = await c.query<{ id: string }>(
            `INSERT INTO class_session (tenant_id, academy_id, branch_id, discipline_code, title,
                                        starts_at, ends_at, capacity, checkin_opens_minutes, created_by,
                                        modality)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
            [
              tenantId,
              branch.academy_id,
              branchId,
              discipline,
              title,
              startsAt,
              endsAt,
              capacity,
              opens,
              actor.accountId,
              modality,
            ],
          );
          const id = rows[0]!.id;
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'class_session.created',
            resourceType: 'class_session',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { capacity, checkin_opens_minutes: opens },
          });
          return { status: 201, body: await this.load(c, id) };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }

  @Get(':id')
  @Roles('owner', 'instructor', 'reception')
  async detail(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<ClassSession & { attendance: AttendanceRow[] }> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        const session = await this.load(c, id);
        // Minors without live consent are filtered out by RLS (attendance_minor_consent).
        const { rows } = await c.query<AttendanceRow & { recorded_at: Date }>(
          `SELECT at.id AS attendance_id, at.affiliation_id, mi.id AS identity_id, mi.display_name,
                  mi.is_minor, at.status, at.method, at.manual_reason, at.correction_reason,
                  at.version, at.recorded_at
             FROM attendance at
             JOIN affiliation af ON af.id = at.affiliation_id
             JOIN martial_identity mi ON mi.id = af.identity_id
            WHERE at.session_id = $1
            ORDER BY at.recorded_at, at.id`,
          [id],
        );
        return {
          ...session,
          attendance: rows.map((r) => ({ ...r, recorded_at: r.recorded_at.toISOString() })),
        };
      },
    );
  }

  /**
   * The screen in the room calls this every CODE_REFRESH_SECONDS and shows the code as a QR.
   * Only issued while check-in is open (DB trigger). Expired codes of the session are pruned.
   */
  @Post(':id/checkin-codes')
  @HttpCode(HttpStatus.CREATED)
  @Roles('owner', 'instructor', 'reception')
  async issueCode(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ code: string; expires_at: string; refresh_after_seconds: number }> {
    const tenantId = actor.tenant.tenantId;
    const { secret, hash } = newSecret();
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const s = (
        await c.query<{ open: boolean }>(
          `SELECT status = 'scheduled'
                  AND now() >= starts_at - make_interval(mins => checkin_opens_minutes)
                  AND now() < ends_at AS open
             FROM class_session WHERE id = $1`,
          [id],
        )
      ).rows[0];
      if (!s) throw new ProblemException(HttpStatus.NOT_FOUND, 'Session not found');
      if (!s.open) throw new ProblemException(HttpStatus.CONFLICT, 'Check-in not open');
      await c.query(
        'DELETE FROM class_session_code WHERE session_id = $1 AND expires_at <= now()',
        [id],
      );
      const { rows } = await c.query<{ expires_at: Date }>(
        `INSERT INTO class_session_code (code_hash, tenant_id, session_id, issued_by, expires_at)
         SELECT $1, $2, s.id, $3, least(now() + make_interval(secs => $4), s.ends_at)
           FROM class_session s WHERE s.id = $5
         RETURNING expires_at`,
        [hash, tenantId, actor.accountId, CODE_TTL_SECONDS, id],
      );
      return {
        code: secret,
        expires_at: rows[0]!.expires_at.toISOString(),
        refresh_after_seconds: CODE_REFRESH_SECONDS,
      };
    });
  }

  /** Manual check-in by staff, always with a reason from a closed list (US04 "manual justificado"). */
  @Post(':id/attendance')
  @Roles('owner', 'instructor', 'reception')
  async manual(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AttendanceRow> {
    const b = objectBody(body, ['affiliation_id', 'reason']);
    const affiliationId = uuid(b.affiliation_id, 'affiliation_id');
    const reason = oneOf(b.reason, MANUAL_REASONS, 'reason');
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      replayVisible(
        c,
        this.idempotency.run<AttendanceRow>(
          c,
          {
            actorAccountId: actor.accountId,
            tenantId,
            operation: 'manualCheckIn',
            key,
            request: { id, affiliation_id: affiliationId, reason },
          },
          async () => {
            // Locking the session serializes seat accounting with QR check-ins.
            const s = (
              await c.query<{
                academy_id: string;
                status: string;
                open: boolean;
                closed: boolean;
                seats_taken: number;
                capacity: number;
              }>(
                `SELECT academy_id, status, capacity, seats_taken,
                      now() >= starts_at - make_interval(mins => checkin_opens_minutes) AS open,
                      now() > ends_at + make_interval(days => $2) AS closed
                 FROM class_session WHERE id = $1 FOR UPDATE`,
                [id, MANUAL_GRACE_DAYS],
              )
            ).rows[0];
            if (!s) throw new ProblemException(HttpStatus.NOT_FOUND, 'Session not found');
            if (s.status !== 'scheduled' || !s.open || s.closed)
              throw new ProblemException(HttpStatus.CONFLICT, 'Check-in not open');
            const af = (
              await c.query<{ academy_id: string; status: string; minor: boolean; ok: boolean }>(
                `SELECT academy_id, status, subject_is_minor AS minor,
                      (NOT subject_is_minor
                       OR app.has_consent(identity_id, tenant_id, 'minor_tenant_participation')) AS ok
                 FROM affiliation WHERE id = $1`,
                [affiliationId],
              )
            ).rows[0];
            if (!af || af.academy_id !== s.academy_id)
              throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
            if (af.status !== 'approved')
              throw new ProblemException(HttpStatus.CONFLICT, 'Affiliation not approved');
            if (!af.ok)
              throw new ProblemException(HttpStatus.CONFLICT, 'Guardian consent required');
            const existing = await c.query(
              `SELECT 1 FROM attendance WHERE session_id = $1 AND affiliation_id = $2
                AND status IN ('pending', 'confirmed')`,
              [id, affiliationId],
            );
            if ((existing.rowCount ?? 0) > 0)
              throw new ProblemException(HttpStatus.CONFLICT, 'Already checked in');
            if (s.seats_taken >= s.capacity)
              throw new ProblemException(HttpStatus.CONFLICT, 'Session full');
            const { rows } = await c.query<{ id: string }>(
              `INSERT INTO attendance (tenant_id, session_id, affiliation_id, status, method, manual_reason, recorded_by)
             VALUES ($1, $2, $3, 'confirmed', 'manual', $4, $5) RETURNING id`,
              [tenantId, id, affiliationId, reason, actor.accountId],
            );
            const attendanceId = rows[0]!.id;
            await this.audit.record(c, {
              tenantId,
              actorAccountId: actor.accountId,
              action: 'attendance.confirmed',
              resourceType: 'attendance',
              resourceId: attendanceId,
              requestId: req.requestId,
              outcome: 'succeeded',
              details: { method: 'manual', reason, minor: af.minor },
            });
            await this.outbox.enqueue(c, {
              tenantId,
              type: 'attendance.confirmed',
              payload: { attendance_id: attendanceId, session_id: id, student_id: affiliationId },
            });
            return { status: 201, body: await loadAttendance(c, attendanceId) };
          },
        ),
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }

  /**
   * Plans the class on a unit of one of the academy's published curricula, or clears the plan
   * (D03-13). Owner or instructor. Setting the same plan twice is a no-op, so no Idempotency-Key.
   */
  @Put(':id/plan')
  @Roles('owner', 'instructor')
  async plan(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<ClassSession> {
    const b = objectBody(body, ['curriculum_unit_id']);
    const unitId =
      b.curriculum_unit_id === null ? null : uuid(b.curriculum_unit_id, 'curriculum_unit_id');
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const cur = (
        await c.query<{ curriculum_unit_id: string | null; academy_id: string }>(
          'SELECT curriculum_unit_id, academy_id FROM class_session WHERE id = $1 FOR UPDATE',
          [id],
        )
      ).rows[0];
      if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Session not found');
      if (unitId !== null) {
        const unit = (
          await c.query<{ status: string; academy_id: string | null }>(
            `SELECT cu.status, cu.academy_id FROM curriculum_unit u
               JOIN curriculum cu ON cu.id = u.curriculum_id
              WHERE u.id = $1 AND cu.tenant_id = $2`,
            [unitId, tenantId],
          )
        ).rows[0];
        if (!unit) throw new ProblemException(HttpStatus.NOT_FOUND, 'Curriculum unit not found');
        if (unit.status !== 'published')
          throw new ProblemException(
            HttpStatus.CONFLICT,
            'Curriculum not published',
            'plan classes on units of a published curriculum',
          );
        if (unit.academy_id !== cur.academy_id)
          throw new ProblemException(
            HttpStatus.CONFLICT,
            'Curriculum of another academy',
            'the curriculum belongs to a different academy of this organization',
          );
      }
      if (cur.curriculum_unit_id !== unitId) {
        await c.query('UPDATE class_session SET curriculum_unit_id = $2 WHERE id = $1', [
          id,
          unitId,
        ]);
        await this.audit.record(c, {
          tenantId,
          actorAccountId: actor.accountId,
          action: 'class_session.planned',
          resourceType: 'class_session',
          resourceId: id,
          requestId: req.requestId,
          outcome: 'succeeded',
          details: {
            curriculum_unit_id: unitId ?? 'none',
            previous: cur.curriculum_unit_id ?? 'none',
          },
        });
      }
      return this.load(c, id);
    });
  }

  private async load(c: PoolClient, id: string): Promise<ClassSession> {
    const row = (await c.query<SessionRow>(`${SESSION_SELECT} WHERE s.id = $1`, [id])).rows[0];
    if (!row) throw new ProblemException(HttpStatus.NOT_FOUND, 'Session not found');
    return toSession(row);
  }
}

/** Corrections (confirmed -> corrected), owner or instructor only, with optimistic version. */
@Controller('v1/attendance')
export class AttendanceController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  @Post(':id/correct')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor')
  async correct(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AttendanceRow> {
    const b = objectBody(body, ['reason', 'expected_version']);
    const reason = oneOf(b.reason, CORRECTION_REASONS, 'reason');
    const expected = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
    if (expected === 0)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'expected_version required',
      );
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      replayVisible(
        c,
        this.idempotency.run<AttendanceRow>(
          c,
          {
            actorAccountId: actor.accountId,
            tenantId,
            operation: 'correctAttendance',
            key,
            request: { id, reason, expected_version: expected },
          },
          async () => {
            const cur = (
              await c.query<{
                status: string;
                version: number;
                session_id: string;
                affiliation_id: string;
              }>(
                'SELECT status, version, session_id, affiliation_id FROM attendance WHERE id = $1',
                [id],
              )
            ).rows[0];
            if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Attendance not found');
            // Same lock order as check-in (session, then attendance): seats move in this transaction.
            await c.query('SELECT 1 FROM class_session WHERE id = $1 FOR UPDATE', [cur.session_id]);
            const locked = (
              await c.query<{ status: string; version: number }>(
                'SELECT status, version FROM attendance WHERE id = $1 FOR UPDATE',
                [id],
              )
            ).rows[0]!;
            if (locked.version !== expected)
              throw new ProblemException(
                HttpStatus.CONFLICT,
                'Version conflict',
                `current version is ${locked.version}`,
              );
            if (locked.status !== 'confirmed')
              throw new ProblemException(
                HttpStatus.CONFLICT,
                'Invalid transition',
                `attendance is ${locked.status}`,
              );
            await c.query(
              `UPDATE attendance SET status = 'corrected', version = version + 1,
                    corrected_by = $2, corrected_at = now(), correction_reason = $3
              WHERE id = $1`,
              [id, actor.accountId, reason],
            );
            await this.audit.record(c, {
              tenantId,
              actorAccountId: actor.accountId,
              action: 'attendance.corrected',
              resourceType: 'attendance',
              resourceId: id,
              requestId: req.requestId,
              outcome: 'succeeded',
              details: { from: 'confirmed', to: 'corrected', reason, version: locked.version + 1 },
            });
            await this.outbox.enqueue(c, {
              tenantId,
              type: 'attendance.corrected',
              payload: {
                attendance_id: id,
                session_id: cur.session_id,
                student_id: cur.affiliation_id,
              },
            });
            return { status: 200, body: await loadAttendance(c, id) };
          },
        ),
      ),
    );
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }
}
