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
const ACADEMY_B = data.organizations[1]!.academy.id;
const BRANCH_A = data.organizations[0]!.branch.id;
const UNIVERSAL = data.curricula.universal.id;
const COPY_A = `${TENANT_A.slice(0, 2)}${data.curricula.academyCopy.idSuffix}`;
const COPY_B = `${TENANT_B.slice(0, 2)}${data.curricula.academyCopy.idSuffix}`;

interface Curriculum {
  curriculum_id: string;
  scope: string;
  status: string;
  version: number;
  unit_count: number;
  based_on: string | null;
  units: { unit_id: string; position: number; title: string; technique_refs: string[] }[];
}

describe('E02-01 curricula (universal and academy) and class planning', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const curricula: string[] = [];
  const sessions: string[] = [];
  let seq = 0;
  const http = () => request(app.getHttpServer());
  const staff = (p: string, tenant = TENANT_A) => ({
    Authorization: `Bearer ${tokens[p]}`,
    'X-Tenant-Id': tenant,
  });
  const key = () => `curr-test-${Date.now()}-${++seq}`;

  const create = async (body: object, p = 'demo-instructor', tenant = TENANT_A) => {
    const res = await http()
      .post('/v1/curricula')
      .set({ ...staff(p, tenant), 'Idempotency-Key': key() })
      .send(body)
      .expect(201);
    curricula.push(res.body.curriculum_id);
    return res.body as Curriculum;
  };
  const addUnit = (id: string, body: object, p = 'demo-instructor') =>
    http()
      .post(`/v1/curricula/${id}/units`)
      .set({ ...staff(p), 'Idempotency-Key': key() })
      .send(body);
  const createSession = async () => {
    const start = new Date(Date.now() + 2 * 3600_000);
    const res = await http()
      .post('/v1/sessions')
      .set({ ...staff('demo-owner'), 'Idempotency-Key': key() })
      .send({
        branch_id: BRANCH_A,
        title: 'Clase planificada',
        starts_at: start.toISOString(),
        ends_at: new Date(start.getTime() + 3600_000).toISOString(),
        capacity: 10,
      })
      .expect(201);
    sessions.push(res.body.session_id);
    return res.body.session_id as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of ['demo-student', 'demo-instructor', 'demo-owner', 'demo-other'])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
  });
  afterAll(async () => {
    await asOwner(async (c) => {
      await c.query('BEGIN');
      if (sessions.length)
        await c.query('DELETE FROM class_session WHERE id = ANY($1)', [sessions]);
      if (curricula.length) {
        await c.query('ALTER TABLE curriculum_unit DISABLE TRIGGER curriculum_unit_guard');
        await c.query('DELETE FROM curriculum_unit WHERE curriculum_id = ANY($1)', [curricula]);
        await c.query('ALTER TABLE curriculum_unit ENABLE TRIGGER curriculum_unit_guard');
        await c.query('DELETE FROM curriculum WHERE id = ANY($1)', [curricula]);
      }
      await c.query('COMMIT');
    });
    await app?.close();
  });

  it('staff see the universal curriculum and their own, never another tenant’s', async () => {
    const list = await http().get('/v1/curricula').set(staff('demo-instructor')).expect(200);
    const ids = list.body.items.map((x: Curriculum) => x.curriculum_id);
    expect(ids).toEqual(expect.arrayContaining([UNIVERSAL, COPY_A]));
    expect(ids).not.toContain(COPY_B);
    const universal = list.body.items.find((x: Curriculum) => x.curriculum_id === UNIVERSAL);
    expect(universal).toMatchObject({ scope: 'universal', status: 'published', unit_count: 4 });
    expect(Object.keys(universal).sort()).toEqual(keysOf('Curriculum'));
    const detail = await http()
      .get(`/v1/curricula/${UNIVERSAL}`)
      .set(staff('demo-other', TENANT_B))
      .expect(200);
    expect(detail.body.units).toHaveLength(4);
    expect(Object.keys(detail.body.units[0]).sort()).toEqual(keysOf('CurriculumUnit'));
    await http().get(`/v1/curricula/${COPY_B}`).set(staff('demo-instructor')).expect(404);
    await http().get('/v1/curricula').set(staff('demo-student')).expect(403);
  });

  it('an academy copies a published curriculum, edits the draft and publishes it', async () => {
    const k = key();
    const body = { academy_id: ACADEMY_A, title: 'Mi currículo', based_on: UNIVERSAL };
    const first = await http()
      .post('/v1/curricula')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    curricula.push(first.body.curriculum_id);
    expect(first.body).toMatchObject({
      scope: 'academy',
      status: 'draft',
      based_on: UNIVERSAL,
      unit_count: 4,
      version: 1,
    });
    const again = await http()
      .post('/v1/curricula')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': k })
      .send(body)
      .expect(201);
    expect(again.headers['idempotency-replayed']).toBe('true');
    expect(again.body.curriculum_id).toBe(first.body.curriculum_id);
    const id = first.body.curriculum_id as string;

    await addUnit(id, { title: 'Bad', technique_refs: ['armbar'] }).expect(422);
    await addUnit(id, { title: 'x'.repeat(121) }).expect(422);
    const added = await addUnit(id, {
      title: 'Sumisiones',
      objectives: 'Primer armbar',
      technique_refs: ['T050', 'T050', 'T039'],
    }).expect(201);
    expect(added.body.units.at(-1)).toMatchObject({
      position: 5,
      title: 'Sumisiones',
      technique_refs: ['T050', 'T039'],
    });
    const removed = await http()
      .delete(`/v1/curricula/${id}/units/${added.body.units[0].unit_id}`)
      .set(staff('demo-instructor'))
      .expect(200);
    expect(removed.body.units.map((u: { position: number }) => u.position)).toEqual([2, 3, 4, 5]);
    await addUnit(id, { title: 'Alumno no' }, 'demo-student').expect(403);

    await http()
      .post(`/v1/curricula/${id}/publish`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 9 })
      .expect(409);
    const published = await http()
      .post(`/v1/curricula/${id}/publish`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(200);
    expect(published.body).toMatchObject({ status: 'published', version: 2 });
    expect(published.body.published_at).toEqual(expect.any(String));
    // Published content is frozen: no unit changes, no second publish.
    await addUnit(id, { title: 'Tarde' }).expect(409);
    await http()
      .delete(`/v1/curricula/${id}/units/${published.body.units[0].unit_id}`)
      .set(staff('demo-instructor'))
      .expect(409);
    await http()
      .post(`/v1/curricula/${id}/publish`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 2 })
      .expect(409);
    // An empty draft cannot be published; the universal curriculum is not ours to change.
    const empty = await create({ academy_id: ACADEMY_A, title: 'Vacío' });
    await http()
      .post(`/v1/curricula/${empty.curriculum_id}/publish`)
      .set(staff('demo-owner'))
      .send({ expected_version: 1 })
      .expect(409);
    await http()
      .post(`/v1/curricula/${UNIVERSAL}/archive`)
      .set(staff('demo-owner'))
      .send({ expected_version: 1 })
      .expect(404);
    await addUnit(UNIVERSAL, { title: 'Intruso' }).expect(404);
    // Another tenant's academy, or a draft as a source, is refused.
    await http()
      .post('/v1/curricula')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({ academy_id: ACADEMY_B, title: 'Ajeno' })
      .expect(404);
    await http()
      .post('/v1/curricula')
      .set({ ...staff('demo-instructor'), 'Idempotency-Key': key() })
      .send({ academy_id: ACADEMY_A, title: 'Copia', based_on: empty.curriculum_id })
      .expect(409);
    await http()
      .post('/v1/curricula')
      .set({ ...staff('demo-other', TENANT_B), 'Idempotency-Key': key() })
      .send({ academy_id: ACADEMY_B, title: 'Copia', based_on: id })
      .expect(404);

    const archived = await http()
      .post(`/v1/curricula/${id}/archive`)
      .set(staff('demo-owner'))
      .send({ expected_version: 2 })
      .expect(200);
    expect(archived.body).toMatchObject({ status: 'archived', version: 3 });
    const audit = await asOwner((c) =>
      c.query(`SELECT action FROM audit_log WHERE resource_id = $1 ORDER BY occurred_at, id`, [id]),
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'curriculum.created',
      'curriculum.unit_added',
      'curriculum.unit_removed',
      'curriculum.published',
      'curriculum.archived',
    ]);
  });

  it('a class is planned on a unit of a published curriculum of its academy', async () => {
    const sessionId = await createSession();
    const copy = (
      await http().get(`/v1/curricula/${COPY_A}`).set(staff('demo-instructor')).expect(200)
    ).body as Curriculum;
    const unit = copy.units[1]!;
    const planned = await http()
      .put(`/v1/sessions/${sessionId}/plan`)
      .set(staff('demo-instructor'))
      .send({ curriculum_unit_id: unit.unit_id })
      .expect(200);
    expect(planned.body.plan).toEqual({
      curriculum_id: COPY_A,
      curriculum_title: data.curricula.academyCopy.title,
      unit_id: unit.unit_id,
      unit_position: 2,
      unit_title: unit.title,
      objectives: expect.any(String),
      technique_refs: unit.technique_refs,
    });
    expect(Object.keys(planned.body.plan).sort()).toEqual(keysOf('SessionPlan'));
    const detail = await http()
      .get(`/v1/sessions/${sessionId}`)
      .set(staff('demo-owner'))
      .expect(200);
    expect(detail.body.plan.unit_id).toBe(unit.unit_id);

    // Universal units are adopted by copy first; drafts and other tenants' units are refused.
    const universalUnit = (
      await http().get(`/v1/curricula/${UNIVERSAL}`).set(staff('demo-instructor')).expect(200)
    ).body.units[0].unit_id;
    await http()
      .put(`/v1/sessions/${sessionId}/plan`)
      .set(staff('demo-instructor'))
      .send({ curriculum_unit_id: universalUnit })
      .expect(404);
    const draft = await create({ academy_id: ACADEMY_A, title: 'Borrador', based_on: COPY_A });
    await http()
      .put(`/v1/sessions/${sessionId}/plan`)
      .set(staff('demo-instructor'))
      .send({ curriculum_unit_id: draft.units[0]!.unit_id })
      .expect(409);
    const unitB = (
      await http().get(`/v1/curricula/${COPY_B}`).set(staff('demo-other', TENANT_B)).expect(200)
    ).body.units[0].unit_id;
    await http()
      .put(`/v1/sessions/${sessionId}/plan`)
      .set(staff('demo-instructor'))
      .send({ curriculum_unit_id: unitB })
      .expect(404);
    await http()
      .put(`/v1/sessions/${sessionId}/plan`)
      .set(staff('demo-student'))
      .send({ curriculum_unit_id: null })
      .expect(403);
    await http()
      .put(`/v1/sessions/${sessionId}/plan`)
      .set(staff('demo-other', TENANT_B))
      .send({ curriculum_unit_id: unitB })
      .expect(404);

    const cleared = await http()
      .put(`/v1/sessions/${sessionId}/plan`)
      .set(staff('demo-instructor'))
      .send({ curriculum_unit_id: null })
      .expect(200);
    expect(cleared.body.plan).toBeNull();
    const audit = await asOwner((c) =>
      c.query(`SELECT action FROM audit_log WHERE resource_id = $1 AND action = $2`, [
        sessionId,
        'class_session.planned',
      ]),
    );
    expect(audit.rowCount).toBe(2);
  });

  it('RLS and triggers hold without the API', async () => {
    const instructor = persona('demo-instructor').accountId;
    const ownerB = persona('demo-other').accountId;
    // Another tenant sees the universal curriculum, never A's.
    const seenB = await asRuntime({ accountId: ownerB, tenantId: TENANT_B }, (c) =>
      c.query('SELECT id FROM curriculum WHERE id = ANY($1)', [[UNIVERSAL, COPY_A]]),
    );
    expect(seenB.rows.map((r) => r.id)).toEqual([UNIVERSAL]);
    const unitsB = await asRuntime({ accountId: ownerB, tenantId: TENANT_B }, (c) =>
      c.query('SELECT 1 FROM curriculum_unit WHERE curriculum_id = $1', [COPY_A]),
    );
    expect(unitsB.rowCount).toBe(0);
    // Outside a tenant only published universal content is visible.
    const subject = await asRuntime({ accountId: persona('demo-student').accountId }, (c) =>
      c.query('SELECT tenant_id FROM curriculum'),
    );
    expect(subject.rows.every((r) => r.tenant_id === null)).toBe(true);
    // Nobody writes universal curricula through the runtime role.
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query(`INSERT INTO curriculum (title, created_by) VALUES ('Universal pirata', $1)`, [
          instructor,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
    const touched = await asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
      c.query(`UPDATE curriculum SET status = 'archived' WHERE id = $1`, [UNIVERSAL]),
    );
    expect(touched.rowCount).toBe(0);
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO curriculum_unit (curriculum_id, position, title) VALUES ($1, 99, 'x')`,
          [UNIVERSAL],
        ),
      ),
    ).rejects.toThrow(/not a draft/);
    // Published units are frozen; a unit cannot point at a technique id of the wrong shape.
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO curriculum_unit (curriculum_id, position, title) VALUES ($1, 99, 'x')`,
          [COPY_A],
        ),
      ),
    ).rejects.toThrow(/not a draft/);
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, async (c) => {
        const d = await c.query<{ id: string }>(
          `INSERT INTO curriculum (tenant_id, academy_id, title, created_by)
           VALUES ($1, $2, 'tmp', $3) RETURNING id`,
          [TENANT_A, ACADEMY_A, instructor],
        );
        await c.query(
          `INSERT INTO curriculum_unit (curriculum_id, position, title, technique_refs)
           VALUES ($1, 1, 'x', ARRAY['DROP TABLE'])`,
          [d.rows[0]!.id],
        );
      }),
    ).rejects.toThrow(/check constraint/);
    // Lifecycle and ownership are enforced by trigger.
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query(`UPDATE curriculum SET status = 'draft' WHERE id = $1`, [COPY_A]),
      ),
    ).rejects.toThrow(/not allowed/);
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query(`UPDATE curriculum SET title = 'Cambio' WHERE id = $1`, [COPY_A]),
      ),
    ).rejects.toThrow(/not edited/);
    // A session cannot be planned on another tenant's unit, nor on a draft's.
    const sessionId = await createSession();
    const unitB = await asOwner(
      async (c) =>
        (await c.query('SELECT id FROM curriculum_unit WHERE curriculum_id = $1 LIMIT 1', [COPY_B]))
          .rows[0].id as string,
    );
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, (c) =>
        c.query('UPDATE class_session SET curriculum_unit_id = $2 WHERE id = $1', [
          sessionId,
          unitB,
        ]),
      ),
    ).rejects.toThrow(/published curriculum of its academy|foreign key/);
    await expect(
      asRuntime({ accountId: instructor, tenantId: TENANT_A }, async (c) => {
        const d = await c.query<{ id: string }>(
          `INSERT INTO curriculum (tenant_id, academy_id, title, created_by)
           VALUES ($1, $2, 'tmp', $3) RETURNING id`,
          [TENANT_A, ACADEMY_A, instructor],
        );
        const u = await c.query<{ id: string }>(
          `INSERT INTO curriculum_unit (curriculum_id, position, title) VALUES ($1, 1, 'x') RETURNING id`,
          [d.rows[0]!.id],
        );
        await c.query('UPDATE class_session SET curriculum_unit_id = $2 WHERE id = $1', [
          sessionId,
          u.rows[0]!.id,
        ]);
      }),
    ).rejects.toThrow(/published curriculum of its academy/);
    // Same tenant, another academy: the trigger holds for every role, the owner included.
    await expect(
      asOwner(async (c) => {
        await c.query('BEGIN');
        try {
          const a2 = await c.query<{ id: string }>(
            `INSERT INTO academy (tenant_id, name) VALUES ($1, 'Segunda academia') RETURNING id`,
            [TENANT_A],
          );
          const cur = await c.query<{ id: string }>(
            `INSERT INTO curriculum (tenant_id, academy_id, title, created_by)
             VALUES ($1, $2, 'Otra academia', $3) RETURNING id`,
            [TENANT_A, a2.rows[0]!.id, instructor],
          );
          const u = await c.query<{ id: string }>(
            `INSERT INTO curriculum_unit (curriculum_id, position, title) VALUES ($1, 1, 'x') RETURNING id`,
            [cur.rows[0]!.id],
          );
          await c.query(
            `UPDATE curriculum SET status = 'published', published_at = now() WHERE id = $1`,
            [cur.rows[0]!.id],
          );
          await c.query('UPDATE class_session SET curriculum_unit_id = $2 WHERE id = $1', [
            sessionId,
            u.rows[0]!.id,
          ]);
        } finally {
          await c.query('ROLLBACK');
        }
      }),
    ).rejects.toThrow(/published curriculum of its academy/);
  });
});
