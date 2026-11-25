import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import data from '../../src/demo/demo-data.json';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const keysOf = (name: string) => Object.keys(openapi.components.schemas[name].properties).sort();

const MINOR_A = data.managedIdentities[0]!.id;

const affiliationOf = async (identityId: string, tenant = TENANT_A) =>
  (
    await asOwner((c) =>
      c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
        tenant,
        identityId,
      ]),
    )
  ).rows[0].id as string;

const promotionsOf = async (identityId: string) =>
  (
    await asOwner((c) =>
      c.query('SELECT count(*)::int AS n FROM promotion WHERE identity_id = $1', [identityId]),
    )
  ).rows[0].n as number;

describe('E02-04 competition results (D03-11)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const entries: string[] = [];
  let studentAf: string;
  let minorAf: string;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const today = new Date().toISOString().slice(0, 10);
  const student = () => persona('demo-student');

  const result = (over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    entries.push(id);
    return {
      entry_id: id,
      kind: 'competition',
      modality: 'gi',
      occurred_on: today,
      notes: 'Primer torneo del año',
      competition: {
        event_name: 'Open Demo de Primavera',
        organizer: 'Liga demo',
        division: 'Adulto azul pluma',
        placement: 2,
        matches_won: 2,
        matches_lost: 1,
        evidence_url: 'https://example.org/results/demo-2026',
      },
      ...over,
    };
  };

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of ['demo-student', 'demo-instructor', 'demo-guardian', 'demo-other'])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    studentAf = await affiliationOf(student().identity!.id);
    minorAf = await affiliationOf(MINOR_A);
  });

  afterAll(async () => {
    await asOwner((c) => c.query('DELETE FROM journal_entry WHERE id = ANY($1)', [entries]));
    await app?.close();
  });

  it('a result is private until shared; the academy verifies it and it promotes nobody', async () => {
    const before = await promotionsOf(student().identity!.id);
    const body = result();
    const created = await http()
      .post('/v1/me/journal')
      .set(auth('demo-student'))
      .send(body)
      .expect(201);
    expect(Object.keys(created.body).sort()).toEqual(keysOf('JournalEntry'));
    expect(Object.keys(created.body.competition).sort()).toEqual(keysOf('CompetitionResult'));
    expect(created.body).toMatchObject({
      kind: 'competition',
      provenance: 'self',
      rounds: [],
      competition: body.competition,
    });
    await http().post('/v1/me/journal').set(auth('demo-student')).send(body).expect(200);

    // Not shared: the academy neither sees nor verifies it.
    const unshared = await http()
      .get(`/v1/students/${studentAf}/journal`)
      .set(staff('demo-instructor'))
      .expect(200);
    expect(unshared.body.items.map((e: { entry_id: string }) => e.entry_id)).not.toContain(
      body.entry_id,
    );
    await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(404);
    await http()
      .post(`/v1/me/journal/${body.entry_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    const shared = await http()
      .get(`/v1/students/${studentAf}/journal`)
      .set(staff('demo-instructor'))
      .expect(200);
    expect(
      shared.body.items.find((e: { entry_id: string }) => e.entry_id === body.entry_id),
    ).toMatchObject({ competition: { event_name: 'Open Demo de Primavera', placement: 2 } });

    const verified = await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(201);
    expect(verified.body).toMatchObject({ provenance: 'validated' });
    // Another academy sees nothing, the detail included.
    await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-other', TENANT_B))
      .send({ expected_version: 1 })
      .expect(404);
    const inB = await asRuntime(
      { accountId: persona('demo-other').accountId, tenantId: TENANT_B },
      (c) => c.query('SELECT 1 FROM competition_result WHERE entry_id = $1', [body.entry_id]),
    );
    expect(inB.rowCount).toBe(0);

    // History and metrics carry it; nothing is promoted.
    const history = await http().get('/v1/me/history').set(auth('demo-student')).expect(200);
    expect(
      history.body.items.find((i: { ref_id: string }) => i.ref_id === body.entry_id),
    ).toMatchObject({
      kind: 'competition',
      title: 'Open Demo de Primavera',
      placement: 2,
      provenance: 'validated',
      modality: 'gi',
    });
    const metrics = await http()
      .get('/v1/me/metrics')
      .query({ days: 30 })
      .set(auth('demo-student'))
      .expect(200);
    const gi = metrics.body.modalities.find((m: { modality: string }) => m.modality === 'gi');
    expect(gi.competitions).toBeGreaterThanOrEqual(1);
    expect(gi.verified_competitions).toBeGreaterThanOrEqual(1);
    expect(gi.podiums).toBeGreaterThanOrEqual(1);
    expect(gi.matches_won).toBeGreaterThanOrEqual(2);
    expect(gi.matches_lost).toBeGreaterThanOrEqual(1);
    expect(await promotionsOf(student().identity!.id)).toBe(before);

    // The verified detail cannot change behind the entry's back, even by SQL.
    const asStudent = { accountId: student().accountId };
    await expect(
      asRuntime(asStudent, (c) =>
        c.query('DELETE FROM competition_result WHERE entry_id = $1', [body.entry_id]),
      ),
    ).rejects.toThrow(/new entry version/);
    // Teaching staff only read: they cannot write or delete it.
    await expect(
      asRuntime({ accountId: persona('demo-instructor').accountId, tenantId: TENANT_A }, (c) =>
        c.query('DELETE FROM competition_result WHERE entry_id = $1 RETURNING 1', [body.entry_id]),
      ).then((r) => r.rowCount),
    ).resolves.toBe(0);

    // Editing returns it to self-recorded until the academy verifies the new version.
    const edited = await http()
      .put(`/v1/me/journal/${body.entry_id}`)
      .set(auth('demo-student'))
      .send({
        expected_version: 1,
        modality: 'gi',
        occurred_on: today,
        competition: { ...body.competition, placement: 1, evidence_url: null },
      })
      .expect(200);
    expect(edited.body).toMatchObject({
      version: 2,
      provenance: 'self',
      competition: { placement: 1, evidence_url: null },
    });
    await http()
      .put(`/v1/me/journal/${body.entry_id}`)
      .set(auth('demo-student'))
      .send({ expected_version: 2, modality: 'gi', occurred_on: today })
      .expect(422); // the detail is required
  });

  it('rejects malformed results and keeps the detail tied to competition entries', async () => {
    const bad = async (over: Record<string, unknown>) =>
      http().post('/v1/me/journal').set(auth('demo-student')).send(result(over)).expect(422);
    await bad({ competition: undefined });
    await bad({ competition: { event_name: '' } });
    await bad({ competition: { event_name: 'X', placement: 0 } });
    await bad({ competition: { event_name: 'X', matches_won: 31 } });
    await bad({ competition: { event_name: 'X', evidence_url: 'http://example.org' } });
    await bad({ competition: { event_name: 'X', evidence_url: 'javascript:alert(1)' } });
    await bad({ competition: { event_name: 'X', extra: true } });
    await bad({ rounds: [{ minutes: 5 }] });
    await bad({ kind: 'diary', title: 'x' }); // a diary carries no competition detail
    await bad({ kind: 'sparring', rounds: [{ minutes: 5 }] });

    // A minimal result: just the event name.
    const minimal = result({ notes: undefined, competition: { event_name: 'Copa demo' } });
    const ok = await http()
      .post('/v1/me/journal')
      .set(auth('demo-student'))
      .send(minimal)
      .expect(201);
    expect(ok.body.competition).toEqual({
      event_name: 'Copa demo',
      organizer: null,
      division: null,
      placement: null,
      matches_won: 0,
      matches_lost: 0,
      evidence_url: null,
    });

    const asStudent = { accountId: student().accountId };
    const identity = student().identity!.id;
    // A competition entry without its detail does not commit.
    await expect(
      asRuntime(asStudent, async (c) => {
        await c.query(
          `INSERT INTO journal_entry (id, identity_id, kind, modality, occurred_on, created_by,
                                      updated_by)
           VALUES ($1, $2, 'competition', 'gi', current_date, $3, $3)`,
          [randomUUID(), identity, asStudent.accountId],
        );
        await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      }),
    ).rejects.toThrow(/needs its result/);
    // Nor can a detail hang from a sparring entry, or from another person's entry.
    const sparring = randomUUID();
    entries.push(sparring);
    await http()
      .post('/v1/me/journal')
      .set(auth('demo-student'))
      .send({
        entry_id: sparring,
        kind: 'sparring',
        modality: 'gi',
        occurred_on: today,
        rounds: [{ minutes: 5 }],
      })
      .expect(201);
    await expect(
      asRuntime(asStudent, (c) =>
        c.query(
          `INSERT INTO competition_result (entry_id, identity_id, event_name) VALUES ($1, $2, 'X')`,
          [sparring, identity],
        ),
      ),
    ).rejects.toThrow(/belongs to a competition entry/);
    await expect(
      asRuntime({ accountId: persona('demo-other').accountId }, (c) =>
        c.query(
          `INSERT INTO competition_result (entry_id, identity_id, event_name) VALUES ($1, $2, 'X')`,
          [minimal.entry_id, identity],
        ),
      ),
    ).rejects.toThrow(/row-level security|belongs to a competition entry/);
    // Even an extra detail row for one's own entry is refused (one per entry).
    await expect(
      asRuntime(asStudent, (c) =>
        c.query(
          `INSERT INTO competition_result (entry_id, identity_id, event_name) VALUES ($1, $2, 'X')`,
          [minimal.entry_id, identity],
        ),
      ),
    ).rejects.toThrow(/duplicate key/);
  });

  it('minors: the guardian logs the result; the academy verifies, the guardian never does', async () => {
    const body = result({ competition: { event_name: 'Festival infantil demo', placement: 3 } });
    await http()
      .post('/v1/me/journal')
      .set(auth('demo-guardian'))
      .send({ ...body, identity_id: MINOR_A })
      .expect(201);
    await http()
      .post(`/v1/me/journal/${body.entry_id}/shares`)
      .set(auth('demo-guardian'))
      .send({ affiliation_id: minorAf })
      .expect(201);
    // The guardian is not staff and cannot verify the minor's result.
    await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-guardian'))
      .send({ expected_version: 1 })
      .expect(403);
    await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(201);
    const mine = await http()
      .get('/v1/me/journal')
      .query({ identity_id: MINOR_A, kind: 'competition' })
      .set(auth('demo-guardian'))
      .expect(200);
    expect(
      mine.body.items.find((e: { entry_id: string }) => e.entry_id === body.entry_id),
    ).toMatchObject({ provenance: 'validated', competition: { placement: 3 } });
    // The minor's own student peers or other adults never see it.
    const other = await http().get('/v1/me/journal').set(auth('demo-student')).expect(200);
    expect(other.body.items.map((e: { entry_id: string }) => e.entry_id)).not.toContain(
      body.entry_id,
    );
  });
});
