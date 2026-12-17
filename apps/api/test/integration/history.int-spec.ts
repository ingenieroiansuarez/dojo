import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import data from '../../src/demo/demo-data.json';
import { asOwner, createTestApp, persona, TENANT_A } from './helpers';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const keysOf = (name: string) => Object.keys(openapi.components.schemas[name].properties).sort();

const BRANCH_A = data.organizations[0]!.branch.id;
const MINOR_A = data.managedIdentities[0]!.id;

type Metrics = {
  identity_id: string;
  days: number | null;
  modalities: {
    modality: 'gi' | 'nogi';
    classes: number;
    diary_entries: number;
    sparring_entries: number;
    validated_sparring: number;
    rounds: number;
    minutes: number;
    results: { submitted_partner: number; flow: number } & Record<string, number>;
  }[];
  positions: { position: string; rounds: number }[];
};

describe('E02-03 history and metrics by modality (Gi/No-Gi)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const entries: string[] = [];
  const sessions: string[] = [];
  let seq = 0;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const key = () => `hist-test-${Date.now()}-${++seq}`;
  // Timeline dates are local to the demo region (history.controller.ts), not UTC.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());

  const metrics = async (p: string, query: Record<string, string | number> = {}) =>
    (await http().get('/v1/me/metrics').query(query).set(auth(p)).expect(200)).body as Metrics;
  const of = (m: Metrics, modality: 'gi' | 'nogi') =>
    m.modalities.find((x) => x.modality === modality)!;

  const write = async (p: string, body: Record<string, unknown>) => {
    const id = randomUUID();
    entries.push(id);
    await http()
      .post('/v1/me/journal')
      .set(auth(p))
      .send({ entry_id: id, occurred_on: today, ...body })
      .expect(201);
    return id;
  };

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of [
      'demo-student',
      'demo-owner',
      'demo-instructor',
      'demo-guardian',
      'demo-other',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
  });

  afterAll(async () => {
    await asOwner(async (c) => {
      await c.query('DELETE FROM journal_entry WHERE id = ANY($1)', [entries]);
      if (sessions.length === 0) return;
      await c.query('BEGIN');
      await c.query(
        'ALTER TABLE attendance_history DISABLE TRIGGER attendance_history_append_only',
      );
      await c.query(
        'DELETE FROM attendance_history WHERE attendance_id IN (SELECT id FROM attendance WHERE session_id = ANY($1))',
        [sessions],
      );
      await c.query('ALTER TABLE attendance_history ENABLE TRIGGER attendance_history_append_only');
      await c.query('DELETE FROM attendance WHERE session_id = ANY($1)', [sessions]);
      await c.query('DELETE FROM class_session WHERE id = ANY($1)', [sessions]);
      await c.query('COMMIT');
    });
    await app?.close();
  });

  it('classes carry a modality; confirmed No-Gi attendance counts on the No-Gi side', async () => {
    const start = new Date(Date.now() - 5 * 60_000);
    const body = {
      branch_id: BRANCH_A,
      title: 'No-Gi avanzado',
      starts_at: start.toISOString(),
      ends_at: new Date(start.getTime() + 3600_000).toISOString(),
      capacity: 10,
    };
    await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
      .send({ ...body, modality: 'judo' })
      .expect(422);
    const created = await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
      .send({ ...body, modality: 'nogi' })
      .expect(201);
    sessions.push(created.body.session_id);
    expect(created.body.modality).toBe('nogi');
    expect(Object.keys(created.body).sort()).toEqual(keysOf('ClassSession'));
    // Without a modality a class is Gi, as every class before this change.
    const gi = await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
      .send({ ...body, title: 'Fundamentos Gi' })
      .expect(201);
    sessions.push(gi.body.session_id);
    expect(gi.body.modality).toBe('gi');

    const before = await metrics('demo-student', { days: 30 });
    const roster = (await http().get('/v1/students').set(staff('demo-owner')).expect(200)).body
      .items as { affiliation_id: string; identity_id: string }[];
    const student = roster.find((r) => r.identity_id === persona('demo-student').identity!.id)!;
    await http()
      .post(`/v1/sessions/${created.body.session_id}/attendance`)
      .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
      .send({ affiliation_id: student.affiliation_id, reason: 'no_device' })
      .expect(201);
    const after = await metrics('demo-student', { days: 30 });
    expect(of(after, 'nogi').classes).toBe(of(before, 'nogi').classes + 1);
    expect(of(after, 'gi').classes).toBe(of(before, 'gi').classes);

    const history = await http().get('/v1/me/history').set(auth('demo-student')).expect(200);
    const item = history.body.items.find(
      (i: { kind: string; title: string; modality: string }) =>
        i.kind === 'class' && i.title === 'No-Gi avanzado',
    );
    expect(item).toMatchObject({ modality: 'nogi', on: today, academy_name: expect.any(String) });
    expect(Object.keys(item).sort()).toEqual(keysOf('HistoryItem'));
  });

  it('metrics split diary and sparring by modality, with results, minutes and positions', async () => {
    const before = await metrics('demo-student', { days: 30 });
    expect(Object.keys(before).sort()).toEqual(keysOf('MyMetrics'));
    expect(before.days).toBe(30);
    expect(before.modalities.map((m) => m.modality)).toEqual(['gi', 'nogi']);
    await write('demo-student', { kind: 'diary', modality: 'gi', notes: 'Pasajes de guardia' });
    const sparId = await write('demo-student', {
      kind: 'sparring',
      modality: 'nogi',
      rounds: [
        { minutes: 5, result: 'submitted_partner', positions: ['pos-mount'] },
        { minutes: 6, result: 'flow', positions: ['pos-mount', 'pos-back-control'] },
      ],
    });
    const after = await metrics('demo-student', { days: 30 });
    expect(of(after, 'gi').diary_entries).toBe(of(before, 'gi').diary_entries + 1);
    expect(of(after, 'gi').rounds).toBe(of(before, 'gi').rounds);
    const nogi = of(after, 'nogi');
    expect(nogi.sparring_entries).toBe(of(before, 'nogi').sparring_entries + 1);
    expect(nogi.rounds).toBe(of(before, 'nogi').rounds + 2);
    expect(nogi.minutes).toBe(of(before, 'nogi').minutes + 11);
    expect(nogi.results.submitted_partner).toBe(of(before, 'nogi').results.submitted_partner + 1);
    expect(nogi.results.flow).toBe(of(before, 'nogi').results.flow + 1);
    // Self-reported sparring is not validated: validation stays with the academy.
    expect(nogi.validated_sparring).toBe(of(before, 'nogi').validated_sparring);
    const mount = (m: Metrics) => m.positions.find((p) => p.position === 'pos-mount')?.rounds ?? 0;
    expect(mount(after)).toBe(mount(before) + 2);

    // An entry dated before the period stays out of it, but counts for all time.
    const old = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
    const allBefore = await metrics('demo-student');
    expect(allBefore.days).toBeNull();
    await write('demo-student', {
      kind: 'diary',
      modality: 'nogi',
      occurred_on: old,
      notes: 'Antes',
    });
    expect(of(await metrics('demo-student', { days: 30 }), 'nogi').diary_entries).toBe(
      nogi.diary_entries,
    );
    expect(of(await metrics('demo-student'), 'nogi').diary_entries).toBe(
      of(allBefore, 'nogi').diary_entries + 1,
    );

    const history = await http().get('/v1/me/history').set(auth('demo-student')).expect(200);
    expect(history.body.items).toContainEqual(
      expect.objectContaining({
        kind: 'sparring',
        ref_id: sparId,
        modality: 'nogi',
        rounds: 2,
        provenance: 'self',
      }),
    );
    // Newest first.
    const dates = history.body.items.map((i: { on: string }) => i.on);
    expect([...dates].sort().reverse()).toEqual(dates);

    for (const q of [{ days: 7 }, { days: 'all' }, { discipline_code: 'BJJ!' }])
      await http().get('/v1/me/metrics').query(q).set(auth('demo-student')).expect(422);
  });

  it('only the holder or a minor’s guardian reads a history; nobody else, staff included', async () => {
    const minorEntry = await write('demo-guardian', {
      identity_id: MINOR_A,
      kind: 'sparring',
      modality: 'gi',
      rounds: [{ minutes: 4, result: 'flow' }],
    });
    const minor = await http()
      .get('/v1/me/history')
      .query({ identity_id: MINOR_A })
      .set(auth('demo-guardian'))
      .expect(200);
    expect(minor.body.identity_id).toBe(MINOR_A);
    expect(minor.body.items.map((i: { ref_id: string }) => i.ref_id)).toContain(minorEntry);
    expect(minor.body.items.every((i: { identity_id: string }) => i.identity_id === MINOR_A)).toBe(
      true,
    );
    const m = await metrics('demo-guardian', { identity_id: MINOR_A });
    expect(of(m, 'gi').sparring_entries).toBeGreaterThanOrEqual(1);

    // The guardian holds no martial identity of their own: the default subject is not found.
    await http().get('/v1/me/history').set(auth('demo-guardian')).expect(404);

    const student = persona('demo-student').identity!.id;
    for (const p of ['demo-student', 'demo-instructor', 'demo-owner', 'demo-other']) {
      await http().get('/v1/me/history').query({ identity_id: MINOR_A }).set(auth(p)).expect(404);
      await http().get('/v1/me/metrics').query({ identity_id: MINOR_A }).set(auth(p)).expect(404);
    }
    // Staff of the student's academy do not read the student's history through this route either.
    await http()
      .get('/v1/me/history')
      .query({ identity_id: student })
      .set(auth('demo-instructor'))
      .expect(404);
    await http()
      .get('/v1/me/history')
      .query({ identity_id: 'not-a-uuid' })
      .set(auth('demo-student'))
      .expect(422);
    await http().get('/v1/me/history').expect(401);
  });
});
