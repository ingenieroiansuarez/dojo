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

const ACADEMY_A = data.organizations[0]!.academy.id;
const RUBRIC_A = `${TENANT_A.slice(0, 2)}${data.evaluations.rubric.idSuffix}`;
const RUBRIC_B = `${TENANT_B.slice(0, 2)}${data.evaluations.rubric.idSuffix}`;
const MINOR_A = data.managedIdentities[0]!.id;
const SCOPE = 'minor_tenant_participation';

interface Criterion {
  criterion_id: string;
  scale_max: number;
}
interface Rubric {
  rubric_id: string;
  status: string;
  version: number;
  criteria: Criterion[];
}

const affiliationOf = async (identityId: string, tenant = TENANT_A) =>
  (
    await asOwner((c) =>
      c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
        tenant,
        identityId,
      ]),
    )
  ).rows[0].id as string;

describe('E02-02 rubrics, evaluations, private indicators, goals and graduations', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const rubrics: string[] = [];
  const evaluations: string[] = [];
  const goals: string[] = [];
  const promotions: string[] = [];
  let seq = 0;
  let studentAf: string;
  let masterAf: string;
  let minorAf: string;
  let rubricA: Rubric;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const key = () => `prog-test-${Date.now()}-${++seq}`;
  const allScores = (r: Rubric, score = 3) =>
    r.criteria.map((c) => ({ criterion_id: c.criterion_id, score: Math.min(score, c.scale_max) }));

  const evaluate = (body: object, p = 'demo-instructor', k = key()) =>
    http()
      .post('/v1/evaluations')
      .set({ ...staff(p), 'Idempotency-Key': k })
      .send(body);
  const official = async (affiliationId: string, p = 'demo-instructor') => {
    const res = await evaluate(
      {
        affiliation_id: affiliationId,
        rubric_id: RUBRIC_A,
        scores: allScores(rubricA),
        comment: 'Comentario visible',
        evidence_note: 'Observado en clase',
        private: { recommendation: 'ready', note: 'Nota privada del maestro' },
      },
      p,
    ).expect(201);
    evaluations.push(res.body.evaluation_id);
    return res.body as { evaluation_id: string };
  };
  const propose = (body: object, p = 'demo-instructor', k = key()) =>
    http()
      .post('/v1/promotions')
      .set({ ...staff(p), 'Idempotency-Key': k })
      .send(body);
  const decide = (id: string, body: object, p = 'demo-master') =>
    http().post(`/v1/promotions/${id}/decision`).set(staff(p)).send(body);

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of [
      'demo-student',
      'demo-instructor',
      'demo-owner',
      'demo-master',
      'demo-guardian',
      'demo-other',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    studentAf = await affiliationOf(persona('demo-student').identity!.id);
    masterAf = await affiliationOf(persona('demo-master').identity!.id);
    minorAf = await affiliationOf(MINOR_A);
    rubricA = (
      await http().get(`/v1/rubrics/${RUBRIC_A}`).set(staff('demo-instructor')).expect(200)
    ).body;
  });

  afterAll(async () => {
    await asOwner(async (c) => {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.demo_reset', 'on', true)");
      await c.query('DELETE FROM promotion WHERE id = ANY($1) OR evaluation_id = ANY($2)', [
        promotions,
        evaluations,
      ]);
      await c.query('DELETE FROM goal WHERE id = ANY($1)', [goals]);
      for (const [table, trigger, col] of [
        ['evaluation_private', 'evaluation_private_append_only', 'evaluation_id'],
        ['evaluation_score', 'evaluation_score_append_only', 'evaluation_id'],
        ['evaluation', 'evaluation_append_only', 'id'],
      ])
        await c.query(
          `ALTER TABLE ${table} DISABLE TRIGGER ${trigger};
           DELETE FROM ${table} WHERE ${col} = ANY('{${evaluations.join(',')}}'::uuid[]);
           ALTER TABLE ${table} ENABLE TRIGGER ${trigger};`,
        );
      await c.query('ALTER TABLE rubric_criterion DISABLE TRIGGER rubric_criterion_guard');
      await c.query('DELETE FROM rubric_criterion WHERE rubric_id = ANY($1)', [rubrics]);
      await c.query('ALTER TABLE rubric_criterion ENABLE TRIGGER rubric_criterion_guard');
      await c.query('DELETE FROM rubric WHERE id = ANY($1)', [rubrics]);
      await c.query('COMMIT');
    });
    await app?.close();
  });

  it('rubrics: published as created, versioned by copy, scoped to the tenant', async () => {
    const schemes = await http().get('/v1/rank-schemes').set(auth('demo-student')).expect(200);
    expect(schemes.body.items.map((s: { scheme_code: string }) => s.scheme_code)).toEqual([
      'bjj_adult',
      'bjj_youth',
    ]);
    expect(Object.keys(rubricA).sort()).toEqual(keysOf('Rubric'));
    expect(rubricA.criteria.map((c) => (c as unknown as { dimension: string }).dimension)).toEqual([
      'execution',
      'comprehension',
      'application',
    ]);
    await http().get(`/v1/rubrics/${RUBRIC_B}`).set(staff('demo-instructor')).expect(404);
    await http().get('/v1/rubrics').set(staff('demo-student')).expect(403);

    const body = {
      academy_id: ACADEMY_A,
      title: 'Rúbrica de prueba',
      based_on: RUBRIC_A,
      criteria: [
        { dimension: 'execution', title: 'Base', scale_max: 4 },
        { dimension: 'application', title: 'Rola' },
      ],
    };
    const k = key();
    const created = await http()
      .post('/v1/rubrics')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    rubrics.push(created.body.rubric_id);
    expect(created.body).toMatchObject({ status: 'published', version: 1, based_on: RUBRIC_A });
    expect(created.body.criteria.map((c: { scale_max: number }) => c.scale_max)).toEqual([4, 5]);
    const replay = await http()
      .post('/v1/rubrics')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.rubric_id).toBe(created.body.rubric_id);
    for (const bad of [
      { ...body, criteria: [] },
      { ...body, criteria: [{ dimension: 'style', title: 'x' }] },
      { ...body, criteria: [{ dimension: 'execution', title: 'x', scale_max: 11 }] },
    ])
      await http()
        .post('/v1/rubrics')
        .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
        .send(bad)
        .expect(422);
    await http()
      .post('/v1/rubrics')
      .set({ ...staff('demo-other', TENANT_B), 'Idempotency-Key': key() })
      .send(body)
      .expect(404);

    await http()
      .post(`/v1/rubrics/${created.body.rubric_id}/archive`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 9 })
      .expect(409);
    const archived = await http()
      .post(`/v1/rubrics/${created.body.rubric_id}/archive`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(200);
    expect(archived.body).toMatchObject({ status: 'archived', version: 2 });
    // No evaluation on an archived rubric.
    await evaluate({
      affiliation_id: studentAf,
      rubric_id: created.body.rubric_id,
      scores: allScores(archived.body),
      private: { recommendation: 'progressing' },
    }).expect(409);
    // Criteria are frozen, even for the owner of the schema's runtime grant.
    await expect(
      asRuntime({ accountId: persona('demo-instructor').accountId, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO rubric_criterion (tenant_id, rubric_id, position, dimension, title)
           VALUES ($1, $2, 9, 'execution', 'tarde')`,
          [TENANT_A, RUBRIC_A],
        ),
      ),
    ).rejects.toThrow(/rubric criteria are fixed|row-level security/);
  });

  it('official evaluations: complete scores, private part only for teaching staff', async () => {
    for (const bad of [
      { scores: allScores(rubricA).slice(1) },
      {
        scores: rubricA.criteria.map((c) => ({
          criterion_id: c.criterion_id,
          score: c.scale_max + 1,
        })),
      },
      { scores: [...allScores(rubricA).slice(1), allScores(rubricA)[1]] },
    ])
      await evaluate({
        affiliation_id: studentAf,
        rubric_id: RUBRIC_A,
        private: { recommendation: 'ready' },
        ...bad,
      }).expect(422);
    await evaluate({
      affiliation_id: studentAf,
      rubric_id: RUBRIC_A,
      scores: allScores(rubricA),
    }).expect(422); // the private recommendation is required
    await evaluate(
      {
        affiliation_id: studentAf,
        rubric_id: RUBRIC_B,
        scores: allScores(rubricA),
        private: { recommendation: 'ready' },
      },
      'demo-instructor',
    ).expect(404);

    const k = key();
    const body = {
      affiliation_id: studentAf,
      rubric_id: RUBRIC_A,
      scores: allScores(rubricA, 4),
      comment: 'Buen trabajo',
      private: { recommendation: 'ready', note: 'Lista para la franja' },
    };
    const created = await evaluate(body, 'demo-instructor', k).expect(201);
    evaluations.push(created.body.evaluation_id);
    expect(Object.keys(created.body).sort()).toEqual(keysOf('Evaluation'));
    expect(created.body).toMatchObject({
      kind: 'official',
      evaluated_by_me: true,
      dimension_percent: { execution: 80, comprehension: 80, application: 80 },
      private: { recommendation: 'ready', note: 'Lista para la franja' },
    });
    const replay = await evaluate(body, 'demo-instructor', k).expect(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.evaluation_id).toBe(created.body.evaluation_id);

    // Another teacher sees the private part; the student sees the evaluation without it.
    const asMaster = await http()
      .get(`/v1/evaluations/${created.body.evaluation_id}`)
      .set(staff('demo-master'))
      .expect(200);
    expect(asMaster.body.private.recommendation).toBe('ready');
    const mine = await http().get('/v1/me/progress').set(auth('demo-student')).expect(200);
    expect(Object.keys(mine.body).sort()).toEqual(keysOf('MyProgress'));
    const seen = mine.body.evaluations.find(
      (e: { evaluation_id: string }) => e.evaluation_id === created.body.evaluation_id,
    );
    expect(seen).toMatchObject({ kind: 'official', comment: 'Buen trabajo' });
    expect(seen).not.toHaveProperty('private');
    expect(JSON.stringify(mine.body)).not.toContain('Lista para la franja');
    await http()
      .get(`/v1/evaluations/${created.body.evaluation_id}`)
      .set(staff('demo-student'))
      .expect(403);
    await http()
      .get(`/v1/evaluations/${created.body.evaluation_id}`)
      .set(staff('demo-other', TENANT_B))
      .expect(404);

    // The recommendation never reaches the audit trail.
    const audit = await asOwner((c) =>
      c.query(
        `SELECT details FROM audit_log WHERE resource_id = $1 AND action = 'evaluation.recorded'`,
        [created.body.evaluation_id],
      ),
    );
    expect(audit.rowCount).toBe(1);
    expect(JSON.stringify(audit.rows[0].details)).not.toMatch(/ready|franja/);
  });

  it('RLS: private indicators hidden from students and non-teaching contexts; evaluations append-only', async () => {
    const e = await official(studentAf);
    const student = persona('demo-student');
    const count = async (ctx: { accountId: string; tenantId?: string }, sql: string) =>
      asRuntime(ctx, async (c) => (await c.query(sql, [e.evaluation_id])).rowCount);
    const privateSql = 'SELECT 1 FROM evaluation_private WHERE evaluation_id = $1';
    expect(
      await count(
        { accountId: persona('demo-instructor').accountId, tenantId: TENANT_A },
        privateSql,
      ),
    ).toBe(1);
    // The student, from the subject side and even inside the tenant with the student role.
    expect(await count({ accountId: student.accountId }, privateSql)).toBe(0);
    expect(await count({ accountId: student.accountId, tenantId: TENANT_A }, privateSql)).toBe(0);
    expect(
      await count(
        { accountId: student.accountId, tenantId: TENANT_A },
        'SELECT 1 FROM evaluation WHERE id = $1',
      ),
    ).toBe(0);
    expect(
      await count({ accountId: student.accountId }, 'SELECT 1 FROM evaluation WHERE id = $1'),
    ).toBe(1);
    expect(
      await count({ accountId: persona('demo-other').accountId, tenantId: TENANT_B }, privateSql),
    ).toBe(0);

    await expect(
      asOwner((c) =>
        c.query('UPDATE evaluation SET comment = $2 WHERE id = $1', [e.evaluation_id, 'x']),
      ),
    ).rejects.toThrow(/append-only/);
    // Incomplete evaluations fail at commit: every criterion is scored or nothing is stored.
    const instructor = persona('demo-instructor');
    const c = await import('pg').then(
      (pg) => new pg.Client({ connectionString: process.env.DATABASE_URL }),
    );
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        "SELECT set_config('app.account_id', $1, true), set_config('app.tenant_id', $2, true)",
        [instructor.accountId, TENANT_A],
      );
      await c.query(
        `INSERT INTO evaluation (tenant_id, affiliation_id, rubric_id, kind, evaluator_account_id)
         VALUES ($1, $2, $3, 'official', $4)`,
        [TENANT_A, studentAf, RUBRIC_A, instructor.accountId],
      );
      await expect(c.query('COMMIT')).rejects.toThrow(/every criterion/);
    } finally {
      await c.end();
    }
    // Nobody records an official evaluation in someone else's name or as a self-assessment.
    await expect(
      asRuntime({ accountId: instructor.accountId, tenantId: TENANT_A }, (x) =>
        x.query(
          `INSERT INTO evaluation (tenant_id, affiliation_id, rubric_id, kind, evaluator_account_id)
           VALUES ($1, $2, $3, 'official', $4)`,
          [TENANT_A, studentAf, RUBRIC_A, persona('demo-owner').accountId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRuntime({ accountId: instructor.accountId, tenantId: TENANT_A }, (x) =>
        x.query(
          `INSERT INTO evaluation (tenant_id, affiliation_id, rubric_id, kind, evaluator_account_id)
           VALUES ($1, $2, $3, 'self', $4)`,
          [TENANT_A, studentAf, RUBRIC_A, instructor.accountId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('self-assessments: adults only, labelled self, private until shared', async () => {
    const rubricsMine = await http().get('/v1/me/rubrics').set(auth('demo-student')).expect(200);
    expect(rubricsMine.body.items.map((r: Rubric) => r.rubric_id)).toContain(RUBRIC_A);
    expect(rubricsMine.body.items.map((r: Rubric) => r.rubric_id)).not.toContain(RUBRIC_B);
    const self = async (share: boolean, id = randomUUID()) => {
      const res = await http()
        .post('/v1/me/self-assessments')
        .set(auth('demo-student'))
        .send({
          evaluation_id: id,
          affiliation_id: studentAf,
          rubric_id: RUBRIC_A,
          scores: allScores(rubricA, 5),
          comment: 'Me siento bien',
          share_with_academy: share,
        });
      if (res.status === 201) evaluations.push(id);
      return res;
    };
    const priv = await self(false);
    expect(priv.status).toBe(201);
    expect(priv.body).toMatchObject({ kind: 'self', shared_with_academy: false });
    expect(priv.body).not.toHaveProperty('private');
    const again = await self(false, priv.body.evaluation_id);
    expect(again.status).toBe(200);
    const shared = await self(true);
    expect(shared.status).toBe(201);

    const staffView = (
      await http()
        .get('/v1/evaluations')
        .query({ affiliation_id: studentAf })
        .set(staff('demo-instructor'))
        .expect(200)
    ).body.items.map((e: { evaluation_id: string }) => e.evaluation_id);
    expect(staffView).toContain(shared.body.evaluation_id);
    expect(staffView).not.toContain(priv.body.evaluation_id);

    // A guardian does not self-assess a minor; nobody self-assesses through another affiliation.
    await http()
      .post('/v1/me/self-assessments')
      .set(auth('demo-guardian'))
      .send({
        evaluation_id: randomUUID(),
        affiliation_id: minorAf,
        rubric_id: RUBRIC_A,
        scores: allScores(rubricA),
      })
      .expect(403);
    await http()
      .post('/v1/me/self-assessments')
      .set(auth('demo-student'))
      .send({
        evaluation_id: randomUUID(),
        affiliation_id: masterAf,
        rubric_id: RUBRIC_A,
        scores: allScores(rubricA),
      })
      .expect(404);
    // A self-assessment can never back a graduation.
    await propose({
      affiliation_id: studentAf,
      evaluation_id: shared.body.evaluation_id,
      scheme_code: 'bjj_adult',
      level_code: 'white',
      stripes: 3,
    }).expect(422);
  });

  it('graduations: proposed on an evaluation, decided only by a master issuer, never down', async () => {
    const e = await official(studentAf);
    const rank = async () =>
      (await http().get('/v1/me/progress').set(auth('demo-student')).expect(200)).body.ranks.find(
        (r: { discipline_code: string; managed: boolean }) =>
          r.discipline_code === 'bjj' && !r.managed,
      );
    expect(await rank()).toMatchObject({
      scheme_code: 'bjj_adult',
      level_code: 'white',
      stripes: 2,
    });

    const base = {
      affiliation_id: studentAf,
      evaluation_id: e.evaluation_id,
      scheme_code: 'bjj_adult',
    };
    await propose({ ...base, level_code: 'white', stripes: 2 }).expect(409); // same rank
    await propose({ ...base, level_code: 'white', stripes: 5 }).expect(422); // too many stripes
    await propose({ ...base, scheme_code: 'bjj_youth', level_code: 'grey' }).expect(422); // adult
    await propose({ ...base, evaluation_id: randomUUID(), level_code: 'blue' }).expect(422);
    const k = key();
    const proposed = await propose(
      { ...base, level_code: 'white', stripes: 3 },
      'demo-instructor',
      k,
    ).expect(201);
    promotions.push(proposed.body.promotion_id);
    expect(Object.keys(proposed.body).sort()).toEqual(keysOf('Promotion'));
    expect(proposed.body).toMatchObject({ status: 'proposed', proposed_by_me: true, from: null });
    const replay = await propose(
      { ...base, level_code: 'white', stripes: 3 },
      'demo-instructor',
      k,
    ).expect(201);
    expect(replay.body.promotion_id).toBe(proposed.body.promotion_id);
    await propose({ ...base, level_code: 'blue' }).expect(409); // one pending proposal at a time

    // A proposal is not a rank: the student does not see it.
    const mine = await http().get('/v1/me/progress').set(auth('demo-student')).expect(200);
    expect(mine.body.promotions.map((p: { promotion_id: string }) => p.promotion_id)).not.toContain(
      proposed.body.promotion_id,
    );
    // Only a master issuer decides.
    await decide(
      proposed.body.promotion_id,
      { decision: 'approve', expected_version: 1 },
      'demo-instructor',
    ).expect(403);
    await decide(
      proposed.body.promotion_id,
      { decision: 'approve', expected_version: 1 },
      'demo-owner',
    ).expect(403);
    await decide(proposed.body.promotion_id, { decision: 'approve', expected_version: 3 }).expect(
      409,
    );
    await decide(proposed.body.promotion_id, { decision: 'reject', expected_version: 1 }).expect(
      422,
    );
    const approved = await decide(proposed.body.promotion_id, {
      decision: 'approve',
      expected_version: 1,
    }).expect(200);
    expect(approved.body).toMatchObject({
      status: 'approved',
      version: 2,
      from: { scheme_code: 'bjj_adult', level_code: 'white', stripes: 2 },
    });
    await decide(proposed.body.promotion_id, {
      decision: 'reject',
      reason: 'other',
      expected_version: 2,
    }).expect(409);
    expect(await rank()).toMatchObject({ level_code: 'white', stripes: 3 });
    const outbox = await asOwner((c) =>
      c.query(
        `SELECT payload FROM outbox WHERE event_type = 'promotion.approved' AND payload->>'promotion_id' = $1`,
        [proposed.body.promotion_id],
      ),
    );
    expect(outbox.rows[0].payload).toEqual({
      promotion_id: proposed.body.promotion_id,
      student_id: persona('demo-student').identity!.id,
    });

    // The master proposes and approves alone (Ian's decision 2026-11-25); a rejection keeps the rank.
    const own = await propose({ ...base, level_code: 'blue' }, 'demo-master').expect(201);
    promotions.push(own.body.promotion_id);
    const rejected = await decide(own.body.promotion_id, {
      decision: 'reject',
      reason: 'not_ready',
      expected_version: 1,
    }).expect(200);
    expect(rejected.body).toMatchObject({
      status: 'rejected',
      reject_reason: 'not_ready',
      from: null,
    });
    expect(await rank()).toMatchObject({ level_code: 'white', stripes: 3 });
    const own2 = await propose({ ...base, level_code: 'blue' }, 'demo-master').expect(201);
    promotions.push(own2.body.promotion_id);
    await decide(own2.body.promotion_id, { decision: 'approve', expected_version: 1 }).expect(200);
    expect(await rank()).toMatchObject({ level_code: 'blue', stripes: 0 });

    // Nobody proposes or decides their own graduation.
    const masterEval = await official(masterAf, 'demo-instructor');
    await propose(
      {
        affiliation_id: masterAf,
        evaluation_id: masterEval.evaluation_id,
        scheme_code: 'bjj_adult',
        level_code: 'black',
      },
      'demo-master',
    ).expect(422);
    const forMaster = await propose({
      affiliation_id: masterAf,
      evaluation_id: masterEval.evaluation_id,
      scheme_code: 'bjj_adult',
      level_code: 'black',
    }).expect(201);
    promotions.push(forMaster.body.promotion_id);
    await decide(forMaster.body.promotion_id, { decision: 'approve', expected_version: 1 }).expect(
      403,
    );

    // RLS: approving needs the master role in the tenant, and the trigger refuses going down.
    await expect(
      asRuntime({ accountId: persona('demo-instructor').accountId, tenantId: TENANT_A }, (c) =>
        c
          .query(
            `UPDATE promotion SET status = 'approved', decided_by = $2, decided_at = now(),
                  version = version + 1 WHERE id = $1`,
            [forMaster.body.promotion_id, persona('demo-instructor').accountId],
          )
          .then((r) => {
            if (r.rowCount === 0) throw new Error('row-level security: no row updated');
          }),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRuntime({ accountId: persona('demo-master').accountId, tenantId: TENANT_A }, async (c) => {
        const id = (
          await c.query(
            `INSERT INTO promotion (tenant_id, affiliation_id, identity_id, discipline_code, evaluation_id,
                                    scheme_code, level_code, stripes, proposed_by)
             VALUES ($1, $2, $3, 'bjj', $4, 'bjj_adult', 'white', 1, $5) RETURNING id`,
            [
              TENANT_A,
              studentAf,
              persona('demo-student').identity!.id,
              e.evaluation_id,
              persona('demo-master').accountId,
            ],
          )
        ).rows[0].id;
        await c.query(
          `UPDATE promotion SET status = 'approved', decided_by = $2, decided_at = now(),
                  version = version + 1 WHERE id = $1`,
          [id, persona('demo-master').accountId],
        );
      }),
    ).rejects.toThrow(/higher than the current rank/);
    await expect(
      asOwner((c) => c.query('DELETE FROM promotion WHERE id = $1', [proposed.body.promotion_id])),
    ).rejects.toThrow(/history/);
    // Tenant B sees none of it.
    const b = await http().get('/v1/promotions').set(staff('demo-other', TENANT_B)).expect(200);
    expect(b.body.items.map((p: { promotion_id: string }) => p.promotion_id)).not.toContain(
      proposed.body.promotion_id,
    );
  });

  it('goals: the teacher’s are shared with the student, personal ones stay with the subject', async () => {
    const k = key();
    const body = {
      affiliation_id: studentAf,
      title: 'Pasar la guardia cerrada',
      technique_refs: ['T009'],
    };
    const g = await http()
      .post('/v1/goals')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    goals.push(g.body.goal_id);
    expect(Object.keys(g.body).sort()).toEqual(keysOf('Goal'));
    expect(g.body).toMatchObject({ source: 'instructor', status: 'open', version: 1 });
    await http()
      .post('/v1/goals')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({ ...body, technique_refs: ['X1'] })
      .expect(422);
    await http()
      .post('/v1/goals')
      .set({ ...staff('demo-student'), 'Idempotency-Key': key() })
      .send(body)
      .expect(403);

    const personalId = randomUUID();
    const personal = await http()
      .post('/v1/me/goals')
      .set(auth('demo-student'))
      .send({
        goal_id: personalId,
        title: 'Entrenar 3 veces por semana',
        target_date: '2027-03-01',
      })
      .expect(201);
    goals.push(personalId);
    expect(personal.body).toMatchObject({
      source: 'personal',
      affiliation_id: null,
      target_date: '2027-03-01',
    });
    await http()
      .post('/v1/me/goals')
      .set(auth('demo-student'))
      .send({
        goal_id: personalId,
        title: 'Entrenar 3 veces por semana',
        target_date: '2027-03-01',
      })
      .expect(200);
    const guardianGoal = randomUUID();
    await http()
      .post('/v1/me/goals')
      .set(auth('demo-guardian'))
      .send({ goal_id: guardianGoal, identity_id: MINOR_A, title: 'Aprender a caer' })
      .expect(201);
    goals.push(guardianGoal);
    await http()
      .post('/v1/me/goals')
      .set(auth('demo-student'))
      .send({ goal_id: randomUUID(), identity_id: MINOR_A, title: 'No es mío' })
      .expect(403);

    const mine = (
      await http().get('/v1/me/progress').set(auth('demo-student')).expect(200)
    ).body.goals.map((x: { goal_id: string }) => x.goal_id);
    expect(mine).toEqual(expect.arrayContaining([g.body.goal_id, personalId]));
    expect(mine).not.toContain(guardianGoal);
    // The academy never sees personal goals; the student cannot close the teacher's.
    const progress = await http()
      .get(`/v1/students/${studentAf}/progress`)
      .set(staff('demo-instructor'))
      .expect(200);
    expect(progress.body.goals.map((x: { goal_id: string }) => x.goal_id)).not.toContain(
      personalId,
    );
    await http()
      .post(`/v1/me/goals/${g.body.goal_id}/close`)
      .set(auth('demo-student'))
      .send({ status: 'achieved', expected_version: 1 })
      .expect(404);
    await http()
      .post(`/v1/goals/${g.body.goal_id}/close`)
      .set(staff('demo-instructor'))
      .send({ status: 'achieved', expected_version: 1 })
      .expect(200);
    await http()
      .post(`/v1/goals/${g.body.goal_id}/close`)
      .set(staff('demo-instructor'))
      .send({ status: 'dropped', expected_version: 2 })
      .expect(409);
    const closed = await http()
      .post(`/v1/me/goals/${personalId}/close`)
      .set(auth('demo-student'))
      .send({ status: 'dropped', expected_version: 1 })
      .expect(200);
    expect(closed.body).toMatchObject({ status: 'dropped', version: 2 });
    await http()
      .post(`/v1/goals/${personalId}/close`)
      .set(staff('demo-instructor'))
      .send({ status: 'achieved', expected_version: 2 })
      .expect(404);
  });

  it('student progress: private indicators for teaching staff; minors need consent', async () => {
    const p = await http()
      .get(`/v1/students/${studentAf}/progress`)
      .set(staff('demo-master'))
      .expect(200);
    expect(Object.keys(p.body).sort()).toEqual(keysOf('StudentProgress'));
    expect(p.body.current_rank).toMatchObject({ scheme_code: 'bjj_adult' });
    expect(p.body.indicators).toMatchObject({ last_recommendation: expect.any(String) });
    expect(p.body.indicators.evaluations).toBeGreaterThan(0);
    expect(p.body.indicators.days_at_rank).toBe(0);
    await http().get(`/v1/students/${studentAf}/progress`).set(staff('demo-student')).expect(403);
    await http()
      .get(`/v1/students/${studentAf}/progress`)
      .set(staff('demo-other', TENANT_B))
      .expect(404);

    // A minor: evaluated with consent, guardian sees it; without consent the academy sees nothing.
    const e = await official(minorAf);
    const guardian = await http().get('/v1/me/progress').set(auth('demo-guardian')).expect(200);
    expect(
      guardian.body.evaluations.map((x: { evaluation_id: string }) => x.evaluation_id),
    ).toContain(e.evaluation_id);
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
      await http()
        .get(`/v1/students/${minorAf}/progress`)
        .set(staff('demo-instructor'))
        .expect(404);
      await http()
        .get(`/v1/evaluations/${e.evaluation_id}`)
        .set(staff('demo-instructor'))
        .expect(404);
      await evaluate({
        affiliation_id: minorAf,
        rubric_id: RUBRIC_A,
        scores: allScores(rubricA),
        private: { recommendation: 'progressing' },
      }).expect(404);
      await propose({
        affiliation_id: minorAf,
        evaluation_id: e.evaluation_id,
        scheme_code: 'bjj_youth',
        level_code: 'grey_white',
      }).expect(404);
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
    // With consent again: youth ranks for the minor, approved by the master.
    const youth = await propose({
      affiliation_id: minorAf,
      evaluation_id: e.evaluation_id,
      scheme_code: 'bjj_youth',
      level_code: 'grey_white',
    }).expect(201);
    promotions.push(youth.body.promotion_id);
    await decide(youth.body.promotion_id, { decision: 'approve', expected_version: 1 }).expect(200);
    const after = await http().get('/v1/me/progress').set(auth('demo-guardian')).expect(200);
    expect(after.body.ranks).toContainEqual(
      expect.objectContaining({
        identity_id: MINOR_A,
        managed: true,
        scheme_code: 'bjj_youth',
        level_code: 'grey_white',
      }),
    );
  });
});
