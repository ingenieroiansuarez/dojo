import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  asOwner,
  asRuntime,
  asRuntimeWithTemporaryGrant,
  createTestApp,
  persona,
  TENANT_A,
  TENANT_B,
} from './helpers';
import data from '../../src/demo/demo-data.json';
import { hashSecret } from '../../src/identity/secrets';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const keysOf = (name: string) => Object.keys(openapi.components.schemas[name].properties).sort();

const BRANCH_A = data.organizations[0]!.branch.id;
const BRANCH_B = data.organizations[1]!.branch.id;
const MINOR_A = '2a000000-0000-4000-8000-0000000000c1';
const SCOPE = 'minor_tenant_participation';

describe('E02-01 class sessions, rotating QR check-in, manual check-in and corrections', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const created: string[] = [];
  let seq = 0;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const key = () => `sess-test-${Date.now()}-${++seq}`;

  /** A session open for check-in right now (started 5 minutes ago). */
  const createSession = async (
    over: Partial<{ capacity: number; startsInMin: number; tenant: string; branch: string }> = {},
  ) => {
    const start = new Date(Date.now() + (over.startsInMin ?? -5) * 60_000);
    const owner = over.tenant === TENANT_B ? 'demo-other' : 'demo-owner';
    const res = await http()
      .post('/v1/sessions')
      .set({ ...staff(owner, over.tenant ?? TENANT_A), 'Idempotency-Key': key() })
      .send({
        branch_id: over.branch ?? BRANCH_A,
        title: 'Clase de prueba',
        starts_at: start.toISOString(),
        ends_at: new Date(start.getTime() + 60 * 60_000).toISOString(),
        capacity: over.capacity ?? 10,
      })
      .expect(201);
    created.push(res.body.session_id);
    return res.body as { session_id: string; seats_taken: number; capacity: number };
  };
  const issue = async (sessionId: string, p = 'demo-instructor', tenant = TENANT_A) =>
    (await http().post(`/v1/sessions/${sessionId}/checkin-codes`).set(staff(p, tenant)).expect(201))
      .body as { code: string; expires_at: string; refresh_after_seconds: number };
  const checkIn = (p: string, body: object) => http().post('/v1/check-ins').set(auth(p)).send(body);
  const seats = (id: string) =>
    asOwner(
      async (c) =>
        (await c.query('SELECT seats_taken FROM class_session WHERE id = $1', [id])).rows[0]
          .seats_taken as number,
    );

  const cleanup = () =>
    asOwner(async (c) => {
      if (created.length === 0) return;
      await c.query('BEGIN');
      await c.query(
        'ALTER TABLE attendance_history DISABLE TRIGGER attendance_history_append_only',
      );
      await c.query(
        'DELETE FROM attendance_history WHERE attendance_id IN (SELECT id FROM attendance WHERE session_id = ANY($1))',
        [created],
      );
      await c.query('ALTER TABLE attendance_history ENABLE TRIGGER attendance_history_append_only');
      await c.query('DELETE FROM attendance WHERE session_id = ANY($1)', [created]);
      await c.query('DELETE FROM class_session_code WHERE session_id = ANY($1)', [created]);
      await c.query('DELETE FROM class_session WHERE id = ANY($1)', [created]);
      await c.query('COMMIT');
    });

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of [
      'demo-student',
      'demo-instructor',
      'demo-guardian',
      'demo-owner',
      'demo-other',
      'demo-student-b',
      'demo-applicant',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
  });
  afterAll(async () => {
    await cleanup();
    await app?.close();
  });

  it('staff create and list sessions in their tenant only; students cannot create', async () => {
    const branches = await http().get('/v1/branches').set(staff('demo-instructor')).expect(200);
    expect(branches.body.items).toEqual([
      expect.objectContaining({ branch_id: BRANCH_A, timezone: 'America/Bogota' }),
    ]);
    expect(Object.keys(branches.body.items[0]).sort()).toEqual(keysOf('BranchSummary'));
    await http().get('/v1/branches').set(staff('demo-student')).expect(403);
    const k = key();
    const start = new Date(Date.now() + 3600_000);
    const body = {
      branch_id: BRANCH_A,
      title: 'Fundamentos',
      starts_at: start.toISOString(),
      ends_at: new Date(start.getTime() + 3600_000).toISOString(),
      capacity: 12,
    };
    const first = await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    created.push(first.body.session_id);
    expect(first.body).toMatchObject({
      title: 'Fundamentos',
      capacity: 12,
      seats_taken: 0,
      status: 'scheduled',
    });
    // Contract: responses carry exactly the fields of 07_API_CONTRACTS/openapi.json.
    expect(Object.keys(first.body).sort()).toEqual(keysOf('ClassSession'));
    const replay = await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.session_id).toBe(first.body.session_id);

    const list = await http().get('/v1/sessions').set(staff('demo-instructor')).expect(200);
    expect(list.body.items.map((s: { session_id: string }) => s.session_id)).toContain(
      first.body.session_id,
    );
    const listB = await http().get('/v1/sessions').set(staff('demo-other', TENANT_B)).expect(200);
    expect(listB.body.items.map((s: { session_id: string }) => s.session_id)).not.toContain(
      first.body.session_id,
    );
    await http()
      .get(`/v1/sessions/${first.body.session_id}`)
      .set(staff('demo-other', TENANT_B))
      .expect(404);

    // A branch of another tenant is just "not found"; students hold no staff role.
    await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
      .send({ ...body, branch_id: BRANCH_B })
      .expect(404);
    await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-student'), 'Idempotency-Key': key() })
      .send(body)
      .expect(403);
    await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
      .send({ ...body, ends_at: body.starts_at })
      .expect(422);
  });

  it('QR check-in confirms once; replaying the code never duplicates the attendance', async () => {
    const s = await createSession();
    const code = await issue(s.session_id);
    expect(code.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Date(code.expires_at).getTime() - Date.now()).toBeLessThanOrEqual(60_000);

    const first = await checkIn('demo-student', { code: code.code }).expect(201);
    expect(first.body).toMatchObject({
      session_id: s.session_id,
      status: 'confirmed',
      method: 'qr',
    });
    expect(Object.keys(first.body).sort()).toEqual(keysOf('CheckInResult'));
    const again = await checkIn('demo-student', { code: code.code }).expect(200);
    expect(again.body.attendance_id).toBe(first.body.attendance_id);
    // A newer code for the same session also finds the same attendance.
    const fresh = await issue(s.session_id);
    expect(
      (await checkIn('demo-student', { code: fresh.code }).expect(200)).body.attendance_id,
    ).toBe(first.body.attendance_id);
    expect(await seats(s.session_id)).toBe(1);

    const trail = await asOwner(async (c) => ({
      history: (
        await c.query('SELECT version, status FROM attendance_history WHERE attendance_id = $1', [
          first.body.attendance_id,
        ])
      ).rows,
      events: (
        await c.query(
          `SELECT tenant_id, payload FROM outbox WHERE event_type = 'attendance.confirmed'
              AND payload->>'attendance_id' = $1`,
          [first.body.attendance_id],
        )
      ).rows,
      audit: (
        await c.query('SELECT tenant_id, details FROM audit_log WHERE resource_id = $1', [
          first.body.attendance_id,
        ])
      ).rows,
      codes: (
        await c.query('SELECT count(*)::int AS n FROM class_session_code WHERE code_hash = $1', [
          hashSecret(code.code),
        ])
      ).rows[0].n,
    }));
    expect(trail.history).toEqual([{ version: 1, status: 'confirmed' }]);
    expect(trail.events).toEqual([
      {
        tenant_id: TENANT_A,
        payload: expect.objectContaining({
          session_id: s.session_id,
          attendance_id: first.body.attendance_id,
        }),
      },
    ]);
    expect(trail.audit).toEqual([{ tenant_id: TENANT_A, details: { method: 'qr', minor: false } }]);
    // Only the hash is stored.
    expect(trail.codes).toBe(1);

    const mine = await http().get('/v1/me/attendance').set(auth('demo-student')).expect(200);
    expect(Object.keys(mine.body.items[0]).sort()).toEqual(keysOf('MyAttendance'));
    expect(mine.body.items).toContainEqual(
      expect.objectContaining({
        attendance_id: first.body.attendance_id,
        managed: false,
        status: 'confirmed',
      }),
    );
  });

  it('rejects expired, unknown and foreign codes, and codes outside the check-in window', async () => {
    const s = await createSession();
    const code = await issue(s.session_id);
    await asOwner((c) =>
      c.query(
        `UPDATE class_session_code SET created_at = now() - interval '2 minutes',
                expires_at = now() - interval '1 minute' WHERE code_hash = $1`,
        [hashSecret(code.code)],
      ),
    );
    await checkIn('demo-student', { code: code.code }).expect(404);
    await checkIn('demo-student', { code: 'x'.repeat(43) }).expect(404);
    await checkIn('demo-student', { code: 'not-a-code' }).expect(404);

    // A student of another tenant, and an applicant whose affiliation is not approved yet.
    const live = await issue(s.session_id);
    await checkIn('demo-student-b', { code: live.code }).expect(403);
    await checkIn('demo-applicant', { code: live.code }).expect(403);
    // The other tenant's staff cannot issue codes for this session.
    await http()
      .post(`/v1/sessions/${s.session_id}/checkin-codes`)
      .set(staff('demo-other', TENANT_B))
      .expect(404);

    // Tomorrow's session: no code can exist yet, not even through SQL.
    const later = await createSession({ startsInMin: 24 * 60 });
    await http()
      .post(`/v1/sessions/${later.session_id}/checkin-codes`)
      .set(staff('demo-instructor'))
      .expect(409);
    await expect(
      asRuntime({ accountId: persona('demo-instructor').accountId, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO class_session_code (code_hash, tenant_id, session_id, issued_by, expires_at)
           VALUES (repeat('a', 64), $1, $2, $3, now() + interval '30 seconds')`,
          [TENANT_A, later.session_id, persona('demo-instructor').accountId],
        ),
      ),
    ).rejects.toThrow(/check-in is not open/);
  });

  it('enforces capacity, including two students racing for the last seat', async () => {
    const s = await createSession({ capacity: 1 });
    const code = await issue(s.session_id);
    const results = await Promise.all([
      checkIn('demo-student', { code: code.code }),
      checkIn('demo-instructor', { code: code.code }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.title).toBe('Session full');
    expect(await seats(s.session_id)).toBe(1);
  });

  it('staff record manual check-ins with a reason, and correct them with a new version', async () => {
    const s = await createSession();
    const roster = (await http().get('/v1/students').set(staff('demo-owner')).expect(200)).body
      .items as {
      affiliation_id: string;
      identity_id: string;
      status: string;
    }[];
    const student = roster.find((r) => r.identity_id === persona('demo-student').identity!.id)!;
    const manual = (body: object, p = 'demo-owner', k = key()) =>
      http()
        .post(`/v1/sessions/${s.session_id}/attendance`)
        .set({ ...staff(p), 'Idempotency-Key': k })
        .send(body);

    await manual({ affiliation_id: student.affiliation_id }).expect(422);
    await manual({ affiliation_id: student.affiliation_id, reason: 'free text' }).expect(422);
    await manual(
      { affiliation_id: student.affiliation_id, reason: 'no_device' },
      'demo-student',
    ).expect(403);
    const k = key();
    const rec = await manual(
      { affiliation_id: student.affiliation_id, reason: 'no_device' },
      'demo-owner',
      k,
    ).expect(201);
    expect(rec.body).toMatchObject({ method: 'manual', manual_reason: 'no_device', version: 1 });
    expect(Object.keys(rec.body).sort()).toEqual(keysOf('SessionAttendance'));
    const replay = await manual(
      { affiliation_id: student.affiliation_id, reason: 'no_device' },
      'demo-owner',
      k,
    ).expect(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    await manual({ affiliation_id: student.affiliation_id, reason: 'late_arrival' }).expect(409);
    // An affiliation of another tenant is not found.
    const other = (await http().get('/v1/students').set(staff('demo-other', TENANT_B)).expect(200))
      .body.items[0];
    await manual({ affiliation_id: other.affiliation_id, reason: 'other' }).expect(404);
    expect(await seats(s.session_id)).toBe(1);

    const correct = (body: object, p = 'demo-instructor') =>
      http()
        .post(`/v1/attendance/${rec.body.attendance_id}/correct`)
        .set({ ...staff(p), 'Idempotency-Key': key() })
        .send(body);
    await correct({ reason: 'not_present', expected_version: 1 }, 'demo-other').expect(403);
    await correct({ reason: 'not_present', expected_version: 2 }).expect(409);
    const fixed = await correct({ reason: 'not_present', expected_version: 1 }).expect(200);
    expect(fixed.body).toMatchObject({
      status: 'corrected',
      correction_reason: 'not_present',
      version: 2,
    });
    await correct({ reason: 'duplicate', expected_version: 2 }).expect(409);
    expect(await seats(s.session_id)).toBe(0);

    const trail = await asOwner(async (c) => ({
      history: (
        await c.query(
          'SELECT version, status, reason FROM attendance_history WHERE attendance_id = $1 ORDER BY version',
          [rec.body.attendance_id],
        )
      ).rows,
      events: (
        await c.query(
          `SELECT event_type FROM outbox WHERE payload->>'attendance_id' = $1 ORDER BY occurred_at`,
          [rec.body.attendance_id],
        )
      ).rows.map((r) => r.event_type),
    }));
    expect(trail.history).toEqual([
      { version: 1, status: 'confirmed', reason: 'no_device' },
      { version: 2, status: 'corrected', reason: 'not_present' },
    ]);
    expect(trail.events).toEqual(['attendance.confirmed', 'attendance.corrected']);

    // The slot is free again for the right record.
    await manual({ affiliation_id: student.affiliation_id, reason: 'other' }).expect(201);
  });

  it('a guardian checks in their minor; without live consent nobody reads or writes it', async () => {
    const s = await createSession();
    const code = await issue(s.session_id);
    // The minor has no account: only the verified guardian can act for them.
    await checkIn('demo-student', { code: code.code, identity_id: MINOR_A }).expect(403);
    const minor = await checkIn('demo-guardian', { code: code.code, identity_id: MINOR_A }).expect(
      201,
    );
    const detail = async () =>
      (await http().get(`/v1/sessions/${s.session_id}`).set(staff('demo-owner')).expect(200)).body
        .attendance as { attendance_id: string }[];
    expect((await detail()).map((a) => a.attendance_id)).toContain(minor.body.attendance_id);
    const guardianView = await http()
      .get('/v1/me/attendance')
      .set(auth('demo-guardian'))
      .expect(200);
    expect(guardianView.body.items).toContainEqual(
      expect.objectContaining({
        attendance_id: minor.body.attendance_id,
        identity_id: MINOR_A,
        managed: true,
      }),
    );

    const consent = (
      (await http().get('/v1/me/consents').set(auth('demo-guardian')).expect(200)).body.items as {
        consent_id: string;
        tenant_id: string;
        subject_identity_id: string;
        status: string;
      }[]
    ).find(
      (c) =>
        c.tenant_id === TENANT_A && c.subject_identity_id === MINOR_A && c.status === 'granted',
    )!;
    // Staff record and correct the minor's attendance in another class, keeping their keys.
    const minorAffiliation = (
      await asOwner((c) =>
        c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
          TENANT_A,
          MINOR_A,
        ]),
      )
    ).rows[0].id as string;
    const s2 = await createSession();
    const manualKey = key();
    const recorded = await http()
      .post(`/v1/sessions/${s2.session_id}/attendance`)
      .set({ ...staff('demo-owner'), 'Idempotency-Key': manualKey })
      .send({ affiliation_id: minorAffiliation, reason: 'guardian_request' })
      .expect(201);
    const correctKey = key();
    await http()
      .post(`/v1/attendance/${recorded.body.attendance_id}/correct`)
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': correctKey })
      .send({ reason: 'duplicate', expected_version: 1 })
      .expect(200);
    await http()
      .post(`/v1/consents/${consent.consent_id}/revoke`)
      .set(auth('demo-guardian'))
      .expect(200);
    try {
      expect((await detail()).map((a) => a.attendance_id)).not.toContain(minor.body.attendance_id);
      const fresh = await issue(s.session_id);
      await checkIn('demo-guardian', { code: fresh.code, identity_id: MINOR_A }).expect(409);
      // A retry with the original key must not reveal the minor either.
      await http()
        .post(`/v1/sessions/${s2.session_id}/attendance`)
        .set({ ...staff('demo-owner'), 'Idempotency-Key': manualKey })
        .send({ affiliation_id: minorAffiliation, reason: 'guardian_request' })
        .expect(404);
      await http()
        .post(`/v1/attendance/${recorded.body.attendance_id}/correct`)
        .set({ ...staff('demo-instructor'), 'Idempotency-Key': correctKey })
        .send({ reason: 'duplicate', expected_version: 1 })
        .expect(404);
    } finally {
      const affiliation = (
        await http().get('/v1/me/affiliations').set(auth('demo-guardian')).expect(200)
      ).body.items.find(
        (a: { identity_id: string; tenant_id: string }) =>
          a.identity_id === MINOR_A && a.tenant_id === TENANT_A,
      );
      const doc = (
        await http()
          .get('/v1/consent-documents/current')
          .query({ scope: SCOPE })
          .set(auth('demo-guardian'))
          .expect(200)
      ).body;
      await http()
        .post('/v1/consents')
        .set(auth('demo-guardian'))
        .send({ affiliation_id: affiliation.affiliation_id, document_id: doc.document_id })
        .expect(201);
    }
  });

  it('RLS: no attendance without a live code, no seat edits, no foreign reads, history append-only', async () => {
    const s = await createSession();
    const student = persona('demo-student');
    const affiliationId = (
      await asOwner((c) =>
        c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
          TENANT_A,
          student.identity!.id,
        ]),
      )
    ).rows[0].id as string;
    // Subject side without presenting a code.
    await expect(
      asRuntime({ accountId: student.accountId }, (c) =>
        c.query(
          `INSERT INTO attendance (tenant_id, session_id, affiliation_id, status, method, recorded_by)
           VALUES ($1, $2, $3, 'confirmed', 'qr', $4)`,
          [TENANT_A, s.session_id, affiliationId, student.accountId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // Staff cannot record in someone else's name, nor as already corrected.
    await expect(
      asRuntime({ accountId: persona('demo-owner').accountId, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO attendance (tenant_id, session_id, affiliation_id, status, method, manual_reason, recorded_by)
           VALUES ($1, $2, $3, 'confirmed', 'manual', 'other', $4)`,
          [TENANT_A, s.session_id, affiliationId, persona('demo-instructor').accountId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // seats_taken only moves with attendance.
    await expect(
      asRuntime({ accountId: persona('demo-owner').accountId, tenantId: TENANT_A }, (c) =>
        c.query('UPDATE class_session SET seats_taken = 5 WHERE id = $1', [s.session_id]),
      ),
    ).rejects.toThrow(/maintained by attendance/);

    const code = await issue(s.session_id);
    const id = (await checkIn('demo-student', { code: code.code }).expect(201)).body
      .attendance_id as string;
    // Tenant B sees nothing of tenant A, even knowing the ids.
    const leaked = await asRuntime(
      { accountId: persona('demo-other').accountId, tenantId: TENANT_B },
      async (c) => ({
        a: (await c.query('SELECT 1 FROM attendance WHERE id = $1', [id])).rowCount,
        h: (await c.query('SELECT 1 FROM attendance_history WHERE attendance_id = $1', [id]))
          .rowCount,
        s: (await c.query('SELECT 1 FROM class_session WHERE id = $1', [s.session_id])).rowCount,
        k: (await c.query('SELECT 1 FROM class_session_code WHERE session_id = $1', [s.session_id]))
          .rowCount,
      }),
    );
    expect(leaked).toEqual({ a: 0, h: 0, s: 0, k: 0 });
    // Another student never sees it either, and nobody sees codes without presenting one.
    const otherStudent = await asRuntime(
      { accountId: persona('demo-student-b').accountId },
      async (c) => ({
        a: (await c.query('SELECT 1 FROM attendance WHERE id = $1', [id])).rowCount,
        k: (await c.query('SELECT 1 FROM class_session_code')).rowCount,
      }),
    );
    expect(otherStudent).toEqual({ a: 0, k: 0 });
    // The subject can never edit or delete their attendance; history is append-only even with grants.
    const edited = await asRuntime({ accountId: student.accountId }, (c) =>
      c.query("UPDATE attendance SET status = 'corrected' WHERE id = $1", [id]),
    );
    expect(edited.rowCount).toBe(0);
    await expect(
      asRuntimeWithTemporaryGrant(
        'GRANT UPDATE, DELETE ON attendance_history',
        { accountId: persona('demo-owner').accountId, tenantId: TENANT_A },
        (c) => c.query('DELETE FROM attendance_history WHERE attendance_id = $1', [id]),
      ),
    ).rejects.toThrow(/append-only/);
  });
});
