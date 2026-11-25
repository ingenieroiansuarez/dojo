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

const RUBRIC_A = `${TENANT_A.slice(0, 2)}${data.rubric.idSuffix}`;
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

describe('E02-02 goals and graduations', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const evaluations: string[] = [];
  const goals: string[] = [];
  const promotions: string[] = [];
  let seq = 0;
  let studentAf: string;
  let masterAf: string;
  let minorAf: string;
  let criteria: string[];
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const key = () => `grad-test-${Date.now()}-${++seq}`;

  /** An official evaluation by the instructor; approved by the master unless told otherwise. */
  const official = async (affiliationId: string, approve = true) => {
    const res = await http()
      .post('/v1/evaluations')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({
        affiliation_id: affiliationId,
        rubric_id: RUBRIC_A,
        scores: criteria.map((c) => ({ criterion_id: c, score: 4 })),
        comment: 'Comentario visible',
        recommendation: 'ready',
      })
      .expect(201);
    evaluations.push(res.body.evaluation_id);
    if (approve)
      await http()
        .post(`/v1/evaluations/${res.body.evaluation_id}/decision`)
        .set(staff('demo-master'))
        .send({ decision: 'approve', expected_version: res.body.version })
        .expect(200);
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
    criteria = (
      await http().get(`/v1/rubrics/${RUBRIC_A}`).set(staff('demo-instructor')).expect(200)
    ).body.criteria.map((c: { criterion_id: string }) => c.criterion_id);
  });

  afterAll(async () => {
    await asOwner(async (c) => {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.demo_reset', 'on', true)");
      await c.query(
        `DELETE FROM rank_record WHERE promotion_id IN
           (SELECT id FROM promotion WHERE id = ANY($1) OR evaluation_id = ANY($2))`,
        [promotions, evaluations],
      );
      await c.query('DELETE FROM promotion WHERE id = ANY($1) OR evaluation_id = ANY($2)', [
        promotions,
        evaluations,
      ]);
      await c.query('DELETE FROM goal WHERE id = ANY($1)', [goals]);
      await c.query('DELETE FROM evaluation_private WHERE evaluation_id = ANY($1)', [evaluations]);
      await c.query('ALTER TABLE evaluation_score DISABLE TRIGGER evaluation_score_append_only');
      await c.query('DELETE FROM evaluation_score WHERE evaluation_id = ANY($1)', [evaluations]);
      await c.query('ALTER TABLE evaluation_score ENABLE TRIGGER evaluation_score_append_only');
      await c.query('DELETE FROM evaluation WHERE id = ANY($1)', [evaluations]);
      await c.query('COMMIT');
    });
    await app?.close();
  });

  it('graduations: proposed on an approved evaluation, decided only by a master issuer, never down', async () => {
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
    // An evaluation still waiting for a master does not support a graduation.
    const pending = await official(studentAf, false);
    await propose({ ...base, evaluation_id: pending.evaluation_id, level_code: 'blue' }).expect(
      422,
    );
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

    // Another academy sees the belt (Ian, 2026-11-25), not where or how it was earned.
    const affB = (
      await asOwner((c) =>
        c.query(
          `INSERT INTO affiliation (tenant_id, academy_id, identity_id, status, is_primary)
           VALUES ($1, $2, $3, 'approved', false) RETURNING id`,
          [TENANT_B, data.organizations[1]!.academy.id, persona('demo-student').identity!.id],
        ),
      )
    ).rows[0].id as string;
    try {
      const inB = await http()
        .get(`/v1/students/${affB}/progress`)
        .set(staff('demo-other', TENANT_B))
        .expect(200);
      expect(inB.body.current_rank).toMatchObject({ level_code: 'blue', stripes: 0 });
      expect(inB.body.promotions).toEqual([]);
      const asB = { accountId: persona('demo-other').accountId, tenantId: TENANT_B };
      await expect(
        asRuntime(asB, (c) => c.query('SELECT tenant_id FROM rank_record')),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRuntime(asB, (c) => c.query('SELECT promotion_id FROM rank_record')),
      ).rejects.toThrow(/permission denied/);
      const seen = await asRuntime(asB, (c) =>
        c.query('SELECT * FROM app.current_rank($1, $2)', [
          persona('demo-student').identity!.id,
          'bjj',
        ]),
      );
      expect(seen.rows[0]).toMatchObject({ level_code: 'blue', stripes: 0 });
      // Approvals in two academies for the same person and discipline run one after the other.
      const student = persona('demo-student').identity!.id;
      await asRuntime(asB, async (holder) => {
        await holder.query('SELECT app.lock_rank($1, $2)', [student, 'bjj']);
        await asRuntime({ accountId: persona('demo-master').accountId, tenantId: TENANT_A }, (c) =>
          c
            .query("SET LOCAL lock_timeout = '200ms'")
            .then(() => c.query('SELECT app.lock_rank($1, $2)', [student, 'judo'])),
        );
        await expect(
          asRuntime({ accountId: persona('demo-master').accountId, tenantId: TENANT_A }, (c) =>
            c
              .query("SET LOCAL lock_timeout = '200ms'")
              .then(() => c.query('SELECT app.lock_rank($1, $2)', [student, 'bjj'])),
          ),
        ).rejects.toThrow(/lock timeout/);
      });
      // Nobody writes a rank on record by hand, not even a master of the tenant.
      await expect(
        asRuntime({ accountId: persona('demo-master').accountId, tenantId: TENANT_A }, (c) =>
          c.query(
            `INSERT INTO rank_record (promotion_id, tenant_id, identity_id, discipline_code,
                                      scheme_code, level_code, stripes, decided_at)
             VALUES ($1, $2, $3, 'bjj', 'bjj_adult', 'black', 0, now())`,
            [own.body.promotion_id, TENANT_A, persona('demo-student').identity!.id],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await asOwner((c) => c.query('DELETE FROM affiliation WHERE id = $1', [affB]));
    }

    // Nobody proposes or decides their own graduation.
    const masterEval = await official(masterAf);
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
    // RLS directly: inside the tenant no row of a personal goal comes back, even for the owner.
    const leaked = await asRuntime(
      { accountId: persona('demo-owner').accountId, tenantId: TENANT_A },
      (c) => c.query('SELECT id FROM goal WHERE id = $1', [personalId]),
    );
    expect(leaked.rowCount).toBe(0);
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
    expect(p.body.indicators.approved_evaluations).toBeGreaterThan(0);
    expect(p.body.indicators.last_dimension_percent).toEqual({
      execution: 80,
      comprehension: 80,
      application: 80,
    });
    expect(p.body.indicators.days_at_rank).toBe(0);
    await http().get(`/v1/students/${studentAf}/progress`).set(staff('demo-student')).expect(403);
    await http()
      .get(`/v1/students/${studentAf}/progress`)
      .set(staff('demo-other', TENANT_B))
      .expect(404);

    // A minor: without consent the academy sees no progress and cannot propose a graduation.
    const e = await official(minorAf);
    const goalKey = key();
    const minorGoal = { affiliation_id: minorAf, title: 'Caer con seguridad' };
    const created = await http()
      .post('/v1/goals')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': goalKey })
      .send(minorGoal)
      .expect(201);
    goals.push(created.body.goal_id);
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
      // A replay is re-read under RLS, so revoked consent is not bypassed through the cache.
      await http()
        .post('/v1/goals')
        .set({ ...staff('demo-instructor'), 'Idempotency-Key': goalKey })
        .send(minorGoal)
        .expect(404);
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
