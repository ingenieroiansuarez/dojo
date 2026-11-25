import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';
import data from '../../src/demo/demo-data.json';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const keysOf = (name: string) => Object.keys(openapi.components.schemas[name].properties).sort();

const ACADEMY_A = data.organizations[0]!.academy.id;
const RUBRIC_A = `${TENANT_A.slice(0, 2)}${data.rubric.idSuffix}`;
const RUBRIC_B = `${TENANT_B.slice(0, 2)}${data.rubric.idSuffix}`;
const MINOR_A = '2a000000-0000-4000-8000-0000000000c1';

interface Rubric {
  rubric_id: string;
  status: string;
  version: number;
  scale_max: number;
  criteria: { criterion_id: string; position: number; dimension: string }[];
}

describe('E02-02 rubrics, evaluations, self-assessment and private indicators', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const rubrics: string[] = [];
  const evaluations: string[] = [];
  let seq = 0;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const key = () => `eval-test-${Date.now()}-${++seq}`;
  const affiliationOf = async (identityId: string, tenant = TENANT_A) =>
    (
      await asOwner((c) =>
        c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
          tenant,
          identityId,
        ]),
      )
    ).rows[0].id as string;
  const rubricA = async () =>
    (await http().get(`/v1/rubrics/${RUBRIC_A}`).set(staff('demo-instructor')).expect(200))
      .body as Rubric;
  const scores = (r: Rubric, value = 3) =>
    r.criteria.map((c) => ({ criterion_id: c.criterion_id, score: value }));
  const evaluate = async (body: object, p = 'demo-instructor', expected = 201) => {
    const res = await http()
      .post('/v1/evaluations')
      .set({ ...staff(p), 'Idempotency-Key': key() })
      .send(body)
      .expect(expected);
    if (res.status === 201) evaluations.push(res.body.evaluation_id);
    return res;
  };

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of [
      'demo-student',
      'demo-instructor',
      'demo-owner',
      'demo-other',
      'demo-guardian',
      'demo-student-b',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
  });
  afterAll(async () => {
    await asOwner(async (c) => {
      await c.query('BEGIN');
      if (evaluations.length) {
        await c.query('DELETE FROM evaluation_private WHERE evaluation_id = ANY($1)', [
          evaluations,
        ]);
        await c.query('ALTER TABLE evaluation_score DISABLE TRIGGER evaluation_score_append_only');
        await c.query('DELETE FROM evaluation_score WHERE evaluation_id = ANY($1)', [evaluations]);
        await c.query('ALTER TABLE evaluation_score ENABLE TRIGGER evaluation_score_append_only');
        await c.query('DELETE FROM evaluation WHERE id = ANY($1)', [evaluations]);
      }
      if (rubrics.length) {
        await c.query('ALTER TABLE rubric_criterion DISABLE TRIGGER rubric_criterion_guard');
        await c.query('DELETE FROM rubric_criterion WHERE rubric_id = ANY($1)', [rubrics]);
        await c.query('ALTER TABLE rubric_criterion ENABLE TRIGGER rubric_criterion_guard');
        await c.query('DELETE FROM rubric WHERE id = ANY($1)', [rubrics]);
      }
      await c.query('COMMIT');
    });
    await app?.close();
  });

  it('staff build a rubric as a draft, publish it frozen and copy it into a new version', async () => {
    const list = await http().get('/v1/rubrics').set(staff('demo-instructor')).expect(200);
    const seeded = list.body.items.find((r: Rubric) => r.rubric_id === RUBRIC_A);
    expect(seeded).toMatchObject({ status: 'published', scale_max: 5, criterion_count: 3 });
    expect(Object.keys(seeded).sort()).toEqual(keysOf('Rubric'));
    expect(list.body.items.map((r: Rubric) => r.rubric_id)).not.toContain(RUBRIC_B);
    await http().get(`/v1/rubrics/${RUBRIC_B}`).set(staff('demo-instructor')).expect(404);
    await http().get('/v1/rubrics').set(staff('demo-student')).expect(403);

    const created = await http()
      .post('/v1/rubrics')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({ academy_id: ACADEMY_A, title: 'Rúbrica de pases', scale_max: 4 })
      .expect(201);
    rubrics.push(created.body.rubric_id);
    const id = created.body.rubric_id as string;
    const add = (body: object) =>
      http()
        .post(`/v1/rubrics/${id}/criteria`)
        .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
        .send(body);
    await add({ dimension: 'speed', title: 'x' }).expect(422);
    await add({
      dimension: 'execution',
      title: 'x',
      technique_refs: Array(11).fill('T001'),
    }).expect(422);
    const withCriterion = await add({
      dimension: 'execution',
      title: 'Pase toreando con control',
      technique_refs: ['T025'],
    }).expect(201);
    expect(Object.keys(withCriterion.body.criteria[0]).sort()).toEqual(keysOf('RubricCriterion'));
    await add({ dimension: 'comprehension', title: 'Explica el ángulo' }).expect(201);
    const published = await http()
      .post(`/v1/rubrics/${id}/publish`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(200);
    expect(published.body).toMatchObject({ status: 'published', version: 2, criterion_count: 2 });
    await add({ dimension: 'application', title: 'Tarde' }).expect(409);
    const copy = await http()
      .post('/v1/rubrics')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
      .send({ academy_id: ACADEMY_A, title: 'Rúbrica de pases v2', based_on: id })
      .expect(201);
    rubrics.push(copy.body.rubric_id);
    expect(copy.body).toMatchObject({ status: 'draft', based_on: id, scale_max: 4 });
    expect(copy.body.criteria).toHaveLength(2);
    // The limit counts criteria: with position 50 taken, a removal frees a position to reuse.
    const copyId = copy.body.rubric_id as string;
    await asOwner((c) =>
      c.query(
        `INSERT INTO rubric_criterion (tenant_id, rubric_id, position, dimension, title)
         SELECT $1, $2, p, 'execution', 'Criterio ' || p FROM generate_series(3, 50) p`,
        [TENANT_A, copyId],
      ),
    );
    const addToCopy = (title: string) =>
      http()
        .post(`/v1/rubrics/${copyId}/criteria`)
        .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
        .send({ dimension: 'application', title });
    await addToCopy('Uno más').expect(409);
    await http()
      .delete(`/v1/rubrics/${copyId}/criteria/${copy.body.criteria[0].criterion_id}`)
      .set(staff('demo-owner'))
      .expect(200);
    const refilled = await addToCopy('Reemplazo').expect(201);
    expect(refilled.body.criteria).toHaveLength(50);
    expect(
      refilled.body.criteria.find((x: { title: string }) => x.title === 'Reemplazo').position,
    ).toBe(1);
    await addToCopy('Uno más').expect(409);
    // An empty draft cannot be published, nor evaluated against.
    const empty = await http()
      .post('/v1/rubrics')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({ academy_id: ACADEMY_A, title: 'Vacía' })
      .expect(201);
    rubrics.push(empty.body.rubric_id);
    await http()
      .post(`/v1/rubrics/${empty.body.rubric_id}/publish`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(409);
  });

  it('an official evaluation waits for a master who is not its author; the student sees it once approved', async () => {
    const r = await rubricA();
    const student = await affiliationOf(persona('demo-student').identity!.id);
    await evaluate(
      { affiliation_id: student, rubric_id: RUBRIC_A, scores: scores(r).slice(1) },
      'demo-instructor',
      422,
    );
    await evaluate(
      { affiliation_id: student, rubric_id: RUBRIC_A, scores: scores(r, r.scale_max + 1) },
      'demo-instructor',
      422,
    );
    const studentB = await affiliationOf(persona('demo-student-b').identity!.id, TENANT_B);
    await evaluate(
      { affiliation_id: studentB, rubric_id: RUBRIC_A, scores: scores(r) },
      'demo-instructor',
      404,
    );

    const k = key();
    const body = {
      affiliation_id: student,
      rubric_id: RUBRIC_A,
      scores: scores(r, 4),
      comment: 'Progreso sólido',
      evidence: 'Clase del martes',
      recommendation: 'ready',
      indicators: 'Lista para la próxima graduación si mantiene la asistencia.',
    };
    const first = await http()
      .post('/v1/evaluations')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    evaluations.push(first.body.evaluation_id);
    expect(first.body).toMatchObject({
      kind: 'official',
      status: 'submitted',
      by_me: true,
      rubric_version: 2,
      private: { recommendation: 'ready' },
    });
    expect(Object.keys(first.body).sort()).toEqual(keysOf('StaffEvaluation'));
    expect(first.body.scores.map((s: { score: number }) => s.score)).toEqual([4, 4, 4]);
    const again = await http()
      .post('/v1/evaluations')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    expect(again.headers['idempotency-replayed']).toBe('true');
    expect(again.body.evaluation_id).toBe(first.body.evaluation_id);
    const id = first.body.evaluation_id as string;

    // Not visible to the student before approval.
    const before = await http().get('/v1/me/evaluations').set(auth('demo-student')).expect(200);
    expect(before.body.items.map((e: { evaluation_id: string }) => e.evaluation_id)).not.toContain(
      id,
    );
    // Only a master decides, and never the author.
    await http()
      .post(`/v1/evaluations/${id}/decision`)
      .set(staff('demo-instructor'))
      .send({ decision: 'approve', expected_version: 1 })
      .expect(403);
    const own = await evaluate(
      { affiliation_id: student, rubric_id: RUBRIC_A, scores: scores(r) },
      'demo-owner',
    );
    await http()
      .post(`/v1/evaluations/${own.body.evaluation_id}/decision`)
      .set(staff('demo-owner'))
      .send({ decision: 'approve', expected_version: 1 })
      .expect(403);
    await http()
      .post(`/v1/evaluations/${id}/decision`)
      .set(staff('demo-owner'))
      .send({ decision: 'approve', expected_version: 7 })
      .expect(409);
    const approved = await http()
      .post(`/v1/evaluations/${id}/decision`)
      .set(staff('demo-owner'))
      .send({ decision: 'approve', note: 'De acuerdo', expected_version: 1 })
      .expect(200);
    expect(approved.body).toMatchObject({ status: 'approved', version: 2, by_me: false });
    await http()
      .post(`/v1/evaluations/${id}/decision`)
      .set(staff('demo-owner'))
      .send({ decision: 'return', expected_version: 2 })
      .expect(409);

    const after = await http().get('/v1/me/evaluations').set(auth('demo-student')).expect(200);
    const mine = after.body.items.find((e: { evaluation_id: string }) => e.evaluation_id === id);
    expect(mine).toMatchObject({ status: 'approved', comment: 'Progreso sólido' });
    expect(Object.keys(mine).sort()).toEqual(keysOf('Evaluation'));
    expect(mine).not.toHaveProperty('private');
    expect(JSON.stringify(after.body)).not.toContain('Lista para la próxima graduación');
    // A student cannot reach the staff routes, even naming the tenant.
    await http().get(`/v1/evaluations/${id}`).set(staff('demo-student')).expect(403);

    // Indicators are updated by staff, and the audit keeps no content.
    const updated = await http()
      .put(`/v1/evaluations/${id}/private`)
      .set(staff('demo-owner'))
      .send({ recommendation: 'not_yet', indicators: 'Esperar al próximo ciclo.' })
      .expect(200);
    expect(updated.body.private).toMatchObject({ recommendation: 'not_yet' });
    const audit = await asOwner((c) =>
      c.query(
        `SELECT action, details FROM audit_log WHERE resource_id = $1 ORDER BY occurred_at, id`,
        [id],
      ),
    );
    expect(audit.rows.map((x) => x.action)).toEqual([
      'evaluation.submitted',
      'evaluation.approved',
      'evaluation.indicators_set',
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain('Esperar');
  });

  it('self-assessments are the student’s, private until shared, and never approvable', async () => {
    const mine = await http().get('/v1/me/rubrics').set(auth('demo-student')).expect(200);
    const visible = mine.body.items.map((x: Rubric) => x.rubric_id);
    expect(visible).toContain(RUBRIC_A);
    expect(visible).not.toContain(RUBRIC_B);
    const r = (await http().get(`/v1/me/rubrics/${RUBRIC_A}`).set(auth('demo-student')).expect(200))
      .body as Rubric;
    await http().get(`/v1/me/rubrics/${RUBRIC_B}`).set(auth('demo-student')).expect(404);
    const self = await http()
      .post('/v1/me/self-assessments')
      .set(auth('demo-student'))
      .send({ rubric_id: RUBRIC_A, scores: scores(r, 5), comment: 'Me siento seguro' })
      .expect(201);
    evaluations.push(self.body.evaluation_id);
    expect(self.body).toMatchObject({
      kind: 'self',
      status: 'self_recorded',
      shared_with_academy: false,
    });
    const id = self.body.evaluation_id as string;
    const staffSees = async () =>
      (
        await http().get('/v1/evaluations').set(staff('demo-instructor')).expect(200)
      ).body.items.some((e: { evaluation_id: string }) => e.evaluation_id === id);
    expect(await staffSees()).toBe(false);
    await http()
      .put(`/v1/me/self-assessments/${id}/share`)
      .set(auth('demo-student'))
      .send({ shared: true })
      .expect(200);
    expect(await staffSees()).toBe(true);
    await http()
      .post(`/v1/evaluations/${id}/decision`)
      .set(staff('demo-owner'))
      .send({ decision: 'approve', expected_version: 2 })
      .expect(404);
    await http()
      .put(`/v1/evaluations/${id}/private`)
      .set(staff('demo-owner'))
      .send({ recommendation: 'ready' })
      .expect(409);
    await http()
      .put(`/v1/me/self-assessments/${id}/share`)
      .set(auth('demo-student'))
      .send({ shared: false })
      .expect(200);
    expect(await staffSees()).toBe(false);
    // Another student, or the student of another tenant, cannot touch it.
    await http()
      .put(`/v1/me/self-assessments/${id}/share`)
      .set(auth('demo-student-b'))
      .send({ shared: true })
      .expect(404);
    await http()
      .post('/v1/me/self-assessments')
      .set(auth('demo-student-b'))
      .send({ rubric_id: RUBRIC_A, scores: scores(r) })
      .expect(404);
    // A guardian assesses the minor; the student cannot.
    await http()
      .post('/v1/me/self-assessments')
      .set(auth('demo-student'))
      .send({ rubric_id: RUBRIC_A, identity_id: MINOR_A, scores: scores(r) })
      .expect(403);
    const minor = await http()
      .post('/v1/me/self-assessments')
      .set(auth('demo-guardian'))
      .send({ rubric_id: RUBRIC_A, identity_id: MINOR_A, scores: scores(r, 2) })
      .expect(201);
    evaluations.push(minor.body.evaluation_id);
    expect(minor.body).toMatchObject({ identity_id: MINOR_A, kind: 'self' });
  });

  it('RLS and triggers hold without the API', async () => {
    const instructor = persona('demo-instructor').accountId;
    const owner = persona('demo-owner').accountId;
    const student = persona('demo-student');
    const affiliation = await affiliationOf(student.identity!.id);
    const r = await rubricA();
    // Seeded pending evaluation with private indicators.
    const pending = (
      await asOwner((c) =>
        c.query(
          `SELECT e.id FROM evaluation e JOIN evaluation_private p ON p.evaluation_id = e.id
            WHERE e.tenant_id = $1 AND e.status = 'submitted' LIMIT 1`,
          [TENANT_A],
        ),
      )
    ).rows[0].id as string;
    // The student holds a role in tenant A, yet never reads the indicators, even in its context.
    const asStudent = await asRuntime({ accountId: student.accountId, tenantId: TENANT_A }, (c) =>
      c.query('SELECT 1 FROM evaluation_private'),
    );
    expect(asStudent.rowCount).toBe(0);
    const asInstructor = await asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
      c.query('SELECT 1 FROM evaluation_private WHERE evaluation_id = $1', [pending]),
    );
    expect(asInstructor.rowCount).toBe(1);
    await expect(
      asRuntime({ accountId: student.accountId, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO evaluation_private (evaluation_id, tenant_id, recommendation, updated_by)
           VALUES ($1, $2, 'ready', $3)`,
          [pending, TENANT_A, student.accountId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // Subject side: a submitted official evaluation is not visible yet.
    const subject = await asRuntime({ accountId: student.accountId }, (c) =>
      c.query('SELECT 1 FROM evaluation WHERE id = $1', [pending]),
    );
    expect(subject.rowCount).toBe(0);
    // An instructor cannot approve by SQL; the author cannot approve their own.
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query(
          `UPDATE evaluation SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`,
          [pending, instructor],
        ),
      ),
    ).rejects.toThrow(/check constraint|only a master/);
    await expect(
      asRuntime({ accountId: owner, tenantId: TENANT_A }, (c) =>
        c.query(
          `UPDATE evaluation SET status = 'approved', decided_by = $2, decided_at = now(),
                  comment = 'cambiado' WHERE id = $1`,
          [pending, owner],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    // Scores are append-only; a self-assessment cannot be written inside the tenant.
    await expect(
      asRuntime({ accountId: owner, tenantId: TENANT_A }, (c) =>
        c.query('UPDATE evaluation_score SET score = 1 WHERE evaluation_id = $1', [pending]),
      ),
    ).rejects.toThrow(/permission denied|append-only/);
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO evaluation (tenant_id, academy_id, rubric_id, affiliation_id, kind, status, author_account_id)
           VALUES ($1, $2, $3, $4, 'self', 'self_recorded', $5)`,
          [TENANT_A, ACADEMY_A, RUBRIC_A, affiliation, instructor],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // No evaluation in someone else's name, nor against a draft rubric.
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO evaluation (tenant_id, academy_id, rubric_id, affiliation_id, kind, status, author_account_id)
           VALUES ($1, $2, $3, $4, 'official', 'submitted', $5)`,
          [TENANT_A, ACADEMY_A, RUBRIC_A, affiliation, owner],
        ),
      ),
    ).rejects.toThrow(/invalid new evaluation/);
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, async (c) => {
        const d = await c.query<{ id: string }>(
          `INSERT INTO rubric (tenant_id, academy_id, title, created_by) VALUES ($1, $2, 'tmp', $3) RETURNING id`,
          [TENANT_A, ACADEMY_A, instructor],
        );
        await c.query(
          `INSERT INTO evaluation (tenant_id, academy_id, rubric_id, affiliation_id, kind, status, author_account_id)
           VALUES ($1, $2, $3, $4, 'official', 'submitted', $5)`,
          [TENANT_A, ACADEMY_A, d.rows[0]!.id, affiliation, instructor],
        );
      }),
    ).rejects.toThrow(/published rubric/);
    // A score above the rubric's scale is refused.
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, async (c) => {
        const e = await c.query<{ id: string }>(
          `INSERT INTO evaluation (tenant_id, academy_id, rubric_id, affiliation_id, kind, status, author_account_id)
           VALUES ($1, $2, $3, $4, 'official', 'submitted', $5) RETURNING id`,
          [TENANT_A, ACADEMY_A, RUBRIC_A, affiliation, instructor],
        );
        await c.query(
          `INSERT INTO evaluation_score (evaluation_id, rubric_id, criterion_id, tenant_id, score)
           VALUES ($1, $2, $3, $4, $5)`,
          [e.rows[0]!.id, RUBRIC_A, r.criteria[0]!.criterion_id, TENANT_A, r.scale_max + 1],
        );
      }),
    ).rejects.toThrow(/invalid score/);
    // Tenant B sees nothing of A.
    const b = await asRuntime(
      { accountId: persona('demo-other').accountId, tenantId: TENANT_B },
      (c) =>
        c.query(
          'SELECT 1 FROM evaluation WHERE tenant_id = $1 UNION ALL SELECT 1 FROM rubric WHERE tenant_id = $1',
          [TENANT_A],
        ),
    );
    expect(b.rowCount).toBe(0);
  });
});
