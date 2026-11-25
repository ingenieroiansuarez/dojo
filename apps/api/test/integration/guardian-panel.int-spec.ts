import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import data from '../../src/demo/demo-data.json';
import { asOwner, createTestApp, TENANT_A } from './helpers';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const keysOf = (name: string) => Object.keys(openapi.components.schemas[name].properties).sort();

const MINOR_A = data.managedIdentities[0]!.id;
const SCOPE = 'minor_tenant_participation';

interface Minor {
  identity_id: string;
  academies: { affiliation_id: string; consent: { status: string; effective: boolean } }[];
  open_goals: number;
  competitions: number;
  verified_competitions: number;
  shared_entries: number;
}

describe('E02-04 guardian panel (D03-14, US12)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const entries: string[] = [];
  const goals: string[] = [];
  let minorAf: string;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const today = new Date().toISOString().slice(0, 10);
  const panel = async (p: string) =>
    (await http().get('/v1/me/guardian').set(auth(p)).expect(200)).body.minors as Minor[];

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of ['demo-student', 'demo-instructor', 'demo-guardian', 'demo-other'])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    minorAf = (
      await asOwner((c) =>
        c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
          TENANT_A,
          MINOR_A,
        ]),
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await asOwner(async (c) => {
      await c.query('DELETE FROM journal_entry WHERE id = ANY($1)', [entries]);
      await c.query('DELETE FROM goal WHERE id = ANY($1)', [goals]);
    });
    await app?.close();
  });

  it('shows only the minors one guards, with the shape of the contract', async () => {
    await http().get('/v1/me/guardian').expect(401);
    const minors = await panel('demo-guardian');
    expect(minors.map((m) => m.identity_id)).toEqual([MINOR_A]);
    const m = minors[0]!;
    expect(Object.keys(m).sort()).toEqual(keysOf('GuardianMinor'));
    expect(m.academies.map((a) => a.affiliation_id)).toEqual([minorAf]);
    expect(m.academies[0]!.consent).toMatchObject({ status: 'granted', effective: true });
    // Adults, staff and other academies' owners have no minors here, and never see this one.
    for (const p of ['demo-student', 'demo-instructor', 'demo-other'])
      expect(await panel(p)).toEqual([]);
  });

  it('follows goals, results and sharing of the minor', async () => {
    const before = (await panel('demo-guardian'))[0]!;
    const goalId = randomUUID();
    goals.push(goalId);
    await http()
      .post('/v1/me/goals')
      .set(auth('demo-guardian'))
      .send({ goal_id: goalId, identity_id: MINOR_A, title: 'Llegar a todas las clases del mes' })
      .expect(201);
    const entryId = randomUUID();
    entries.push(entryId);
    await http()
      .post('/v1/me/journal')
      .set(auth('demo-guardian'))
      .send({
        entry_id: entryId,
        identity_id: MINOR_A,
        kind: 'competition',
        modality: 'gi',
        occurred_on: today,
        competition: { event_name: 'Festival infantil demo', placement: 1 },
      })
      .expect(201);
    let after = (await panel('demo-guardian'))[0]!;
    expect(after.open_goals).toBe(before.open_goals + 1);
    expect(after.competitions).toBe(before.competitions + 1);
    expect(after.verified_competitions).toBe(before.verified_competitions);
    expect(after.shared_entries).toBe(before.shared_entries);

    await http()
      .post(`/v1/me/journal/${entryId}/shares`)
      .set(auth('demo-guardian'))
      .send({ affiliation_id: minorAf })
      .expect(201);
    await http()
      .post(`/v1/journal/${entryId}/validation`)
      .set({ ...auth('demo-instructor'), 'X-Tenant-Id': TENANT_A })
      .send({ expected_version: 1 })
      .expect(201);
    after = (await panel('demo-guardian'))[0]!;
    expect(after.shared_entries).toBe(before.shared_entries + 1);
    expect(after.verified_competitions).toBe(before.verified_competitions + 1);
  });

  it('shows a withdrawn consent as no longer effective', async () => {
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
    await http()
      .post(`/v1/consents/${consent.consent_id}/revoke`)
      .set(auth('demo-guardian'))
      .expect(200);
    try {
      const a = (await panel('demo-guardian'))[0]!.academies[0]!;
      expect(a.consent).toMatchObject({ status: 'revoked', effective: false });
    } finally {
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
        .send({ affiliation_id: minorAf, document_id: doc.document_id })
        .expect(201);
    }
    const a = (await panel('demo-guardian'))[0]!.academies[0]!;
    expect(a.consent).toMatchObject({ status: 'granted', effective: true });
  });
});
