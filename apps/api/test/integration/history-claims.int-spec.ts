import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import data from '../../src/demo/demo-data.json';
import {
  asOwner,
  asRuntime,
  asRuntimeWithTemporaryGrant,
  createTestApp,
  persona,
  TENANT_A,
  TENANT_B,
} from './helpers';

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

const ranksOnRecord = async () =>
  (await asOwner((c) => c.query('SELECT count(*)::int AS n FROM rank_record'))).rows[0].n as number;

/** A synthetic JPEG whose EXIF carries a fake GPS position. */
const seg = (marker: number, payload: string | Buffer) => {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'latin1') : payload;
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};
const jpeg = () =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, 'JFIF\0\x01\x01'),
    seg(0xe1, 'Exif\0\0GPSLatitude 4.6097N'),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from('certificate-pixels', 'latin1'),
    Buffer.from([0xff, 0xd9]),
  ]);
const pdf = (body = '1 0 obj << /Type /Catalog >> endobj') =>
  Buffer.from(`%PDF-1.7\n${body}\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');

describe('E01-02 prior history with trust levels (D01-07, D02-05)', () => {
  let app: INestApplication;
  const storageDir = mkdtempSync(join(tmpdir(), 'mas-history-'));
  const tokens: Record<string, string> = {};
  const claims: string[] = [];
  let studentAf: string;
  let minorAf: string;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const student = () => persona('demo-student').identity!.id;
  const files = (identityId: string) => {
    const dir = join(storageDir, 'subjects', identityId, 'history-evidence');
    return existsSync(dir) ? readdirSync(dir) : [];
  };

  const rankClaim = (over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    claims.push(id);
    return {
      claim_id: id,
      kind: 'rank',
      rank: { scheme_code: 'bjj_adult', level_code: 'blue', stripes: 2 },
      awarded_on: '2019-06-15',
      academy_label: 'Academia ficticia del pasado',
      master_label: 'Maestro ficticio',
      country_code: 'CO',
      notes: 'Graduación antes de llegar a la plataforma',
      ...over,
    };
  };
  const trainingClaim = (over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    claims.push(id);
    return {
      claim_id: id,
      kind: 'training',
      started_on: '2016-01-10',
      ended_on: '2019-12-20',
      academy_label: 'Club ficticio de lucha',
      ...over,
    };
  };
  const attest = (p: string, id: string, kind: string, version = 1, tenant = TENANT_A) =>
    http()
      .post(`/v1/history-claims/${id}/attestations`)
      .set(staff(p, tenant))
      .send({ kind, expected_version: version });
  const link = (p: string, id: string) =>
    http().post(`/v1/me/history-claims/${id}/evidence`).set(auth(p)).send({
      evidence_id: randomUUID(),
      url: 'https://example.org/federation/listing',
      label: 'Listado',
    });
  const upload = (p: string, id: string, type: string, body: Buffer, evidenceId = randomUUID()) =>
    http()
      .put(`/v1/me/history-claims/${id}/evidence/${evidenceId}?label=Certificado`)
      .set({ ...auth(p), 'Content-Type': type })
      .send(body);
  const binary = (r: request.Test) =>
    r.buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  /** Ids of this suite's claims that a staff member sees for a student (demo claims ignored). */
  const sharedWith = async (p: string, af: string, tenant = TENANT_A) => {
    const r = await http().get(`/v1/students/${af}/history-claims`).set(staff(p, tenant));
    return (r.body.items as { claim_id: string }[])
      .map((c) => c.claim_id)
      .filter((id) => claims.includes(id));
  };

  beforeAll(async () => {
    app = await createTestApp(undefined, { STORAGE_DIR: storageDir });
    for (const p of [
      'demo-student',
      'demo-instructor',
      'demo-master',
      'demo-owner',
      'demo-guardian',
      'demo-other',
      'demo-student-b',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    studentAf = await affiliationOf(student());
    minorAf = await affiliationOf(MINOR_A);
  });

  afterAll(async () => {
    await asOwner((c) => c.query('DELETE FROM history_claim WHERE id = ANY($1)', [claims]));
    await app?.close();
  });

  it('self-declared, private by default, and climbs only with evidence and attestations', async () => {
    const ranks = await ranksOnRecord();
    const body = rankClaim();
    const created = await http()
      .post('/v1/me/history-claims')
      .set(auth('demo-student'))
      .send(body)
      .expect(201);
    expect(created.body).toMatchObject({
      claim_id: body.claim_id,
      identity_id: student(),
      kind: 'rank',
      rank: body.rank,
      awarded_on: '2019-06-15',
      trust_level: 'self_declared',
      evidence: [],
      attestations: [],
      shares: [],
      version: 1,
    });
    expect(Object.keys(created.body).sort()).toEqual(keysOf('HistoryClaim'));
    // Retry with the same id answers with what is stored.
    await http().post('/v1/me/history-claims').set(auth('demo-student')).send(body).expect(200);

    // Private: the academy, other people and other tenants see nothing.
    expect(await sharedWith('demo-instructor', studentAf)).toEqual([]);
    const others = await http().get('/v1/me/history-claims').set(auth('demo-other')).expect(200);
    expect(others.body.items.map((c: { claim_id: string }) => c.claim_id)).not.toContain(
      body.claim_id,
    );
    await attest('demo-instructor', body.claim_id, 'testimony').expect(404);

    // Shared with academy A: its teaching staff see it; academy B does not.
    const shared = await http()
      .post(`/v1/me/history-claims/${body.claim_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    expect(shared.body.shares).toHaveLength(1);
    expect(await sharedWith('demo-instructor', studentAf)).toEqual([body.claim_id]);
    await http()
      .get(`/v1/students/${studentAf}/history-claims`)
      .set(staff('demo-other', TENANT_B))
      .expect(404);
    await attest('demo-other', body.claim_id, 'testimony', 1, TENANT_B).expect(404);

    // A testimony corroborates; verification needs evidence first.
    const t = await attest('demo-owner', body.claim_id, 'testimony').expect(201);
    expect(t.body.trust_level).toBe('corroborated');
    await attest('demo-owner', body.claim_id, 'testimony').expect(200);
    await attest('demo-owner', body.claim_id, 'verification').expect(403);
    await attest('demo-instructor', body.claim_id, 'verification').expect(422);
    // Any number of testimonies stays corroborated: no promotion by votes.
    const t2 = await attest('demo-instructor', body.claim_id, 'testimony').expect(201);
    const t3 = await attest('demo-master', body.claim_id, 'testimony').expect(201);
    expect([t2.body.trust_level, t3.body.trust_level]).toEqual(['corroborated', 'corroborated']);

    await link('demo-student', body.claim_id).expect(201);
    // Certification only after this academy verified, and only by a master issuer.
    await attest('demo-master', body.claim_id, 'certification').expect(422);
    const v = await attest('demo-instructor', body.claim_id, 'verification').expect(201);
    expect(v.body.trust_level).toBe('verified');
    await attest('demo-instructor', body.claim_id, 'certification').expect(403);
    await attest('demo-owner', body.claim_id, 'certification').expect(403);
    const cert = await attest('demo-master', body.claim_id, 'certification').expect(201);
    expect(cert.body.trust_level).toBe('certified');
    expect(cert.body.attestations).toHaveLength(5);
    expect(Object.keys(cert.body.attestations[0]).sort()).toEqual(keysOf('HistoryAttestation'));
    expect(Object.keys(cert.body.evidence[0]).sort()).toEqual(keysOf('HistoryEvidence'));

    // The subject sees the same level; certifying a prior rank grants no rank on the platform.
    const mine = await http().get('/v1/me/history-claims').set(auth('demo-student')).expect(200);
    const claim = mine.body.items.find((c: { claim_id: string }) => c.claim_id === body.claim_id);
    expect(claim.trust_level).toBe('certified');
    expect(claim.attestations[0].academy_name).toBeTruthy();
    expect(await ranksOnRecord()).toBe(ranks);

    // Editing the claim makes every attestation stale; the evidence keeps it corroborated.
    await attest('demo-instructor', body.claim_id, 'testimony', 2).expect(409);
    const edited = await http()
      .put(`/v1/me/history-claims/${body.claim_id}`)
      .set(auth('demo-student'))
      .send({
        expected_version: 1,
        rank: { scheme_code: 'bjj_adult', level_code: 'blue', stripes: 3 },
        awarded_on: '2019-06-15',
        academy_label: 'Academia ficticia del pasado',
      })
      .expect(200);
    expect(edited.body).toMatchObject({ version: 2, trust_level: 'corroborated' });
    expect(edited.body.attestations.every((a: { current: boolean }) => !a.current)).toBe(true);
    await http()
      .put(`/v1/me/history-claims/${body.claim_id}`)
      .set(auth('demo-student'))
      .send({ expected_version: 1, rank: body.rank, awarded_on: '2019-06-15' })
      .expect(409);

    // Removing attested evidence moves the version on too.
    const v2 = await attest('demo-instructor', body.claim_id, 'verification', 2).expect(201);
    expect(v2.body.trust_level).toBe('verified');
    const evidenceId = v2.body.evidence[0].evidence_id;
    await asRuntime({ accountId: persona('demo-student').accountId }, async (c) => {
      await expect(
        c.query('DELETE FROM history_evidence WHERE id = $1', [evidenceId]),
      ).rejects.toThrow(/new claim version/);
    });
    await http()
      .delete(`/v1/me/history-claims/${body.claim_id}/evidence/${evidenceId}`)
      .set(auth('demo-student'))
      .expect(204);
    const after = await http().get('/v1/me/history-claims').set(auth('demo-student'));
    const now = after.body.items.find((c: { claim_id: string }) => c.claim_id === body.claim_id);
    expect(now).toMatchObject({ version: 3, trust_level: 'self_declared', evidence: [] });

    // Revoking the share cuts the academy off at once.
    await http()
      .delete(`/v1/me/history-claims/${body.claim_id}/shares/${studentAf}`)
      .set(auth('demo-student'))
      .expect(204);
    expect(await sharedWith('demo-instructor', studentAf)).toEqual([]);
    await attest('demo-instructor', body.claim_id, 'testimony', 3).expect(404);
  });

  it('nobody attests their own history, and training periods are verified but never certified', async () => {
    const own = rankClaim();
    await http().post('/v1/me/history-claims').set(auth('demo-instructor')).send(own).expect(201);
    const instructorAf = await affiliationOf(persona('demo-instructor').identity!.id);
    await http()
      .post(`/v1/me/history-claims/${own.claim_id}/shares`)
      .set(auth('demo-instructor'))
      .send({ affiliation_id: instructorAf })
      .expect(201);
    await attest('demo-instructor', own.claim_id, 'testimony').expect(422);
    await attest('demo-master', own.claim_id, 'testimony').expect(201);

    const training = trainingClaim();
    const created = await http()
      .post('/v1/me/history-claims')
      .set(auth('demo-student'))
      .send(training)
      .expect(201);
    expect(created.body).toMatchObject({ kind: 'training', rank: null, ended_on: '2019-12-20' });
    await http()
      .post(`/v1/me/history-claims/${training.claim_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    await link('demo-student', training.claim_id).expect(201);
    await attest('demo-master', training.claim_id, 'verification').expect(201);
    await attest('demo-master', training.claim_id, 'certification').expect(422);

    // Only the subject's own approved affiliations; a share with tenant B's student fails.
    await http()
      .post(`/v1/me/history-claims/${training.claim_id}/shares`)
      .set(auth('demo-student'))
      .send({
        affiliation_id: await affiliationOf(persona('demo-student-b').identity!.id, TENANT_B),
      })
      .expect(404);
  });

  it('rejects claims that do not fit the rank catalog or the calendar', async () => {
    const post = (b: Record<string, unknown>) =>
      http().post('/v1/me/history-claims').set(auth('demo-student')).send(b);
    const future = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    await post(
      rankClaim({ rank: { scheme_code: 'bjj_adult', level_code: 'red', stripes: 0 } }),
    ).expect(422);
    await post(
      rankClaim({ rank: { scheme_code: 'bjj_adult', level_code: 'blue', stripes: 7 } }),
    ).expect(422);
    await post(rankClaim({ awarded_on: future })).expect(422);
    await post(rankClaim({ awarded_on: undefined })).expect(422);
    await post(rankClaim({ started_on: '2010-01-01' })).expect(422);
    await post(rankClaim({ country_code: 'col' })).expect(422);
    await post(rankClaim({ extra: true })).expect(422);
    await post(trainingClaim({ academy_label: undefined })).expect(422);
    await post(trainingClaim({ ended_on: '2015-01-01' })).expect(422);
    await post(trainingClaim({ rank: { scheme_code: 'bjj_adult', level_code: 'blue' } })).expect(
      422,
    );
    const ok = rankClaim();
    await post(ok).expect(201);
    for (const url of ['http://example.org/x', 'javascript:alert(1)', 'https://'])
      await http()
        .post(`/v1/me/history-claims/${ok.claim_id}/evidence`)
        .set(auth('demo-student'))
        .send({ evidence_id: randomUUID(), url })
        .expect(422);
    // Someone else's claim id is a conflict, not a takeover.
    await http()
      .post('/v1/me/history-claims')
      .set(auth('demo-other'))
      .send({ ...rankClaim(), claim_id: ok.claim_id })
      .expect((r) => expect([403, 409]).toContain(r.status));
  });

  it('documents: real type, no metadata, no active PDF content, private until shared', async () => {
    const body = rankClaim();
    await http().post('/v1/me/history-claims').set(auth('demo-student')).send(body).expect(201);
    const photoId = randomUUID();
    const added = await upload('demo-student', body.claim_id, 'image/jpeg', jpeg(), photoId).expect(
      201,
    );
    expect(added.body.trust_level).toBe('corroborated');
    expect(added.body.evidence[0]).toMatchObject({
      evidence_id: photoId,
      kind: 'document',
      label: 'Certificado',
      content_type: 'image/jpeg',
      url: null,
    });
    await upload('demo-student', body.claim_id, 'image/jpeg', jpeg(), photoId).expect(200);
    await upload('demo-student', body.claim_id, 'application/pdf', pdf()).expect(201);
    expect(files(student())).toHaveLength(2);

    await upload('demo-student', body.claim_id, 'application/pdf', Buffer.from('<html>')).expect(
      422,
    );
    await upload(
      'demo-student',
      body.claim_id,
      'application/pdf',
      pdf('<< /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>'),
    ).expect(422);
    await upload(
      'demo-student',
      body.claim_id,
      'application/pdf',
      pdf('<< /S /J#61vaScript >>'),
    ).expect(422);
    await upload('demo-student', body.claim_id, 'image/svg+xml', Buffer.from('<svg/>')).expect(415);
    await upload('demo-student', body.claim_id, 'image/png', jpeg()).expect(422);
    await upload(
      'demo-student',
      body.claim_id,
      'application/pdf',
      Buffer.concat([pdf(), Buffer.alloc(5 * 1048576)]),
    ).expect(413);

    const got = await binary(
      http()
        .get(`/v1/me/history-claims/${body.claim_id}/evidence/${photoId}`)
        .set(auth('demo-student')),
    ).expect(200);
    expect(got.headers['content-security-policy']).toContain('sandbox');
    expect((got.body as Buffer).toString('latin1')).not.toMatch(/Exif|GPS/);

    // Staff only after sharing, and only while shared.
    const staffGet = () =>
      http()
        .get(`/v1/history-claims/${body.claim_id}/evidence/${photoId}`)
        .set(staff('demo-instructor'));
    await staffGet().expect(404);
    await http()
      .post(`/v1/me/history-claims/${body.claim_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    await binary(staffGet()).expect(200);
    await http()
      .get(`/v1/history-claims/${body.claim_id}/evidence/${photoId}`)
      .set(staff('demo-other', TENANT_B))
      .expect(404);
    await http()
      .get(`/v1/me/history-claims/${body.claim_id}/evidence/${photoId}`)
      .set(auth('demo-other'))
      .expect(404);

    // Deleting the claim deletes the files.
    await http()
      .delete(`/v1/me/history-claims/${body.claim_id}`)
      .set(auth('demo-student'))
      .expect(204);
    expect(files(student())).toHaveLength(0);
    await staffGet().expect(404);
  });

  it('with the flag off, documents are off and links still work', async () => {
    const off = await createTestApp(undefined, { HISTORY_EVIDENCE: 'off' });
    try {
      const body = rankClaim();
      await request(off.getHttpServer())
        .post('/v1/me/history-claims')
        .set(auth('demo-student'))
        .send(body)
        .expect(201);
      await request(off.getHttpServer())
        .put(`/v1/me/history-claims/${body.claim_id}/evidence/${randomUUID()}`)
        .set({ ...auth('demo-student'), 'Content-Type': 'application/pdf' })
        .send(pdf())
        .expect(404);
      await request(off.getHttpServer())
        .post(`/v1/me/history-claims/${body.claim_id}/evidence`)
        .set(auth('demo-student'))
        .send({ evidence_id: randomUUID(), url: 'https://example.org/a' })
        .expect(201);
    } finally {
      await off.close();
    }
  });

  it('a minor: the guardian records and shares, the academy verifies, nobody else sees it', async () => {
    const body = { ...rankClaim(), identity_id: MINOR_A };
    body.rank = { scheme_code: 'bjj_youth', level_code: 'grey_white', stripes: 1 };
    await http().post('/v1/me/history-claims').set(auth('demo-guardian')).send(body).expect(201);
    await http()
      .post('/v1/me/history-claims')
      .set(auth('demo-other'))
      .send({ ...rankClaim(), identity_id: MINOR_A })
      .expect(403);
    await link('demo-guardian', body.claim_id).expect(201);
    await http()
      .post(`/v1/me/history-claims/${body.claim_id}/shares`)
      .set(auth('demo-guardian'))
      .send({ affiliation_id: minorAf })
      .expect(201);
    const v = await attest('demo-instructor', body.claim_id, 'verification').expect(201);
    expect(v.body.trust_level).toBe('verified');
    // The guardian has no teaching role, and could not attest the minor's history anyway.
    await attest('demo-guardian', body.claim_id, 'testimony').expect(403);
    const guardianView = await http()
      .get(`/v1/me/history-claims?identity_id=${MINOR_A}`)
      .set(auth('demo-guardian'))
      .expect(200);
    expect(guardianView.body.items.map((c: { claim_id: string }) => c.claim_id)).toContain(
      body.claim_id,
    );
    const otherView = await http()
      .get(`/v1/me/history-claims?identity_id=${MINOR_A}`)
      .set(auth('demo-other'))
      .expect(200);
    expect(otherView.body.items).toEqual([]);
  });

  it('RLS holds without the API', async () => {
    const body = rankClaim();
    await http().post('/v1/me/history-claims').set(auth('demo-student')).send(body).expect(201);
    const instructor = persona('demo-instructor').accountId;
    // Staff do not see or write claims that were not shared with them.
    await asRuntime({ accountId: instructor, tenantId: TENANT_A }, async (c) => {
      expect(
        (await c.query('SELECT 1 FROM history_claim WHERE id = $1', [body.claim_id])).rowCount,
      ).toBe(0);
      await expect(
        c.query(
          `INSERT INTO history_claim (id, identity_id, kind, discipline_code, scheme_code, level_code,
                                      stripes, awarded_on, created_by, updated_by)
           VALUES ($1, $2, 'rank', 'bjj', 'bjj_adult', 'black', 0, '2020-01-01', $3, $3)`,
          [randomUUID(), student(), instructor],
        ),
      ).rejects.toThrow(/row-level security/);
    });
    await http()
      .post(`/v1/me/history-claims/${body.claim_id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    // The subject cannot attest their own claim, from either side, nor rewrite attestations.
    await asRuntime({ accountId: persona('demo-student').accountId }, async (c) => {
      await expect(
        c.query(
          `INSERT INTO history_attestation (claim_id, tenant_id, claim_version, kind, identity_id,
                                            attested_by)
           VALUES ($1, $2, 1, 'certification', $3, $4)`,
          [body.claim_id, TENANT_A, student(), persona('demo-student').accountId],
        ),
      ).rejects.toThrow(/own history/);
    });
    await asRuntime(
      { accountId: persona('demo-student').accountId, tenantId: TENANT_A },
      async (c) => {
        await expect(
          c.query(
            `INSERT INTO history_attestation (claim_id, tenant_id, claim_version, kind,
                                              identity_id, attested_by)
             VALUES ($1, $2, 1, 'testimony', $3, $4)`,
            [body.claim_id, TENANT_A, student(), persona('demo-student').accountId],
          ),
        ).rejects.toThrow(/row-level security|own history|not found/);
      },
    );
    // A student role cannot attest someone else's claim either (RLS, role per kind).
    await asRuntime(
      { accountId: persona('demo-alumni').accountId, tenantId: TENANT_A },
      async (c) => {
        await expect(
          c.query(
            `INSERT INTO history_attestation (claim_id, tenant_id, claim_version, kind, identity_id,
                                            attested_by)
           VALUES ($1, $2, 1, 'testimony', $3, $4)`,
            [body.claim_id, TENANT_A, student(), persona('demo-alumni').accountId],
          ),
        ).rejects.toThrow(/row-level security|not shared|not found/);
      },
    );
    await asRuntimeWithTemporaryGrant(
      'GRANT UPDATE ON history_attestation',
      { accountId: persona('demo-master').accountId, tenantId: TENANT_A },
      async (c) => {
        await expect(
          c.query(`UPDATE history_attestation SET kind = 'certification'`),
        ).rejects.toThrow();
      },
    );
  });
});
