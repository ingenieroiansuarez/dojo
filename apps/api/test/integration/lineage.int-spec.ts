import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import data from '../../src/demo/demo-data.json';
import { Client } from 'pg';
import { asOwner, asRuntime, createTestApp, persona, runtimeUrl } from './helpers';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const keysOf = (name: string) => Object.keys(openapi.components.schemas[name].properties).sort();
const MINOR_A = data.managedIdentities[0]!.id;

const PEOPLE = ['demo-master', 'demo-instructor', 'demo-student', 'demo-student-b'] as const;
type Person = (typeof PEOPLE)[number];
const idOf = (p: Person) => persona(p).identity!.id;

const ranksOnRecord = async () =>
  (await asOwner((c) => c.query('SELECT count(*)::int AS n FROM rank_record'))).rows[0].n as number;

/** Starts these four people without lineage (the demo seed gives them some) and cleans up after. */
const wipe = () =>
  asOwner(async (c) => {
    const ids = PEOPLE.map(idOf);
    await c.query(
      `DELETE FROM lineage_edge
        WHERE teacher_identity_id = ANY($1) OR student_identity_id = ANY($1)`,
      [ids],
    );
    await c.query('DELETE FROM lineage_profile WHERE identity_id = ANY($1)', [ids]);
  });

describe('E01-02 collaborative lineage (D02-07)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const tag = randomUUID().slice(0, 8);
  const nameOf = (p: Person) => `Linaje ${tag} ${p}`;

  const profile = (p: Person, over: Record<string, unknown> = {}) =>
    http()
      .put('/v1/me/lineage/profile')
      .set(auth(p))
      .send({ display_name: nameOf(p), ...over });
  const propose = (p: Person, counterpart: Person, side: 'teacher' | 'student', over = {}) =>
    http()
      .post('/v1/me/lineage/edges')
      .set(auth(p))
      .send({
        edge_id: randomUUID(),
        counterpart_identity_id: idOf(counterpart),
        my_side: side,
        relation: 'trained_under',
        started_on: '2015-02-01',
        ...over,
      });
  const act = (p: Person, id: string, action: string, version: number) =>
    http()
      .post(`/v1/me/lineage/edges/${id}/${action}`)
      .set(auth(p))
      .send({ expected_version: version });
  const graphEdges = async (viewer: string, root: Person, query = '') =>
    (
      (
        await http()
          .get(`/v1/lineage/${idOf(root)}${query}`)
          .set(auth(viewer))
          .expect(200)
      ).body.edges as { edge_id: string }[]
    ).map((e) => e.edge_id);

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of [...PEOPLE, 'demo-guardian', 'demo-other'])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    await wipe();
  });

  afterAll(async () => {
    await wipe();
    await app?.close();
  });

  it('is opt-in, adults only, and searchable only while visible', async () => {
    await http()
      .get('/v1/me/lineage')
      .set(auth('demo-student'))
      .expect(200)
      .expect((r) => {
        expect(r.body).toEqual({ identity_id: idOf('demo-student'), profile: null, edges: [] });
      });
    const created = await profile('demo-student').expect(200);
    expect(Object.keys(created.body).sort()).toEqual(keysOf('LineageProfile'));
    expect(created.body).toMatchObject({
      display_name: nameOf('demo-student'),
      visible: true,
      version: 1,
    });
    for (const p of ['demo-master', 'demo-instructor', 'demo-student-b'] as const)
      await profile(p).expect(200);

    // Minors never get a profile, even through their verified guardian.
    await http()
      .put('/v1/me/lineage/profile')
      .set(auth('demo-guardian'))
      .send({ identity_id: MINOR_A, display_name: 'Menor ficticio' })
      .expect(422);
    // Without a martial identity there is nothing to publish.
    await http()
      .put('/v1/me/lineage/profile')
      .set(auth('demo-other'))
      .send({ display_name: 'Nadie' })
      .expect(403);

    const search = await http()
      .get(`/v1/lineage/profiles?q=${encodeURIComponent(`Linaje ${tag}`)}`)
      .set(auth('demo-other'))
      .expect(200);
    expect(search.body.items).toHaveLength(4);
    await http().get('/v1/lineage/profiles?q=a').set(auth('demo-other')).expect(422);
    // Wildcards are literal: "%" matches nothing here.
    const wild = await http()
      .get('/v1/lineage/profiles?q=%25%25')
      .set(auth('demo-other'))
      .expect(200);
    expect(wild.body.items).toEqual([]);

    // Hidden: gone from search and from other people's graph, still the holder's own.
    await profile('demo-student-b', { visible: false, expected_version: 1 }).expect(200);
    const after = await http()
      .get(`/v1/lineage/profiles?q=${encodeURIComponent(nameOf('demo-student-b'))}`)
      .set(auth('demo-other'))
      .expect(200);
    expect(after.body.items).toEqual([]);
    await http()
      .get(`/v1/lineage/${idOf('demo-student-b')}`)
      .set(auth('demo-other'))
      .expect(404);
    await http()
      .get(`/v1/lineage/${idOf('demo-student-b')}`)
      .set(auth('demo-student-b'))
      .expect(200);
    // Nobody proposes to a hidden profile.
    await propose('demo-student', 'demo-student-b', 'teacher').expect(404);
    await profile('demo-student-b', { visible: true, expected_version: 1 }).expect(409);
    await profile('demo-student-b', { visible: true, expected_version: 2 }).expect(200);
  });

  it('needs both people: proposals stay private until the other end confirms', async () => {
    const ranks = await ranksOnRecord();
    const proposed = await propose('demo-student', 'demo-instructor', 'student').expect(201);
    expect(Object.keys(proposed.body).sort()).toEqual(keysOf('LineageEdge'));
    expect(proposed.body).toMatchObject({
      status: 'pending',
      trust: 'unconfirmed',
      teacher: { identity_id: idOf('demo-instructor'), display_name: nameOf('demo-instructor') },
      student: { identity_id: idOf('demo-student'), display_name: nameOf('demo-student') },
      teacher_confirmed: false,
      student_confirmed: true,
      my_side: 'student',
      version: 1,
    });
    const id = proposed.body.edge_id as string;

    // Unconfirmed: no graph shows it, not even to its own people.
    expect(await graphEdges('demo-student-b', 'demo-student')).toEqual([]);
    expect(await graphEdges('demo-student', 'demo-student')).toEqual([]);
    // The other end sees it in their own list; a third person does not.
    const inbox = await http().get('/v1/me/lineage').set(auth('demo-instructor')).expect(200);
    expect(inbox.body.edges.map((e: { edge_id: string }) => e.edge_id)).toContain(id);
    const outsider = await http().get('/v1/me/lineage').set(auth('demo-student-b')).expect(200);
    expect(outsider.body.edges).toEqual([]);

    // The proposer neither confirms nor rejects their own statement; outsiders see nothing.
    await act('demo-student', id, 'confirm', 1).expect(403);
    await act('demo-student', id, 'reject', 1).expect(403);
    await act('demo-student-b', id, 'confirm', 1).expect(404);
    await act('demo-instructor', id, 'withdraw', 1).expect(403);
    await act('demo-instructor', id, 'confirm', 7).expect(409);

    const confirmed = await act('demo-instructor', id, 'confirm', 1).expect(200);
    expect(confirmed.body).toMatchObject({
      status: 'confirmed',
      trust: 'confirmed',
      teacher_confirmed: true,
      student_confirmed: true,
      my_side: 'teacher',
      version: 2,
    });
    expect(await graphEdges('demo-student-b', 'demo-student')).toEqual([id]);
    expect(await graphEdges('demo-other', 'demo-instructor')).toEqual([id]);
    // Retrying a propose with the same id answers with what is stored; reusing it differently fails.
    const retry = {
      edge_id: id,
      counterpart_identity_id: idOf('demo-instructor'),
      my_side: 'student',
      relation: 'trained_under',
    };
    await http().post('/v1/me/lineage/edges').set(auth('demo-student')).send(retry).expect(200);
    await http()
      .post('/v1/me/lineage/edges')
      .set(auth('demo-student'))
      .send({ ...retry, my_side: 'teacher' })
      .expect(409);
    // A second live statement for the same pair and relation is a conflict.
    await propose('demo-instructor', 'demo-student', 'teacher').expect(409);
    // Never a rank on the platform.
    expect(await ranksOnRecord()).toBe(ranks);
  });

  it('rejects, withdraws, and refuses to hide a profile with confirmed lineage', async () => {
    const p = await propose('demo-student-b', 'demo-master', 'student').expect(201);
    const rejected = await act('demo-master', p.body.edge_id, 'reject', 1).expect(200);
    expect(rejected.body).toMatchObject({ status: 'rejected', trust: 'unconfirmed' });
    await act('demo-master', p.body.edge_id, 'confirm', 2).expect(422);

    const q = await propose('demo-student-b', 'demo-master', 'student').expect(201);
    const withdrawn = await act('demo-student-b', q.body.edge_id, 'withdraw', 1).expect(200);
    expect(withdrawn.body.status).toBe('withdrawn');

    const r = await propose('demo-student-b', 'demo-master', 'student').expect(201);
    await act('demo-master', r.body.edge_id, 'confirm', 1).expect(200);
    await profile('demo-student-b', { visible: false }).expect(422);
    // Either end withdraws a confirmed statement; then the profile can be hidden.
    await act('demo-master', r.body.edge_id, 'withdraw', 2).expect(200);
    expect(await graphEdges('demo-other', 'demo-student-b')).toEqual([]);
    await profile('demo-student-b', { visible: false }).expect(200);
    await profile('demo-student-b', { visible: true }).expect(200);
  });

  it('never closes a cycle of teachers', async () => {
    // master -> instructor (promoted_by black) and instructor -> student (from the previous test).
    const black = await propose('demo-master', 'demo-instructor', 'teacher', {
      relation: 'promoted_by',
      started_on: undefined,
      scheme_code: 'bjj_adult',
      level_code: 'black',
      promoted_on: '2018-12-01',
    }).expect(201);
    expect(black.body.rank).toEqual({ scheme_code: 'bjj_adult', level_code: 'black' });
    await act('demo-instructor', black.body.edge_id, 'confirm', 1).expect(200);
    const up = await graphEdges('demo-other', 'demo-student', '?up=6');
    expect(up).toHaveLength(2);
    expect(await graphEdges('demo-other', 'demo-student', '?up=1')).toHaveLength(1);
    expect(await graphEdges('demo-other', 'demo-master', '?down=2')).toHaveLength(2);

    // student as teacher of master: proposing is allowed, confirming would close the cycle.
    const loop = await propose('demo-student', 'demo-master', 'teacher').expect(201);
    const refused = await act('demo-master', loop.body.edge_id, 'confirm', 1).expect(422);
    expect(refused.body.detail).toMatch(/own teacher/);
    await act('demo-master', loop.body.edge_id, 'reject', 1).expect(200);

    // Ranks must exist for the discipline; promotions take a date, not a period.
    await propose('demo-master', 'demo-student-b', 'teacher', {
      relation: 'promoted_by',
      started_on: undefined,
      scheme_code: 'bjj_adult',
      level_code: 'green',
    }).expect(422);
    await propose('demo-master', 'demo-student-b', 'teacher', {
      relation: 'promoted_by',
      scheme_code: 'bjj_adult',
      level_code: 'blue',
    }).expect(422);
    await propose('demo-master', 'demo-student-b', 'teacher', { started_on: '2999-01-01' }).expect(
      422,
    );
    await propose('demo-master', 'demo-master' as Person, 'teacher').expect(422);
  });

  it('takes sources from its two people only, shown to whoever sees the statement', async () => {
    const mine = await http().get('/v1/me/lineage').set(auth('demo-student')).expect(200);
    const edge = mine.body.edges.find(
      (e: { status: string; teacher: { identity_id: string } }) =>
        e.status === 'confirmed' && e.teacher.identity_id === idOf('demo-instructor'),
    );
    const id = edge.edge_id as string;
    const source = (p: string, body: Record<string, unknown>) =>
      http()
        .post(`/v1/me/lineage/edges/${id}/sources`)
        .set(auth(p))
        .send({ source_id: randomUUID(), ...body });

    const linkId = randomUUID();
    const withLink = await http()
      .post(`/v1/me/lineage/edges/${id}/sources`)
      .set(auth('demo-student'))
      .send({
        source_id: linkId,
        kind: 'link',
        url: 'https://example.org/academia/historia',
        label: 'Historia',
      })
      .expect(201);
    expect(withLink.body.trust).toBe('sourced');
    await http()
      .post(`/v1/me/lineage/edges/${id}/sources`)
      .set(auth('demo-student'))
      .send({
        source_id: linkId,
        kind: 'link',
        url: 'https://example.org/academia/historia',
        label: 'Historia',
      })
      .expect(200);
    await source('demo-instructor', {
      kind: 'citation',
      citation: 'Libro ficticio de la academia, 2020, p. 14',
    }).expect(201);
    await source('demo-student-b', { kind: 'citation', citation: 'Cualquier cosa' }).expect(404);
    await source('demo-student', { kind: 'link', url: 'http://example.org' }).expect(422);
    await source('demo-student', { kind: 'link', url: 'javascript:alert(1)' }).expect(422);
    await source('demo-student', { kind: 'citation', citation: 'ok', url: 'https://x.org' }).expect(
      422,
    );

    const seen = await http()
      .get(`/v1/lineage/${idOf('demo-student')}`)
      .set(auth('demo-other'))
      .expect(200);
    const shown = seen.body.edges.find((e: { edge_id: string }) => e.edge_id === id);
    expect(shown.sources).toHaveLength(2);
    expect(shown.my_side).toBeNull();
    expect(Object.keys(shown.sources[0]).sort()).toEqual(keysOf('LineageSource'));

    // Only whoever added a source removes it.
    await http()
      .delete(`/v1/me/lineage/edges/${id}/sources/${linkId}`)
      .set(auth('demo-instructor'))
      .expect(404);
    await http()
      .delete(`/v1/me/lineage/edges/${id}/sources/${linkId}`)
      .set(auth('demo-student'))
      .expect(204);
  });

  it('holds in the database for the runtime role, whatever the API does', async () => {
    const student = persona('demo-student');
    const outsider = persona('demo-student-b');
    const pending = await propose('demo-student', 'demo-master', 'student', {
      started_on: '2010-01-01',
    }).expect(201);

    // A third person cannot read a pending statement, nor its sources.
    const rows = await asRuntime({ accountId: outsider.accountId }, (c) =>
      c.query('SELECT id FROM lineage_edge WHERE id = $1', [pending.body.edge_id]),
    );
    expect(rows.rows).toEqual([]);
    // Nobody proposes in someone else's name.
    await expect(
      asRuntime({ accountId: outsider.accountId }, (c) =>
        c.query(
          `INSERT INTO lineage_edge (id, discipline_code, teacher_identity_id, student_identity_id,
                                     relation, proposed_by_identity, proposed_by)
           VALUES ($1, 'bjj', $2, $3, 'trained_under', $3, $4)`,
          [randomUUID(), idOf('demo-master'), idOf('demo-student'), outsider.accountId],
        ),
      ),
    ).rejects.toThrow(/row-level security|yourself/);
    // The proposer cannot confirm the other side directly.
    await expect(
      asRuntime({ accountId: student.accountId }, (c) =>
        c.query(
          `UPDATE lineage_edge SET status = 'confirmed', teacher_confirmed_at = now(),
                  version = version + 1 WHERE id = $1`,
          [pending.body.edge_id],
        ),
      ),
    ).rejects.toThrow(/other person confirms/);
    // A statement is never edited, only withdrawn.
    await expect(
      asRuntime({ accountId: student.accountId }, (c) =>
        c.query('UPDATE lineage_edge SET started_on = $2 WHERE id = $1', [
          pending.body.edge_id,
          '2011-01-01',
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    // Inside a tenant context nothing is written to the global lineage.
    await expect(
      asRuntime({ accountId: student.accountId, tenantId: data.organizations[0]!.id }, (c) =>
        c.query(
          `UPDATE lineage_profile SET display_name = 'x', version = version + 1
            WHERE identity_id = $1 RETURNING 1`,
          [idOf('demo-student')],
        ),
      ).then((r) => r.rows.length),
    ).resolves.toBe(0);
  });

  it('serializes hiding a profile with confirming one of its statements', async () => {
    /** An open runtime transaction acting as one persona; committed or rolled back by the test. */
    const open = async (p: Person) => {
      const c = new Client({ connectionString: runtimeUrl() });
      await c.connect();
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.account_id', $1, true)", [persona(p).accountId]);
      return c;
    };
    const hide = (c: Client) =>
      c.query(
        `UPDATE lineage_profile SET visible = false, updated_by = $2, updated_at = now(),
                version = version + 1 WHERE identity_id = $1`,
        [idOf('demo-student-b'), persona('demo-student-b').accountId],
      );
    const confirm = (c: Client, id: string) =>
      c.query(
        `UPDATE lineage_edge SET status = 'confirmed', teacher_confirmed_at = now(),
                version = version + 1 WHERE id = $1`,
        [id],
      );
    const settled = async (q: Promise<unknown>) => {
      const won = await Promise.race([
        q.then(
          () => 'done',
          () => 'done',
        ),
        new Promise((r) => setTimeout(() => r('waiting'), 300)),
      ]);
      return won;
    };

    // Hide first: the confirmation waits, then sees the hidden profile and fails.
    let edge = (await propose('demo-student-b', 'demo-master', 'student').expect(201)).body;
    let hider = await open('demo-student-b');
    let confirmer = await open('demo-master');
    try {
      await hide(hider);
      const pending = confirm(confirmer, edge.edge_id);
      pending.catch(() => undefined);
      expect(await settled(pending)).toBe('waiting');
      await hider.query('COMMIT');
      await expect(pending).rejects.toThrow(/visible lineage profile/);
      await confirmer.query('ROLLBACK');
    } finally {
      await hider.end();
      await confirmer.end();
    }
    await profile('demo-student-b', { visible: true }).expect(200);

    // Confirm first: the hide waits, then sees the confirmed statement and fails.
    edge = (await http().get('/v1/me/lineage').set(auth('demo-student-b')).expect(200)).body.edges
      .filter((e: { status: string }) => e.status === 'pending')
      .find(
        (e: { teacher: { identity_id: string } }) => e.teacher.identity_id === idOf('demo-master'),
      );
    hider = await open('demo-student-b');
    confirmer = await open('demo-master');
    try {
      await confirm(confirmer, edge.edge_id);
      const pending = hide(hider);
      pending.catch(() => undefined);
      expect(await settled(pending)).toBe('waiting');
      await confirmer.query('COMMIT');
      await expect(pending).rejects.toThrow(/withdraw confirmed lineage/);
      await hider.query('ROLLBACK');
    } finally {
      await hider.end();
      await confirmer.end();
    }
  });

  it('lists every live statement of a person, and only the latest closed ones', async () => {
    const mine = await http().get('/v1/me/lineage').set(auth('demo-master')).expect(200);
    const statuses = (mine.body.edges as { status: string }[]).map((e) => e.status);
    const firstClosed = statuses.findIndex((s) => s === 'rejected' || s === 'withdrawn');
    expect(firstClosed).toBeGreaterThan(0);
    expect(statuses.slice(firstClosed).every((s) => s === 'rejected' || s === 'withdrawn')).toBe(
      true,
    );
  });
});
