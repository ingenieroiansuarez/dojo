import { Body, Controller, Get, HttpStatus, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { Actor } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { DatabaseService } from '../db/database.service';
import { objectBody, optionalUuid, presentSecret } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';

export interface CheckInResult {
  attendance_id: string;
  session_id: string;
  session_title: string;
  starts_at: string;
  academy_name: string;
  identity_id: string;
  status: string;
  method: string;
}

export interface MyAttendance {
  attendance_id: string;
  identity_id: string;
  managed: boolean;
  academy_name: string;
  session_title: string;
  starts_at: string;
  status: string;
  method: string;
  version: number;
}

const INVALID = 'Check-in code not valid';

/**
 * E02-01 subject side. A student (or a minor's verified guardian) presents the rotating code shown
 * in the room. Runs outside any tenant context: the code itself, matched by RLS, is what lets the
 * caller take a seat in that one session (0008). Presenting a code again returns the same
 * attendance, so a replay never duplicates it (threat model "QR replay").
 */
@Controller('v1')
export class CheckInController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  @Post('check-ins')
  async checkIn(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CheckInResult> {
    const b = objectBody(body, ['code', 'identity_id']);
    const requested = optionalUuid(b.identity_id, 'identity_id');
    const run = () =>
      this.db.withContext({ accountId: actor.accountId }, (c) =>
        this.checkInWith(c, b.code, requested, actor.accountId, req.requestId),
      );
    let result: { created: boolean; body: CheckInResult };
    try {
      result = await run();
    } catch (err) {
      // A parallel check-in of the same student won the unique index: return that attendance.
      if ((err as { code?: string }).code !== '23505') throw err;
      result = await run();
    }
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.body;
  }

  private async checkInWith(
    c: PoolClient,
    code: unknown,
    requested: string | undefined,
    accountId: string,
    requestId: string | undefined,
  ): Promise<{ created: boolean; body: CheckInResult }> {
    await presentSecret(c, code, INVALID);
    // The row lock serializes seat accounting for this session (last seat race).
    const s = (
      await c.query<{
        id: string;
        tenant_id: string;
        academy_id: string;
        title: string;
        starts_at: Date;
        status: string;
        open: boolean;
        capacity: number;
        seats_taken: number;
      }>(
        `SELECT s.id, s.tenant_id, s.academy_id, s.title, s.starts_at, s.status, s.capacity, s.seats_taken,
                now() < s.ends_at AS open
           FROM class_session s
          WHERE s.id IN (SELECT k.session_id FROM class_session_code k WHERE k.code_hash = app.secret_hash())
            FOR UPDATE OF s`,
      )
    ).rows[0];
    if (!s || s.status !== 'scheduled' || !s.open)
      throw new ProblemException(HttpStatus.NOT_FOUND, INVALID);

    // Whose attendance: the caller's own identity, or a minor they are the verified guardian of.
    const identity = (
      await c.query<{ id: string }>(
        requested
          ? 'SELECT id FROM martial_identity WHERE id = $1 AND app.may_act_for(id)'
          : 'SELECT id FROM martial_identity WHERE account_id = $1 AND app.may_act_for(id)',
        [requested ?? accountId],
      )
    ).rows[0];
    if (!identity)
      throw new ProblemException(
        HttpStatus.FORBIDDEN,
        'Cannot check in this identity',
        'minors are checked in by their verified guardian',
      );
    const af = (
      await c.query<{ id: string; minor: boolean; ok: boolean; academy_name: string }>(
        `SELECT af.id, af.subject_is_minor AS minor, a.name AS academy_name,
                (NOT af.subject_is_minor
                 OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation')) AS ok
           FROM affiliation af JOIN academy a ON a.id = af.academy_id
          WHERE af.tenant_id = $1 AND af.academy_id = $2 AND af.identity_id = $3 AND af.status = 'approved'`,
        [s.tenant_id, s.academy_id, identity.id],
      )
    ).rows[0];
    if (!af)
      throw new ProblemException(
        HttpStatus.FORBIDDEN,
        'Not an active member of this academy',
        'an approved affiliation is required',
      );
    if (!af.ok) throw new ProblemException(HttpStatus.CONFLICT, 'Guardian consent required');

    const out = (id: string, status: string, method: string): CheckInResult => ({
      attendance_id: id,
      session_id: s.id,
      session_title: s.title,
      starts_at: s.starts_at.toISOString(),
      academy_name: af.academy_name,
      identity_id: identity.id,
      status,
      method,
    });
    const existing = (
      await c.query<{ id: string; status: string; method: string }>(
        `SELECT id, status, method FROM attendance
          WHERE session_id = $1 AND affiliation_id = $2 AND status IN ('pending', 'confirmed')`,
        [s.id, af.id],
      )
    ).rows[0];
    if (existing)
      return { created: false, body: out(existing.id, existing.status, existing.method) };
    if (s.seats_taken >= s.capacity)
      throw new ProblemException(HttpStatus.CONFLICT, 'Session full');

    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO attendance (tenant_id, session_id, affiliation_id, status, method, recorded_by)
       VALUES ($1, $2, $3, 'confirmed', 'qr', $4) RETURNING id`,
      [s.tenant_id, s.id, af.id, accountId],
    );
    const id = rows[0]!.id;
    await this.audit.record(c, {
      tenantId: s.tenant_id,
      actorAccountId: accountId,
      action: 'attendance.confirmed',
      resourceType: 'attendance',
      resourceId: id,
      requestId,
      outcome: 'succeeded',
      details: { method: 'qr', minor: af.minor },
    });
    await this.outbox.enqueue(c, {
      tenantId: s.tenant_id,
      type: 'attendance.confirmed',
      payload: { attendance_id: id, session_id: s.id, student_id: af.id },
    });
    return { created: true, body: out(id, 'confirmed', 'qr') };
  }

  /** Attendance passport (SPORT-10, PARENT-08): own history and that of guarded minors. */
  @Get('me/attendance')
  async mine(@Actor() actor: { accountId: string }): Promise<{ items: MyAttendance[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<MyAttendance & { starts_at: Date }>(
        `SELECT at.id AS attendance_id, af.identity_id,
                coalesce(mi.account_id IS DISTINCT FROM $1, true) AS managed,
                a.name AS academy_name, s.title AS session_title, s.starts_at,
                at.status, at.method, at.version
           FROM attendance at
           JOIN affiliation af ON af.id = at.affiliation_id
           JOIN academy a ON a.id = af.academy_id
           JOIN class_session s ON s.id = at.session_id
           JOIN martial_identity mi ON mi.id = af.identity_id
          ORDER BY s.starts_at DESC, at.id
          LIMIT 200`,
        [actor.accountId],
      );
      return { items: rows.map((r) => ({ ...r, starts_at: r.starts_at.toISOString() })) };
    });
  }
}
