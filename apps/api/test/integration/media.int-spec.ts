import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import data from '../../src/demo/demo-data.json';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const keysOf = (name: string) => Object.keys(openapi.components.schemas[name].properties).sort();
const MINOR_A = data.managedIdentities[0]!.id;

/** A tiny synthetic JPEG whose EXIF carries a fake GPS position and a device comment. */
const seg = (marker: number, payload: string | Buffer) => {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'latin1') : payload;
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};
const jpeg = (tag = 'a') =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, 'JFIF\0\x01\x01'),
    seg(0xe1, 'Exif\0\0GPSLatitude 4.6097N'),
    seg(0xfe, 'shot on Phone X'),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from(`pixels-${tag}`, 'latin1'),
    Buffer.from([0xff, 0xd9]),
  ]);
const png = () =>
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44]);
const voice = () => Buffer.from('OggS\0\x02synthetic-voice', 'latin1');

describe('E02-03 diary media: photos, voice and short video (D03-07)', () => {
  let app: INestApplication;
  const storageDir = mkdtempSync(join(tmpdir(), 'mas-media-'));
  const tokens: Record<string, string> = {};
  const entries: string[] = [];
  let studentAf: string;
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staff = (p: string, tenant = TENANT_A) => ({ ...auth(p), 'X-Tenant-Id': tenant });
  const today = new Date().toISOString().slice(0, 10);
  const files = (identityId: string) => {
    const dir = join(storageDir, 'subjects', identityId, 'journal-media');
    return existsSync(dir) ? readdirSync(dir) : [];
  };

  const entry = async (p: string, over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    entries.push(id);
    await http()
      .post('/v1/me/journal')
      .set(auth(p))
      .send({
        entry_id: id,
        kind: 'sparring',
        modality: 'gi',
        occurred_on: today,
        rounds: [{ minutes: 5, result: 'flow' }],
        ...over,
      })
      .expect(201);
    return id;
  };
  const upload = (p: string, entryId: string, type: string, body: Buffer, mediaId = randomUUID()) =>
    http()
      .put(`/v1/me/journal/${entryId}/media/${mediaId}`)
      .set({ ...auth(p), 'Content-Type': type })
      .send(body);
  const binary = (r: request.Test) =>
    r.buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  beforeAll(async () => {
    app = await createTestApp(undefined, { STORAGE_DIR: storageDir });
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
    studentAf = (
      await asOwner((c) =>
        c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
          TENANT_A,
          persona('demo-student').identity!.id,
        ]),
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await asOwner((c) => c.query('DELETE FROM journal_entry WHERE id = ANY($1)', [entries]));
    await app?.close();
  });

  it('a photo is stored without metadata, only if it really is the type it claims', async () => {
    const student = persona('demo-student').identity!.id;
    const id = await entry('demo-student', { kind: 'diary', rounds: [], notes: 'Con foto' });
    const mediaId = randomUUID();
    const original = jpeg();
    const created = await upload('demo-student', id, 'image/jpeg', original, mediaId).expect(201);
    expect(created.body).toMatchObject({ media_id: mediaId, entry_id: id, kind: 'photo' });
    expect(created.body.byte_size).toBeLessThan(original.length);
    expect(Object.keys(created.body).sort()).toEqual(keysOf('JournalMedia'));

    const got = await binary(
      http().get(`/v1/me/journal/${id}/media/${mediaId}`).set(auth('demo-student')),
    ).expect(200);
    expect(got.headers['content-type']).toBe('image/jpeg');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['content-security-policy']).toContain('sandbox');
    expect(got.headers['cache-control']).toContain('no-store');
    const stored = got.body as Buffer;
    expect(stored.length).toBe(created.body.byte_size);
    expect(stored.toString('latin1')).not.toMatch(/Exif|GPS|Phone X/);
    expect(stored.toString('latin1')).toContain('pixels-a');
    // Bytes live in the person's own space, named by the server, never by the client.
    expect(files(student)).toHaveLength(1);

    // Retrying the same upload answers with what is stored; another file under that id conflicts.
    await upload('demo-student', id, 'image/jpeg', original, mediaId).expect(200);
    await upload('demo-student', id, 'image/jpeg', jpeg('b'), mediaId).expect(409);
    expect(files(student)).toHaveLength(1);

    // Real type checks: a PNG named JPEG, a script named PNG, HTML and SVG, empty, too large.
    await upload('demo-student', id, 'image/jpeg', png()).expect(422);
    await upload('demo-student', id, 'image/png', Buffer.from('<script>alert(1)</script>')).expect(
      422,
    );
    await upload('demo-student', id, 'text/html', Buffer.from('<html>')).expect(415);
    // Inherited names are not types: they are refused before any byte is read.
    for (const type of ['constructor', '__proto__', 'toString'])
      await upload('demo-student', id, type, Buffer.alloc(1024)).expect(415);
    await upload('demo-student', id, 'image/svg+xml', Buffer.from('<svg/>')).expect(415);
    await upload('demo-student', id, 'image/jpeg', Buffer.alloc(0)).expect(422);
    await upload(
      'demo-student',
      id,
      'image/jpeg',
      Buffer.concat([original, Buffer.alloc(5 * 1024 * 1024)]),
    ).expect(413);
    await upload('demo-student', id, 'audio/ogg', voice()).expect(201);

    const listed = (await http().get('/v1/me/journal').set(auth('demo-student')).expect(200)).body
      .items as { entry_id: string; media: { kind: string }[] }[];
    const mine = listed.find((e) => e.entry_id === id)!;
    expect(mine.media.map((m) => m.kind)).toEqual(['photo', 'voice']);
    expect(Object.keys(mine).sort()).toEqual(keysOf('JournalEntry'));
    expect(files(student)).toHaveLength(2);

    // Deleting a medium, then the entry, removes the bytes too.
    await http()
      .delete(`/v1/me/journal/${id}/media/${mediaId}`)
      .set(auth('demo-student'))
      .expect(204);
    await http().get(`/v1/me/journal/${id}/media/${mediaId}`).set(auth('demo-student')).expect(404);
    expect(files(student)).toHaveLength(1);
    await http().delete(`/v1/me/journal/${id}`).set(auth('demo-student')).expect(204);
    expect(files(student)).toHaveLength(0);
  });

  it('private by default; the academy sees media only while the entry is shared with it', async () => {
    const id = await entry('demo-student');
    const mediaId = randomUUID();
    await upload('demo-student', id, 'image/jpeg', jpeg(), mediaId).expect(201);
    const staffGet = (p: string, tenant = TENANT_A) =>
      http().get(`/v1/journal/${id}/media/${mediaId}`).set(staff(p, tenant));

    // Nobody else reaches it: not the academy before sharing, not other people, not by SQL.
    await staffGet('demo-instructor').expect(404);
    for (const p of ['demo-guardian', 'demo-other', 'demo-instructor'])
      await http().get(`/v1/me/journal/${id}/media/${mediaId}`).set(auth(p)).expect(404);
    await upload('demo-other', id, 'image/jpeg', jpeg()).expect(404);
    await http()
      .delete(`/v1/me/journal/${id}/media/${mediaId}`)
      .set(auth('demo-other'))
      .expect(404);
    const seen = await asRuntime(
      { accountId: persona('demo-instructor').accountId, tenantId: TENANT_A },
      (c) => c.query('SELECT 1 FROM journal_media WHERE id = $1', [mediaId]),
    );
    expect(seen.rowCount).toBe(0);

    await http()
      .post(`/v1/me/journal/${id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    const got = await binary(staffGet('demo-instructor')).expect(200);
    expect((got.body as Buffer).toString('latin1')).toContain('pixels-a');
    const shared = await http()
      .get(`/v1/students/${studentAf}/journal`)
      .set(staff('demo-instructor'))
      .expect(200);
    expect(
      shared.body.items.find((e: { entry_id: string }) => e.entry_id === id).media,
    ).toHaveLength(1);
    // Other academies, non-teaching roles and the student acting as staff do not.
    await staffGet('demo-other', TENANT_B).expect(404);
    await staffGet('demo-alumni').expect(403);
    await staffGet('demo-student').expect(403);
    // Staff only read: there is no staff upload or delete route.
    await http()
      .put(`/v1/journal/${id}/media/${randomUUID()}`)
      .set({ ...staff('demo-instructor'), 'Content-Type': 'image/jpeg' })
      .send(jpeg())
      .expect(404);

    // Revoking the share cuts access at once.
    await http()
      .delete(`/v1/me/journal/${id}/shares/${studentAf}`)
      .set(auth('demo-student'))
      .expect(204);
    await staffGet('demo-instructor').expect(404);
  });

  it('media are part of what a validation covers; limits hold even by SQL', async () => {
    const student = persona('demo-student');
    const id = await entry('demo-student');
    await http()
      .post(`/v1/me/journal/${id}/shares`)
      .set(auth('demo-student'))
      .send({ affiliation_id: studentAf })
      .expect(201);
    await http()
      .post(`/v1/journal/${id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 1 })
      .expect(201);
    // Adding a medium is an edit: the validated version is no longer the current one.
    await upload(
      'demo-student',
      id,
      'video/mp4',
      Buffer.from('\0\0\0\x18ftypisom' + '\0'.repeat(16), 'latin1'),
    ).expect(201);
    const after = (
      await http().get('/v1/me/journal').set(auth('demo-student')).expect(200)
    ).body.items.find((e: { entry_id: string }) => e.entry_id === id);
    expect(after).toMatchObject({ version: 2, provenance: 'self', validated_by: [] });

    // Validate the new version, then try to slip media in or out behind it.
    await http()
      .post(`/v1/journal/${id}/validation`)
      .set(staff('demo-instructor'))
      .send({ expected_version: 2 })
      .expect(201);
    const asStudent = { accountId: student.accountId };
    const sql = (key: string, mediaId = randomUUID(), identity = student.identity!.id) =>
      asRuntime(asStudent, (c) =>
        c.query(
          `INSERT INTO journal_media (id, entry_id, identity_id, kind, content_type, byte_size,
                                      sha256, storage_key, created_by)
           VALUES ($1, $2, $3, 'photo', 'image/jpeg', 10, $4, $5, $6)`,
          [mediaId, id, identity, 'a'.repeat(64), key, student.accountId],
        ),
      );
    const ownKey = () => `subjects/${student.identity!.id}/journal-media/${randomUUID()}`;
    await expect(sql(ownKey())).rejects.toThrow(/new entry version/);
    await expect(
      asRuntime(asStudent, (c) => c.query('DELETE FROM journal_media WHERE entry_id = $1', [id])),
    ).rejects.toThrow(/new entry version/);
    // Keys must point into the owner's own space; staff cannot write media at all.
    await asOwner((c) => c.query('DELETE FROM journal_validation WHERE entry_id = $1', [id]));
    await expect(sql(`subjects/${MINOR_A}/journal-media/${randomUUID()}`)).rejects.toThrow(
      /check constraint/,
    );
    await expect(sql(`tenants/${TENANT_A}/journal-media/${randomUUID()}`)).rejects.toThrow(
      /check constraint/,
    );
    await expect(
      asRuntime({ accountId: persona('demo-instructor').accountId, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO journal_media (id, entry_id, identity_id, kind, content_type, byte_size,
                                        sha256, storage_key, created_by)
             VALUES ($1, $2, $3, 'photo', 'image/jpeg', 10, $4, $5, $6)`,
          [
            randomUUID(),
            id,
            student.identity!.id,
            'a'.repeat(64),
            ownKey(),
            persona('demo-instructor').accountId,
          ],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // At most 6 per entry.
    for (let i = 0; i < 5; i++) await upload('demo-student', id, 'audio/ogg', voice()).expect(201);
    await upload('demo-student', id, 'audio/ogg', voice()).expect(422);
  });

  it('one upload at a time per person, so the quota holds across entries', async () => {
    const student = persona('demo-student');
    const [a, b] = [await entry('demo-student'), await entry('demo-student')];
    const insert = (entryId: string) =>
      `INSERT INTO journal_media (id, entry_id, identity_id, kind, content_type, byte_size, sha256,
                                  storage_key, created_by)
       VALUES ('${randomUUID()}', '${entryId}', '${student.identity!.id}', 'photo', 'image/jpeg', 10,
               '${'b'.repeat(64)}',
               'subjects/${student.identity!.id}/journal-media/${randomUUID()}',
               '${student.accountId}')`;
    await asRuntime({ accountId: student.accountId }, async (holder) => {
      await holder.query(insert(a));
      await expect(
        asRuntime({ accountId: student.accountId }, (c) =>
          c.query("SET LOCAL lock_timeout = '200ms'").then(() => c.query(insert(b))),
        ),
      ).rejects.toThrow(/lock timeout/);
      // Another person is not held up.
      const guardian = persona('demo-guardian');
      const minorEntry = await entry('demo-guardian', {
        identity_id: MINOR_A,
        kind: 'diary',
        rounds: [],
        notes: 'x',
      });
      await asRuntime({ accountId: guardian.accountId }, (c) =>
        c.query("SET LOCAL lock_timeout = '200ms'").then(() =>
          c.query(
            `INSERT INTO journal_media (id, entry_id, identity_id, kind, content_type, byte_size,
                                        sha256, storage_key, created_by)
             VALUES ($1, $2, $3, 'photo', 'image/jpeg', 10, $4, $5, $6)`,
            [
              randomUUID(),
              minorEntry,
              MINOR_A,
              'c'.repeat(64),
              `subjects/${MINOR_A}/journal-media/${randomUUID()}`,
              guardian.accountId,
            ],
          ),
        ),
      );
    });
  });

  it('minors: the guardian keeps the media, in the minor’s own space', async () => {
    const id = await entry('demo-guardian', {
      identity_id: MINOR_A,
      kind: 'diary',
      rounds: [],
      notes: 'Clase',
    });
    const mediaId = randomUUID();
    await upload('demo-guardian', id, 'image/jpeg', jpeg(), mediaId).expect(201);
    expect(files(MINOR_A)).toHaveLength(1);
    await http()
      .get(`/v1/me/journal/${id}/media/${mediaId}`)
      .set(auth('demo-guardian'))
      .expect(200);
    for (const p of ['demo-student', 'demo-instructor', 'demo-other'])
      await http().get(`/v1/me/journal/${id}/media/${mediaId}`).set(auth(p)).expect(404);
    await http()
      .get(`/v1/journal/${id}/media/${mediaId}`)
      .set(staff('demo-instructor'))
      .expect(404);
    await http().delete(`/v1/me/journal/${id}`).set(auth('demo-guardian')).expect(204);
    expect(files(MINOR_A)).toHaveLength(0);
  });

  it('the feature flag turns the routes off', async () => {
    const off = await createTestApp(undefined, { JOURNAL_MEDIA: 'off' });
    try {
      const token = (
        await request(off.getHttpServer())
          .post('/v1/auth/demo-login')
          .send({ persona: 'demo-student' })
          .expect(200)
      ).body.access_token;
      await request(off.getHttpServer())
        .put(`/v1/me/journal/${randomUUID()}/media/${randomUUID()}`)
        .set({ Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg' })
        .send(jpeg())
        .expect(404);
    } finally {
      await off.close();
    }
  });
});
