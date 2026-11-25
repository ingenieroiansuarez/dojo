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
const SCOPE = 'minor_tenant_participation';

const affiliationOf = async (identityId: string, tenant = TENANT_A) =>
  (
    await asOwner((c) =>
      c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
        tenant,
        identityId,
      ]),
    )
  ).rows[0].id as string;

describe('E02-03 training diary and sparring', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const entries: string[] = [];
  let studentAf: string;
  let minorAf: string;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const today = new Date().toISOString().slice(0, 10);

  const sparring = (over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    entries.push(id);
    return {
      entry_id: id,
      kind: 'sparring',
      modality: 'nogi',
      occurred_on: today,
      notes: 'Rondas técnicas',
      tags: ['Guardia', 'guardia', 'competencia'],
      rounds: [
        {
          minutes: 5,
          partner_label: 'Compañero azul',
          result: 'submitted_partner',
          positions: ['pos-closed-guard', 'pos-mount'],
        },
        { minutes: 6, result: 'flow' },
      ],
      ...over,
    };
  };

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of [
      'demo-student',
      'demo-instructor',
      'demo-alumni',
      'demo-guardian',
      'demo-other',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    studentAf = await affiliationOf(persona('demo-student').identity!.id);
    minorAf = await affiliationOf(MINOR_A);
  });

  afterAll(async () => {
    await asOwner((c) => c.query('DELETE FROM journal_entry WHERE id = ANY($1)', [entries]));
    await app?.close();
  });

  it('entries are private by default; sharing is per academy and revocable', async () => {
    const body = sparring();
    const created = await http()
      .post('/v1/me/journal')
      .set(auth('demo-student'))
      .send(body)
      .expect(201);
    expect(Object.keys(created.body).sort()).toEqual(keysOf('JournalEntry'));
    expect(created.body).toMatchObject({
      kind: 'sparring',
      modality: 'nogi',
      source: 'self',
      provenance: 'self',
      tags: ['guardia', 'competencia'],
      shares: [],
      version: 1,
    });
    expect(created.body.rounds).toHaveLength(2);
    expect(created.body.rounds[0]).toMatchObject({ round_no: 1, result: 'submitted_partner' });
    // Retrying the same id returns the same entry.
    await http().post('/v1/me/journal').set(auth('demo-student')).send(body).expect(200);
    await http()
      .post('/v1/me/journal')
      .set(auth('demo-student'))
      .send({ ...body, kind: 'diary', rounds: [] })
      .expect(409);

    const diaryId = randomUUID();
    entries.push(diaryId);
    await http()
      .post('/v1/me/journal')
      .set(auth('demo-student'))
      .send({ entry_id: diaryId, kind: 'diary', modality: 'gi', occurred_on: today })
      .expect(422); // a diary entry needs a title or notes
    await http()
      .post('/v1/me/journal')
      .set(auth('demo-student'))
      .send({
        entry_id: diaryId,
        kind: 'diary',
        modality: 'gi',
        occurred_on: today,
        title: 'Clase de pases',
        technique_refs: ['T001'],
      })
      .expect(201);
    // Bad shapes never reach the database.
    for (const bad of [
      { rounds: [] },
      { rounds: [{ minutes: 0 }] },
      { rounds: [{ minutes: 5, positions: ['closed guard'] }] },
      { rounds: [{ minutes: 5, result: 'won' }] },
      { modality: 'mma' },
      { occurred_on: '2999-01-01' },
    ])
      await http().post('/v1/me/journal').set(auth('demo-student')).send(sparring(bad)).expect(422);

    // Not shared: the academy sees nothing, through the API or SQL.
    await http()
      .get(`/v1/students/${studentAf}/journal`)
      .set(staff('demo-instructor'))
      .expect(200)
      .expect(({ body: b }) =>
        expect(b.items.filter((e: { entry_id: string }) => entries.includes(e.entry_id))).toEqual(
          [],
        ),
      );
    const asInstructor = { accountId: persona('demo-instructor').accountId, tenantId: TENANT_A };
    const visible = () =>
      asRuntime(asInstructor, async (c) => ({
        // Only this spec's entries: the demo seed shares one of its own.
        entries: (
          await c.query('SELECT id FROM journal_entry WHERE id = ANY($1)', [entries])
        ).rows.map((r) => r.id),
      }));
    expect((await visible()).entries).not.toContain(body.entry_id);

    // Only to one's own approved affiliation.
    const otherAf = await affiliationOf(persona('demo-instructor').identity!.id);
    await http()
      .post(`/v1/me/journal/${body.entry_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: otherAf })
      .expect(404); // not even visible to the student
    await http()
      .post(`/v1/me/journal/${body.entry_id}/shares`)
      .set(auth('demo-instructor'))
      .send({ affiliation_id: studentAf })
      .expect(404); // someone else's entry
    const shared = await http()
      .post(`/v1/me/journal/${body.entry_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    expect(shared.body.shares).toEqual([
      expect.objectContaining({ affiliation_id: studentAf, academy_name: expect.any(String) }),
    ]);
    await http()
      .post(`/v1/me/journal/${body.entry_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(200);

    // Teaching staff of that academy see the shared entry, and only that one.
    const seen = await http()
      .get(`/v1/students/${studentAf}/journal`)
      .set(staff('demo-instructor'))
      .expect(200);
    const mineShared = seen.body.items.filter((e: { entry_id: string }) =>
      entries.includes(e.entry_id),
    );
    expect(mineShared.map((e: { entry_id: string }) => e.entry_id)).toEqual([body.entry_id]);
    expect(mineShared[0].rounds).toHaveLength(2);
    expect((await visible()).entries).toEqual([body.entry_id]);
    await http().get(`/v1/students/${studentAf}/journal`).set(staff('demo-alumni')).expect(403);
    // Another tenant sees nothing, even by SQL.
    const asB = { accountId: persona('demo-other').accountId, tenantId: TENANT_B };
    const inB = await asRuntime(asB, async (c) => ({
      e: (await c.query('SELECT id FROM journal_entry')).rowCount,
      r: (await c.query('SELECT entry_id FROM sparring_round')).rowCount,
      s: (await c.query('SELECT id FROM journal_share')).rowCount,
    }));
    expect(inB).toEqual({ e: 0, r: 0, s: 0 });
    // Staff cannot write or share entries, even by SQL.
    await expect(
      asRuntime(asInstructor, (c) =>
        c.query(
          `UPDATE journal_entry SET notes = 'x', updated_by = $2, version = version + 1
                  WHERE id = $1`,
          [body.entry_id, asInstructor.accountId],
        ),
      ).then((r) => r.rowCount),
    ).resolves.toBe(0);
    await expect(
      asRuntime(asInstructor, (c) =>
        c.query(
          `INSERT INTO journal_share (entry_id, identity_id, tenant_id, affiliation_id, shared_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            diaryId,
            persona('demo-student').identity!.id,
            TENANT_A,
            studentAf,
            asInstructor.accountId,
          ],
        ),
      ),
    ).rejects.toThrow(/row-level security|journal entry not found/);

    // Revocation is immediate; a share row can only be revoked, never edited or deleted.
    await http()
      .delete(`/v1/me/journal/${body.entry_id}/shares/${studentAf}`)
      .set(auth('demo-student'))
      .expect(204);
    await http()
      .delete(`/v1/me/journal/${body.entry_id}/shares/${studentAf}`)
      .set(auth('demo-student'))
      .expect(404);
    expect((await visible()).entries).toEqual([]);
    const asStudent = { accountId: persona('demo-student').accountId };
    await expect(
      asRuntime(asStudent, (c) =>
        c.query(
          'UPDATE journal_share SET revoked_at = NULL, revoked_by = NULL WHERE entry_id = $1',
          [body.entry_id],
        ),
      ),
    ).rejects.toThrow(/can only be revoked|violates check constraint/);
    await expect(
      asRuntime(asStudent, (c) =>
        c.query('DELETE FROM journal_share WHERE entry_id = $1', [body.entry_id]),
      ),
    ).rejects.toThrow(/permission denied/);

    // The subject's own audit trail names entries but never their notes.
    const audit = await asOwner((c) =>
      c.query(
        `SELECT action, details FROM audit_log WHERE details->>'entry_id' = $1 ORDER BY occurred_at`,
        [body.entry_id],
      ),
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'journal.created',
      'journal.shared',
      'journal.share_revoked',
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain('Rondas técnicas');
  });

  it('validation: shared sparring only, never one’s own, and editing returns it to self', async () => {
    const body = sparring();
    await http().post('/v1/me/journal').set(auth('demo-student')).send(body).expect(201);
    await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(404); // not shared yet
    await http()
      .post(`/v1/me/journal/${body.entry_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 2 })
      .expect(409);
    const ok = await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(201);
    expect(ok.body).toMatchObject({ provenance: 'validated', validated_by: [expect.any(String)] });
    // Another academy cannot see or validate it.
    await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-other', TENANT_B))
      .send({ expected_version: 1 })
      .expect(404);
    await http()
      .post(`/v1/journal/${body.entry_id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(200);
    const mine = await http().get('/v1/me/journal').set(auth('demo-student')).expect(200);
    expect(
      mine.body.items.find((e: { entry_id: string }) => e.entry_id === body.entry_id),
    ).toMatchObject({ provenance: 'validated' });

    // Rounds of a validated version cannot be changed behind the entry's back, even by SQL.
    const asStudent = { accountId: persona('demo-student').accountId };
    await expect(
      asRuntime(asStudent, (c) =>
        c.query('DELETE FROM sparring_round WHERE entry_id = $1', [body.entry_id]),
      ),
    ).rejects.toThrow(/new entry version/);
    await expect(
      asRuntime(asStudent, (c) =>
        c.query(
          `INSERT INTO sparring_round (entry_id, identity_id, round_no, minutes, result)
           VALUES ($1, $2, 9, 5, 'submitted_partner')`,
          [body.entry_id, persona('demo-student').identity!.id],
        ),
      ),
    ).rejects.toThrow(/new entry version/);
    // Editing makes it self-recorded again until the academy validates the new version.
    const edited = await http()
      .put(`/v1/me/journal/${body.entry_id}`)
      .set(auth('demo-student'))
      .send({
        expected_version: 1,
        modality: 'gi',
        occurred_on: today,
        rounds: [{ minutes: 5, result: 'was_submitted' }],
      })
      .expect(200);
    expect(edited.body).toMatchObject({ version: 2, provenance: 'self', modality: 'gi' });
    expect(edited.body.rounds).toEqual([expect.objectContaining({ round_no: 1, minutes: 5 })]);
    await http()
      .put(`/v1/me/journal/${body.entry_id}`)
      .set(auth('demo-student'))
      .send({ expected_version: 1, modality: 'gi', occurred_on: today, rounds: [{ minutes: 5 }] })
      .expect(409);

    // A diary entry is not validated, and validations cannot be forged or edited by SQL.
    const diaryId = randomUUID();
    entries.push(diaryId);
    await http()
      .post('/v1/me/journal')
      .set(auth('demo-student'))
      .send({ entry_id: diaryId, kind: 'diary', modality: 'gi', occurred_on: today, notes: 'x' })
      .expect(201);
    await http()
      .post(`/v1/me/journal/${diaryId}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    await http()
      .post(`/v1/journal/${diaryId}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(422);
    await expect(
      asRuntime({ accountId: persona('demo-student').accountId }, (c) =>
        c.query(
          `INSERT INTO journal_validation (entry_id, tenant_id, entry_version, identity_id, validated_by)
           VALUES ($1, $2, 2, $3, $4)`,
          [
            body.entry_id,
            TENANT_A,
            persona('demo-student').identity!.id,
            persona('demo-student').accountId,
          ],
        ),
      ),
    ).rejects.toThrow(/row-level security|nobody validates their own/);
    await expect(
      asRuntime({ accountId: persona('demo-instructor').accountId, tenantId: TENANT_A }, (c) =>
        c.query('UPDATE journal_validation SET entry_version = 2 WHERE entry_id = $1', [
          body.entry_id,
        ]),
      ),
    ).rejects.toThrow(/permission denied|append-only|not allowed/);

    // Deleting the entry takes rounds, shares and validations with it.
    await http().delete(`/v1/me/journal/${body.entry_id}`).set(auth('demo-instructor')).expect(404);
    await http().delete(`/v1/me/journal/${body.entry_id}`).set(auth('demo-student')).expect(204);
    const left = await asOwner(async (c) => ({
      r: (await c.query('SELECT 1 FROM sparring_round WHERE entry_id = $1', [body.entry_id]))
        .rowCount,
      s: (await c.query('SELECT 1 FROM journal_share WHERE entry_id = $1', [body.entry_id]))
        .rowCount,
      v: (await c.query('SELECT 1 FROM journal_validation WHERE entry_id = $1', [body.entry_id]))
        .rowCount,
    }));
    expect(left).toEqual({ r: 0, s: 0, v: 0 });
  });

  it('minors: the guardian keeps the journal; sharing needs live consent', async () => {
    const body = sparring({ identity_id: MINOR_A, modality: 'gi' });
    await http().post('/v1/me/journal').set(auth('demo-student')).send(body).expect(403);
    await http().post('/v1/me/journal').set(auth('demo-guardian')).send(body).expect(201);
    await http()
      .post(`/v1/me/journal/${body.entry_id}/shares`)
      .set(auth('demo-guardian'))
      .send({ affiliation_id: minorAf })
      .expect(201);
    await http()
      .get(`/v1/students/${minorAf}/journal`)
      .set(staff('demo-instructor'))
      .expect(200)
      .expect(({ body: b }) => expect(b.items).toHaveLength(1));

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
      // Without consent the academy no longer sees the shared entry, and nothing new is shared.
      const items = await asRuntime(
        { accountId: persona('demo-instructor').accountId, tenantId: TENANT_A },
        (c) => c.query('SELECT id FROM journal_entry WHERE id = $1', [body.entry_id]),
      );
      expect(items.rowCount).toBe(0);
      const second = sparring({ identity_id: MINOR_A });
      await http().post('/v1/me/journal').set(auth('demo-guardian')).send(second).expect(201);
      await http()
        .post(`/v1/me/journal/${second.entry_id}/shares`)
        .set(auth('demo-guardian'))
        .send({ affiliation_id: minorAf })
        .expect(422);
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
    // The guardian is not the academy: they never validate the minor's sparring, even as staff of
    // another academy, where the guardian link (issued by A) is not visible through RLS.
    const inB = await asRuntime(
      { accountId: persona('demo-guardian').accountId, tenantId: TENANT_B },
      async (c) => ({
        rls: (await c.query('SELECT app.may_act_for($1) AS v', [MINOR_A])).rows[0].v,
        anywhere: (await c.query('SELECT app.acts_for_anywhere($1) AS v', [MINOR_A])).rows[0].v,
        tenant: (await c.query('SELECT app.current_tenant() AS v')).rows[0].v,
      }),
    );
    expect(inB).toEqual({ rls: false, anywhere: true, tenant: TENANT_B });
    const listed = await http()
      .get('/v1/me/journal')
      .query({ identity_id: MINOR_A })
      .set(auth('demo-guardian'))
      .expect(200);
    expect(listed.body.items.length).toBeGreaterThanOrEqual(2);
    expect(listed.body.items.every((e: { identity_id: string }) => e.identity_id === MINOR_A)).toBe(
      true,
    );
  });
});
