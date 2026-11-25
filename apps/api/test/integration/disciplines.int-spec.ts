import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';

const STUDENT = '2a000000-0000-4000-8000-000000000001';
const STUDENT_B = '2b000000-0000-4000-8000-000000000001';
const MINOR_A = '2a000000-0000-4000-8000-0000000000c1';

describe('D07-07 disciplines and self-declared experience', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const put = (p: string, code: string, body: object) =>
    http().put(`/v1/me/disciplines/${code}`).set(auth(p)).send(body);
  const staffReads = (p: string, tenantId: string, identity: string) =>
    asRuntime({ accountId: persona(p).accountId, tenantId }, (c) =>
      c.query('SELECT experience FROM identity_discipline WHERE identity_id = $1', [identity]),
    );

  const cleanup = () =>
    asOwner((c) =>
      c.query('DELETE FROM identity_discipline WHERE identity_id = ANY($1)', [
        [STUDENT, STUDENT_B, MINOR_A],
      ]),
    );

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of ['demo-student', 'demo-guardian', 'demo-owner', 'demo-other'])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    await cleanup();
  });
  afterAll(async () => {
    await cleanup();
    await app?.close();
  });

  it('publishes the discipline catalog, BJJ first', async () => {
    const res = await http().get('/v1/disciplines').set(auth('demo-student')).expect(200);
    expect(res.body.items).toEqual([{ code: 'bjj' }]);
  });

  it('the holder declares, changes and removes experience, audited and never as a rank', async () => {
    const empty = await http().get('/v1/me/disciplines').set(auth('demo-student')).expect(200);
    expect(empty.body.items).toEqual([
      expect.objectContaining({ identity_id: STUDENT, managed: false, disciplines: [] }),
    ]);

    const set = await put('demo-student', 'bjj', {
      identity_id: STUDENT,
      experience: 'y1_3',
    }).expect(200);
    expect(set.body.disciplines).toEqual([
      expect.objectContaining({
        discipline_code: 'bjj',
        experience: 'y1_3',
        source: 'self_declared',
      }),
    ]);
    const changed = await put('demo-student', 'bjj', {
      identity_id: STUDENT,
      experience: 'gt_5y',
    }).expect(200);
    expect(changed.body.disciplines[0].experience).toBe('gt_5y');

    const audit = await asOwner((c) =>
      c.query(
        `SELECT tenant_id, details FROM audit_log
          WHERE action = 'identity_discipline.set' AND resource_id = $1 ORDER BY occurred_at`,
        [STUDENT],
      ),
    );
    expect(audit.rows.slice(-2)).toEqual([
      { tenant_id: null, details: { discipline: 'bjj', experience: 'y1_3' } },
      { tenant_id: null, details: { discipline: 'bjj', experience: 'gt_5y' } },
    ]);

    // The home academy's staff read it; another tenant's staff do not.
    expect((await staffReads('demo-owner', TENANT_A, STUDENT)).rows).toEqual([
      { experience: 'gt_5y' },
    ]);
    expect((await staffReads('demo-other', TENANT_B, STUDENT)).rowCount).toBe(0);

    const removed = await http()
      .delete('/v1/me/disciplines/bjj')
      .query({ identity_id: STUDENT })
      .set(auth('demo-student'))
      .expect(200);
    expect(removed.body.disciplines).toEqual([]);
  });

  it('rejects bad input, unknown disciplines and identities the caller does not act for', async () => {
    await put('demo-student', 'bjj', { identity_id: STUDENT, experience: 'black_belt' }).expect(
      422,
    );
    await put('demo-student', 'bjj', { identity_id: STUDENT }).expect(422);
    await put('demo-student', 'judo', { identity_id: STUDENT, experience: 'none' }).expect(404);
    await put('demo-student', 'bjj', { identity_id: STUDENT_B, experience: 'none' }).expect(404);
    await put('demo-student', 'bjj', { identity_id: MINOR_A, experience: 'none' }).expect(404);
  });

  it('a verified guardian declares for the minor', async () => {
    const res = await put('demo-guardian', 'bjj', {
      identity_id: MINOR_A,
      experience: 'lt_1y',
    }).expect(200);
    expect(res.body).toMatchObject({ identity_id: MINOR_A, managed: true });
    const list = await http().get('/v1/me/disciplines').set(auth('demo-guardian')).expect(200);
    expect(list.body.items.map((i: { identity_id: string }) => i.identity_id)).toEqual([MINOR_A]);
  });

  it('tenant staff never write it, even for an identity they can read', async () => {
    await expect(
      asRuntime({ accountId: persona('demo-owner').accountId, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO identity_discipline (identity_id, discipline_code, experience, updated_by)
           VALUES ($1, 'bjj', 'gt_5y', $2)`,
          [STUDENT, persona('demo-owner').accountId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
