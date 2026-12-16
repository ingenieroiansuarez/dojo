import { INestApplication } from '@nestjs/common';
import { verifyCredential, type IssuerKey } from '@mas/vc';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import data from '../../src/demo/demo-data.json';
import { asOwner, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const keysOf = (name: string) => Object.keys(openapi.components.schemas[name].properties).sort();

const RUBRIC_A = `${TENANT_A.slice(0, 2)}${data.rubric.idSuffix}`;
const MINOR_A = data.managedIdentities[0]!.id;
const STUDENT = persona('demo-student').identity!.id;

const affiliationOf = async (identityId: string, tenant = TENANT_A) =>
  (
    await asOwner((c) =>
      c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
        tenant,
        identityId,
      ]),
    )
  ).rows[0].id as string;

type Q = (sql: string, params?: unknown[]) => Promise<unknown>;
/**
 * Runs each attempt as the owner in its own savepoint of one transaction that is always rolled
 * back, so failed statements do not poison the next one and nothing is left behind.
 */
const inRolledBackTx = (
  fn: (attempt: (steps: (q: Q) => Promise<unknown>) => Promise<unknown>) => Promise<void>,
) =>
  asOwner(async (c) => {
    await c.query('BEGIN');
    let n = 0;
    const q: Q = (sql, params) => c.query(sql, params);
    try {
      await fn(async (steps) => {
        const sp = `s${++n}`;
        await c.query(`SAVEPOINT ${sp}`);
        try {
          return await steps(q);
        } finally {
          await c.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        }
      });
    } finally {
      await c.query('ROLLBACK');
    }
  });

