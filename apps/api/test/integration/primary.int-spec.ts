import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';

const ACADEMY_B = '0b000000-0000-4000-8000-0000000000a1';
const STUDENT = '2a000000-0000-4000-8000-000000000001';
const MINOR_A = '2a000000-0000-4000-8000-0000000000c1';

interface Mine {
  affiliation_id: string;
  tenant_id: string;
  identity_id: string;
  status: string;
  is_primary: boolean;
}

describe('E01-01 the holder chooses one primary academy (D02-08)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staffB = () => ({ ...auth('demo-other'), 'X-Tenant-Id': TENANT_B });
  const mine = async (p: string) =>
    (await http().get('/v1/me/affiliations').set(auth(p)).expect(200)).body.items as Mine[];
  const primary = (p: string, id: string) =>
    http().post(`/v1/me/affiliations/${id}/primary`).set(auth(p)).send({});

  const cleanup = () =>
    asOwner(async (c) => {
      await c.query('DELETE FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
        TENANT_B,
        STUDENT,
      ]);
      await c.query('DELETE FROM academy_invitation WHERE tenant_id = $1', [TENANT_B]);
      // Back to the seeded state: the student's home academy is primary, the minor has none.
      await c.query(
        `UPDATE affiliation SET is_primary = true, version = version + 1
          WHERE tenant_id = $1 AND identity_id = $2 AND NOT is_primary`,
        [TENANT_A, STUDENT],
      );
      await c.query(
        `UPDATE affiliation SET is_primary = false, version = version + 1
          WHERE identity_id = $1 AND is_primary`,
        [MINOR_A],
      );
    });

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of ['demo-student', 'demo-other', 'demo-owner', 'demo-guardian'])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await app?.close();
  });

  it('moves the primary flag to another approved academy, only once approved, and audits it', async () => {
    const home = (await mine('demo-student')).find((a) => a.tenant_id === TENANT_A)!;
    expect(home.is_primary).toBe(true);

    const token = (
      await http().post(`/v1/academies/${ACADEMY_B}/invitations`).set(staffB()).send({}).expect(201)
    ).body.token;
    const requested = (
      await http()
        .post('/v1/invitations/redeem')
        .set(auth('demo-student'))
        .send({ token })
        .expect(201)
    ).body.affiliation_id as string;

    const early = await primary('demo-student', requested).expect(409);
    expect(early.body.title).toBe('Affiliation not approved');

    await http()
      .post(`/v1/affiliations/${requested}/decision`)
      .set(staffB())
      .set('Idempotency-Key', `primary-${requested}`)
      .send({ decision: 'approve', expected_version: 1 })
      .expect(200);

    const set = await primary('demo-student', requested).expect(200);
    expect(set.body).toMatchObject({ affiliation_id: requested, is_primary: true });
    const after = await mine('demo-student');
    expect(after.filter((a) => a.is_primary).map((a) => a.affiliation_id)).toEqual([requested]);

    // Repeating is a no-op and writes no second audit row.
    await primary('demo-student', requested).expect(200);
    const audit = await asOwner((c) =>
      c.query(
        `SELECT tenant_id, details FROM audit_log
          WHERE action = 'affiliation.primary_set' AND resource_id = $1`,
        [requested],
      ),
    );
    expect(audit.rows).toEqual([{ tenant_id: TENANT_B, details: { replaced_previous: true } }]);

    // Someone else's affiliation is not found, whatever it is.
    await primary('demo-owner', requested).expect(404);
  });

  it('a verified guardian chooses for the minor', async () => {
    const minor = (await mine('demo-guardian')).find((a) => a.identity_id === MINOR_A)!;
    expect(minor.is_primary).toBe(false);
    const set = await primary('demo-guardian', minor.affiliation_id).expect(200);
    expect(set.body).toMatchObject({ is_primary: true, managed: true });
  });

  it('staff never set the flag and the subject never decides status', async () => {
    const affiliationId = (await mine('demo-student')).find(
      (a) => a.tenant_id === TENANT_A,
    )!.affiliation_id;
    await expect(
      asRuntime({ accountId: persona('demo-owner').accountId, tenantId: TENANT_A }, (c) =>
        c.query(
          'UPDATE affiliation SET is_primary = NOT is_primary, version = version + 1 WHERE id = $1',
          [affiliationId],
        ),
      ),
    ).rejects.toThrow('only the holder chooses the primary academy');
    await expect(
      asRuntime({ accountId: persona('demo-student').accountId }, (c) =>
        c.query(`UPDATE affiliation SET status = 'inactive', version = version + 1 WHERE id = $1`, [
          affiliationId,
        ]),
      ),
    ).rejects.toThrow('affiliation decisions belong to the academy');
  });

  it('leaving the academy drops the primary flag', async () => {
    const home = (await mine('demo-student')).find((a) => a.tenant_id === TENANT_A)!;
    await primary('demo-student', home.affiliation_id).expect(200);
    const row = await asRuntime(
      { accountId: persona('demo-owner').accountId, tenantId: TENANT_A },
      (c) =>
        c.query(
          `UPDATE affiliation SET status = 'inactive', version = version + 1 WHERE id = $1
           RETURNING is_primary`,
          [home.affiliation_id],
        ),
    );
    // asRuntime rolls back, so the seeded affiliation stays approved.
    expect(row.rows).toEqual([{ is_primary: false }]);
  });
});