describe('E01-03 verifiable credentials (D08-07, D08-08, D02-14)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const evaluations: string[] = [];
  const promotions: string[] = [];
  let seq = 0;
  let seededPromotion: string;
  let criteria: string[];
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const key = () => `cred-test-${Date.now()}-${++seq}`;
  const issue = (id: string, p = 'demo-master', tenant = TENANT_A) =>
    http().post(`/v1/promotions/${id}/credential`).set(staff(p, tenant));
  const publishedKeys = async () =>
    (await http().get('/v1/credential-issuer/keys').expect(200)).body.keys as IssuerKey[];

  beforeAll(async () => {
    if (!process.env.ISSUER_SIGNING_KEY)
      throw new Error('ISSUER_SIGNING_KEY is required (see .env.example) and must be seeded');
    app = await createTestApp(undefined, { ISSUER_SIGNING_KEY: process.env.ISSUER_SIGNING_KEY });
    for (const p of [
      'demo-student',
      'demo-instructor',
      'demo-master',
      'demo-guardian',
      'demo-other',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    seededPromotion = (
      await asOwner((c) =>
        c.query(
          `SELECT id FROM promotion WHERE identity_id = $1 AND status = 'approved'
            ORDER BY decided_at LIMIT 1`,
          [STUDENT],
        ),
      )
    ).rows[0].id;
    criteria = (
      await http().get(`/v1/rubrics/${RUBRIC_A}`).set(staff('demo-instructor')).expect(200)
    ).body.criteria.map((c: { criterion_id: string }) => c.criterion_id);
  });

  afterAll(async () => {
    await asOwner(async (c) => {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.demo_reset', 'on', true)");
      await c.query(
        `DELETE FROM credential_anchor WHERE credential_id IN
           (SELECT id FROM credential WHERE promotion_id = ANY($1))`,
        [[...promotions, seededPromotion]],
      );
      await c.query('DELETE FROM credential WHERE promotion_id = ANY($1)', [
        [...promotions, seededPromotion],
      ]);
      await c.query('DELETE FROM rank_record WHERE promotion_id = ANY($1)', [promotions]);
      await c.query('DELETE FROM promotion WHERE id = ANY($1)', [promotions]);
      await c.query('DELETE FROM evaluation_private WHERE evaluation_id = ANY($1)', [evaluations]);
      await c.query('ALTER TABLE evaluation_score DISABLE TRIGGER evaluation_score_append_only');
      await c.query('DELETE FROM evaluation_score WHERE evaluation_id = ANY($1)', [evaluations]);
      await c.query('ALTER TABLE evaluation_score ENABLE TRIGGER evaluation_score_append_only');
      await c.query('DELETE FROM evaluation WHERE id = ANY($1)', [evaluations]);
      await c.query('COMMIT');
    });
    await app?.close();
  });

  it('a master issuer signs an approved graduation once; anyone verifies it, tampering fails', async () => {
    // Only a master issuer of the tenant issues: not the instructor, not another tenant.
    await issue(seededPromotion, 'demo-instructor').expect(403);
    await issue(seededPromotion, 'demo-other', TENANT_B).expect(403);
    await issue(seededPromotion, 'demo-student').expect(403);

    const issued = await issue(seededPromotion).expect(201);
    expect(Object.keys(issued.body).sort()).toEqual(keysOf('Credential'));
    const doc = issued.body.document;
    expect(doc).toMatchObject({
      '@context': ['https://www.w3.org/ns/credentials/v2'],
      id: `urn:uuid:${issued.body.credential_id}`,
      type: ['VerifiableCredential', 'MartialRankCredential'],
      credentialSubject: { discipline: 'bjj', rankScheme: 'bjj_adult', rank: 'white', stripes: 2 },
      proof: { type: 'DataIntegrityProof', cryptosuite: 'eddsa-jcs-2022' },
    });
    // Pseudonymous: neither the identity id nor any name of the student is in the document.
    const text = JSON.stringify(doc);
    expect(text).not.toContain(STUDENT);
    expect(text).not.toContain(persona('demo-student').name);
    expect(doc.credentialSubject.id).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);

    // Idempotent: a second click returns the same credential.
    const again = await issue(seededPromotion).expect(200);
    expect(again.body.credential_id).toBe(issued.body.credential_id);
    const count = await asOwner((c) =>
      c.query('SELECT count(*)::int AS n FROM credential WHERE promotion_id = $1', [
        seededPromotion,
      ]),
    );
    expect(count.rows[0].n).toBe(1);

    // Public key history (no session) verifies it; any change is INVALID.
    const keysRes = await http().get('/v1/credential-issuer/keys').expect(200);
    expect(Object.keys(keysRes.body).sort()).toEqual(keysOf('IssuerKeys'));
    for (const k of keysRes.body.keys) expect(Object.keys(k).sort()).toEqual(keysOf('IssuerKey'));
    const keys = keysRes.body.keys as IssuerKey[];
    expect((await verifyCredential(doc, { trustedKeys: keys })).status).toBe('VERIFIED');
    const tampered = structuredClone(doc);
    tampered.credentialSubject.rank = 'black';
    const bad = await verifyCredential(tampered, { trustedKeys: keys });
    expect([bad.status, bad.reasons]).toEqual(['INVALID', ['signature_invalid']]);

    // Audit and outbox for anchoring (E01-04), ids only.
    const trail = await asOwner(async (c) => ({
      audit: (
        await c.query(
          `SELECT details FROM audit_log WHERE action = 'credential.signed' AND resource_id = $1`,
          [issued.body.credential_id],
        )
      ).rows,
      outbox: (
        await c.query(
          `SELECT payload FROM outbox WHERE event_type = 'credential.signed'
             AND payload->>'credential_id' = $1`,
          [issued.body.credential_id],
        )
      ).rows,
    }));
    expect(trail.audit).toEqual([{ details: { promotion_id: seededPromotion } }]);
    expect(trail.outbox).toEqual([{ payload: { credential_id: issued.body.credential_id } }]);

    // The promotion shows its credential to staff and to the student.
    const list = await http().get('/v1/promotions').set(staff('demo-instructor')).expect(200);
    expect(
      list.body.items.find((p: { promotion_id: string }) => p.promotion_id === seededPromotion),
    ).toMatchObject({ credential_id: issued.body.credential_id });
  });

  it('the holder lists and exports theirs; nobody else sees it', async () => {
    const mine = await http().get('/v1/me/credentials').set(auth('demo-student')).expect(200);
    const cred = mine.body.items.find(
      (c: { promotion_id: string }) => c.promotion_id === seededPromotion,
    );
    expect(cred).toBeDefined();
    const other = await http().get('/v1/me/credentials').set(auth('demo-other')).expect(200);
    expect(other.body.items).toEqual([]);
    await http()
      .get(`/v1/me/credentials/${cred.credential_id}/export`)
      .set(auth('demo-other'))
      .expect(404);

    const exported = await http()
      .get(`/v1/me/credentials/${cred.credential_id}/export`)
      .set(auth('demo-student'))
      .expect(200);
    expect(exported.headers['content-disposition']).toMatch(/attachment/);
    // anchor appears once the worker has put the credential in a batch (E01-04).
    expect(Object.keys(exported.body).sort()).toEqual(
      keysOf('CredentialBundle').filter((k) => k !== 'anchor'),
    );
    expect(exported.body.format).toBe('mas-credential-bundle/1');
    // Offline: the bundle alone is enough, and its keys match the published history.
    expect(exported.body.issuerKeys).toEqual(await publishedKeys());
    const r = await verifyCredential(exported.body.credential, {
      trustedKeys: exported.body.issuerKeys,
    });
    expect(r.status).toBe('VERIFIED');
    expect(['local', 'test', 'demo']).toContain(r.environment);
    const audit = await asOwner((c) =>
      c.query(
        `SELECT tenant_id, resource_id FROM audit_log
          WHERE action = 'credential.exported' AND details->>'credential_id' = $1`,
        [cred.credential_id],
      ),
    );
    expect(audit.rows).toEqual([{ tenant_id: null, resource_id: STUDENT }]);
  });

  it("a minor's credential is shared by the verified guardian", async () => {
    const minorAf = await affiliationOf(MINOR_A);
    const ev = await http()
      .post('/v1/evaluations')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({
        affiliation_id: minorAf,
        rubric_id: RUBRIC_A,
        scores: criteria.map((c) => ({ criterion_id: c, score: 4 })),
        comment: 'Comentario visible',
        recommendation: 'ready',
      })
      .expect(201);
    evaluations.push(ev.body.evaluation_id);
    await http()
      .post(`/v1/evaluations/${ev.body.evaluation_id}/decision`)
      .set(staff('demo-master'))
      .send({ decision: 'approve', expected_version: ev.body.version })
      .expect(200);
    const proposed = await http()
      .post('/v1/promotions')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({
        affiliation_id: minorAf,
        evaluation_id: ev.body.evaluation_id,
        scheme_code: 'bjj_youth',
        level_code: 'grey_white',
      })
      .expect(201);
    promotions.push(proposed.body.promotion_id);
    // Not approved yet: no credential.
    await issue(proposed.body.promotion_id).expect(409);
    await http()
      .post(`/v1/promotions/${proposed.body.promotion_id}/decision`)
      .set(staff('demo-master'))
      .send({ decision: 'approve', expected_version: 1 })
      .expect(200);
    const issued = await issue(proposed.body.promotion_id).expect(201);
    expect(JSON.stringify(issued.body.document)).not.toContain(MINOR_A);

    const list = await http().get('/v1/me/credentials').set(auth('demo-guardian')).expect(200);
    expect(list.body.items.map((c: { credential_id: string }) => c.credential_id)).toContain(
      issued.body.credential_id,
    );
    const bundle = await http()
      .get(`/v1/me/credentials/${issued.body.credential_id}/export`)
      .set(auth('demo-guardian'))
      .expect(200);
    expect(
      (await verifyCredential(bundle.body.credential, { trustedKeys: bundle.body.issuerKeys }))
        .status,
    ).toBe('VERIFIED');
  });

  it('issuing is off without a signing key; the key list stays public', async () => {
    const off = await createTestApp(undefined, { ISSUER_SIGNING_KEY: '' });
    try {
      await request(off.getHttpServer())
        .post(`/v1/promotions/${seededPromotion}/credential`)
        .set(staff('demo-master'))
        .expect(503);
      await request(off.getHttpServer()).get('/v1/credential-issuer/keys').expect(200);
    } finally {
      await off.close();
    }
  });

  it('the database keeps credentials immutable, matching their promotion and free of extra fields', async () => {
    const row = (
      await asOwner((c) =>
        c.query('SELECT * FROM credential WHERE promotion_id = $1', [seededPromotion]),
      )
    ).rows[0];
    expect(row).toBeDefined();
    const student = persona('demo-student').accountId;
    const doc = JSON.parse(row.document);
    const INSERT = `INSERT INTO credential (id, tenant_id, promotion_id, identity_id, subject_pseudonym,
                                            verification_method, document, digest, issued_by)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;
    const values = (document: string, issuedBy = row.issued_by) => [
      row.id,
      row.tenant_id,
      row.promotion_id,
      row.identity_id,
      row.subject_pseudonym,
      row.verification_method,
      document,
      row.digest,
      issuedBy,
    ];
    /** Deletes the real row (demo reset only) and tries to insert a variant in its place. */
    const replaceWith = (change: (d: typeof doc) => void, issuedBy?: string) => (q: Q) => {
      const d = structuredClone(doc);
      change(d);
      return q("SELECT set_config('app.demo_reset', 'on', true)")
        .then(() => q('DELETE FROM credential WHERE id = $1', [row.id]))
        .then(() => q(INSERT, values(JSON.stringify(d), issuedBy)));
    };
    await inRolledBackTx(async (attempt) => {
      await expect(
        attempt((q) => q('UPDATE credential SET digest = digest WHERE id = $1', [row.id])),
      ).rejects.toThrow(/append-only/);
      await expect(
        attempt((q) => q('DELETE FROM credential WHERE id = $1', [row.id])),
      ).rejects.toThrow(/history/);
      // A second credential for the same promotion never overwrites the first.
      await expect(attempt((q) => q(INSERT, values(row.document)))).rejects.toThrow(
        /duplicate key/,
      );
      // Sanity: the unchanged document is accepted by the guard.
      await attempt(replaceWith(() => undefined));
      await expect(
        attempt(replaceWith((d) => (d.credentialSubject.name = 'Estudiante Demo'))),
      ).rejects.toThrow(/allow-list/);
      await expect(attempt(replaceWith((d) => (d.email = 'x@example.org')))).rejects.toThrow(
        /allow-list/,
      );
      await expect(
        attempt(replaceWith((d) => (d.credentialSubject.rank = 'black'))),
      ).rejects.toThrow(/does not match/);
      await expect(attempt(replaceWith(() => undefined, student))).rejects.toThrow(
        /own credential/,
      );
      // Issuer keys: only retiring, once; never deleted.
      await expect(
        attempt((q) =>
          q(
            `UPDATE credential_issuer_key SET environment = 'demo' WHERE verification_method = $1`,
            [row.verification_method],
          ),
        ),
      ).rejects.toThrow(/only be retired/);
      await expect(
        attempt((q) =>
          q('DELETE FROM credential_issuer_key WHERE verification_method = $1', [
            row.verification_method,
          ]),
        ),
      ).rejects.toThrow(/history/);
      // Retired keys sign nothing new.
      await expect(
        attempt((q) =>
          q(
            "UPDATE credential_issuer_key SET retired_at = now() + interval '1 second' WHERE verification_method = $1",
            [row.verification_method],
          ).then(() => replaceWith(() => undefined)(q)),
        ),
      ).rejects.toThrow(/active issuer key/);
    });
    // The runtime role cannot write keys at all.
    await expect(
      asOwner(async (c) => {
        const runtime = new URL(process.env.DATABASE_URL!).username;
        await c.query('BEGIN');
        try {
          await c.query(`SET LOCAL ROLE ${c.escapeIdentifier(runtime)}`);
          await c.query(
            `UPDATE credential_issuer_key SET retired_at = now() WHERE retired_at IS NULL`,
          );
        } finally {
          await c.query('ROLLBACK');
        }
      }),
    ).rejects.toThrow(/permission denied/);
  });
});
