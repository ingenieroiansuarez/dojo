import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';

const ACADEMY_B = '0b000000-0000-4000-8000-0000000000a1';
const MINOR_A = '2a000000-0000-4000-8000-0000000000c1';
const SCOPE = 'minor_tenant_participation';

describe('E01-01 versioned consents gate tenant access to minors', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });
  const staffB = () => ({ ...auth('demo-other'), 'X-Tenant-Id': TENANT_B });
  const currentDoc = async () =>
    (
      await http()
        .get('/v1/consent-documents/current')
        .query({ scope: SCOPE })
        .set(auth('demo-guardian'))
        .expect(200)
    ).body as { document_id: string; version: number; body: string; body_sha256: string };
  const grant = (p: string, body: object) => http().post('/v1/consents').set(auth(p)).send(body);
  const staffSeesMinor = async () =>
    (
      await asRuntime({ accountId: persona('demo-other').accountId, tenantId: TENANT_B }, (c) =>
        c.query('SELECT 1 FROM martial_identity WHERE id = $1', [MINOR_A]),
      )
    ).rowCount;
  const decide = (affiliationId: string, version: number) =>
    http()
      .post(`/v1/affiliations/${affiliationId}/decision`)
      .set(staffB())
      .set('Idempotency-Key', `consent-${affiliationId}-${version}-${Date.now()}`)
      .send({ decision: 'approve', expected_version: version });

  const cleanup = () =>
    asOwner(async (c) => {
      await c.query('DELETE FROM consent WHERE tenant_id = $1 AND subject_identity_id = $2', [
        TENANT_B,
        MINOR_A,
      ]);
      await c.query('DELETE FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
        TENANT_B,
        MINOR_A,
      ]);
      await c.query('DELETE FROM academy_invitation WHERE tenant_id = $1', [TENANT_B]);
      await c.query('DELETE FROM guardian_link WHERE guardian_account_id = $1', [
        persona('demo-applicant').accountId,
      ]);
      // Test-only document versions (documents are append-only, so bypass the trigger here).
      await c.query(`SET session_replication_role = replica`);
      await c.query(
        `DELETE FROM consent WHERE document_id IN (SELECT id FROM consent_document WHERE scope = $1 AND version > 1)`,
        [SCOPE],
      );
      await c.query('DELETE FROM consent_document WHERE scope = $1 AND version > 1', [SCOPE]);
      await c.query(`SET session_replication_role = origin`);
    });

  /** The guardian asks tenant B to affiliate MINOR_A; returns the affiliation id. */
  const requestInB = async () => {
    const token = (
      await http().post(`/v1/academies/${ACADEMY_B}/invitations`).set(staffB()).send({}).expect(201)
    ).body.token;
    return (
      await http()
        .post('/v1/invitations/redeem')
        .set(auth('demo-guardian'))
        .send({ token, identity_id: MINOR_A })
        .expect(201)
    ).body.affiliation_id as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of [
      'demo-owner',
      'demo-other',
      'demo-student',
      'demo-student-b',
      'demo-guardian',
      'demo-applicant',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await app?.close();
  });

  it('publishes a synthetic, hashed document version', async () => {
    const d = await currentDoc();
    expect(d).toMatchObject({ scope: SCOPE, version: 1, is_synthetic: true, validity_days: 365 });
    expect(d.body_sha256).toBe(createHash('sha256').update(d.body).digest('hex'));
    await http()
      .get('/v1/consent-documents/current')
      .query({ scope: 'marketing' })
      .set(auth('demo-guardian'))
      .expect(422);
  });

  it('without consent the tenant neither sees nor approves the minor; with it, it does; revoking cuts access', async () => {
    const affiliationId = await requestInB();
    // Staff see that a minor asked to join, but not who.
    const row = await asRuntime(
      { accountId: persona('demo-other').accountId, tenantId: TENANT_B },
      (c) => c.query('SELECT subject_is_minor FROM affiliation WHERE id = $1', [affiliationId]),
    );
    expect(row.rows).toEqual([{ subject_is_minor: true }]);
    expect(await staffSeesMinor()).toBe(0);
    const blocked = await decide(affiliationId, 1).expect(409);
    expect(blocked.body.title).toBe('Guardian consent required');

    const doc = await currentDoc();
    const given = await grant('demo-guardian', {
      affiliation_id: affiliationId,
      document_id: doc.document_id,
    }).expect(201);
    expect(given.body).toMatchObject({
      tenant_id: TENANT_B,
      subject_identity_id: MINOR_A,
      scope: SCOPE,
      document_version: 1,
      status: 'granted',
      revoked_at: null,
    });
    const again = await grant('demo-guardian', {
      affiliation_id: affiliationId,
      document_id: doc.document_id,
    }).expect(200);
    expect(again.body.consent_id).toBe(given.body.consent_id);

    expect(await staffSeesMinor()).toBe(1);
    await decide(affiliationId, 1).expect(200);

    const mine = (await http().get('/v1/me/consents').set(auth('demo-guardian')).expect(200)).body
      .items as { consent_id: string; status: string }[];
    expect(mine).toContainEqual(
      expect.objectContaining({ consent_id: given.body.consent_id, status: 'granted' }),
    );

    const revoked = await http()
      .post(`/v1/consents/${given.body.consent_id}/revoke`)
      .set(auth('demo-guardian'))
      .expect(200);
    expect(revoked.body.status).toBe('revoked');
    expect(await staffSeesMinor()).toBe(0);
    await http()
      .post(`/v1/consents/${given.body.consent_id}/revoke`)
      .set(auth('demo-guardian'))
      .expect(404);

    const trail = await asOwner(async (c) => ({
      audit: (
        await c.query(
          `SELECT action, details FROM audit_log WHERE resource_id = $1 ORDER BY occurred_at`,
          [given.body.consent_id],
        )
      ).rows,
      events: (
        await c.query(
          `SELECT tenant_id FROM outbox WHERE event_type = 'consent.revoked' AND payload->>'consent_id' = $1`,
          [given.body.consent_id],
        )
      ).rows,
    }));
    expect(trail.audit).toEqual([
      { action: 'consent.granted', details: { scope: SCOPE, version: 1, superseded: false } },
      { action: 'consent.revoked', details: { scope: SCOPE } },
    ]);
    expect(trail.events).toEqual([{ tenant_id: TENANT_B }]);
  });

  it('only the guardian side grants: not staff, not other adults, not for adults', async () => {
    const doc = await currentDoc();
    const minorAffiliation = (
      await asOwner((c) =>
        c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
          TENANT_A,
          MINOR_A,
        ]),
      )
    ).rows[0].id;
    // Someone who is not the minor's guardian cannot even see the affiliation.
    await grant('demo-student', {
      affiliation_id: minorAffiliation,
      document_id: doc.document_id,
    }).expect(404);
    // The scope is for minors only.
    const ownAffiliation = (
      await asOwner((c) =>
        c.query('SELECT id FROM affiliation WHERE identity_id = $1 LIMIT 1', [
          persona('demo-student-b').identity!.id,
        ]),
      )
    ).rows[0].id;
    await grant('demo-student-b', {
      affiliation_id: ownAffiliation,
      document_id: doc.document_id,
    }).expect(422);
    await grant('demo-guardian', { affiliation_id: minorAffiliation }).expect(422);
    // Tenant staff can never write a consent, even in SQL.
    await expect(
      asRuntime({ accountId: persona('demo-owner').accountId, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO consent (tenant_id, subject_identity_id, document_id, granted_by) VALUES ($1, $2, $3, $4)`,
          [TENANT_A, MINOR_A, doc.document_id, persona('demo-owner').accountId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // Nor fake its expiry or re-grant a revoked one.
    await expect(
      asOwner((c) =>
        c.query(
          `UPDATE consent SET expires_at = expires_at + interval '10 years' WHERE subject_identity_id = $1`,
          [MINOR_A],
        ),
      ),
    ).rejects.toThrow(/immutable/);
  });

  it('a new document version must be accepted explicitly and supersedes the old grant', async () => {
    const affiliationId =
      (
        await asOwner((c) =>
          c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
            TENANT_B,
            MINOR_A,
          ]),
        )
      ).rows[0]?.id ?? (await requestInB());
    const v1 = await currentDoc();
    const first = await grant('demo-guardian', {
      affiliation_id: affiliationId,
      document_id: v1.document_id,
    }).expect(201);
    await asOwner((c) =>
      c.query(
        `INSERT INTO consent_document (scope, version, title, body, body_sha256, validity)
         VALUES ($1, 2, 'v2 de prueba', 'Texto ficticio v2', encode(digest('Texto ficticio v2', 'sha256'), 'hex'),
                 interval '30 days')`,
        [SCOPE],
      ),
    );
    const v2 = await currentDoc();
    expect(v2.version).toBe(2);
    const stale = await grant('demo-guardian', {
      affiliation_id: affiliationId,
      document_id: v1.document_id,
    }).expect(409);
    expect(stale.body.title).toBe('Outdated document version');
    const second = await grant('demo-guardian', {
      affiliation_id: affiliationId,
      document_id: v2.document_id,
    }).expect(201);
    expect(second.body.document_version).toBe(2);
    const rows = await asOwner((c) =>
      c.query(`SELECT id, status, end_reason FROM consent WHERE id = ANY($1) ORDER BY granted_at`, [
        [first.body.consent_id, second.body.consent_id],
      ]),
    );
    expect(rows.rows).toEqual([
      { id: first.body.consent_id, status: 'revoked', end_reason: 'superseded' },
      { id: second.body.consent_id, status: 'granted', end_reason: null },
    ]);
    // Documents themselves can never be rewritten.
    await expect(
      asOwner((c) => c.query(`UPDATE consent_document SET body = 'otro' WHERE version = 1`)),
    ).rejects.toThrow(/append-only/);
  });

  describe('a consent dies with the guardian link that backed it', () => {
    /** Tenant A staff verify demo-applicant as a second guardian of MINOR_A. */
    const secondGuardian = async () => {
      const { code, link_id } = (
        await http()
          .post('/v1/guardian-links')
          .set({ ...auth('demo-owner'), 'X-Tenant-Id': TENANT_A })
          .send({ minor_identity_id: MINOR_A })
          .expect(201)
      ).body;
      await http()
        .post('/v1/guardian-links/claim')
        .set(auth('demo-applicant'))
        .send({ code })
        .expect(200);
      return link_id as string;
    };
    const affiliationInB = async () =>
      (
        await asOwner((c) =>
          c.query('SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2', [
            TENANT_B,
            MINOR_A,
          ]),
        )
      ).rows[0]?.id ?? (await requestInB());

    it('staff of the issuing tenant revoke the guardian: the consent to another tenant stops counting', async () => {
      const linkId = await secondGuardian();
      const affiliationId = await affiliationInB();
      const doc = await currentDoc();
      const given = await grant('demo-applicant', {
        affiliation_id: affiliationId,
        document_id: doc.document_id,
      });
      expect([200, 201]).toContain(given.status);
      // Make sure the applicant's consent is the active one for tenant B.
      const active = await asOwner((c) =>
        c.query(
          `SELECT granted_by FROM consent WHERE tenant_id = $1 AND subject_identity_id = $2 AND status = 'granted'`,
          [TENANT_B, MINOR_A],
        ),
      );
      expect(active.rows).toEqual([{ granted_by: persona('demo-applicant').accountId }]);
      expect(await staffSeesMinor()).toBe(1);

      await http()
        .post(`/v1/guardian-links/${linkId}/staff-revoke`)
        .set({ ...auth('demo-owner'), 'X-Tenant-Id': TENANT_A })
        .send({ reason: 'verification_error' })
        .expect(200);
      expect(await staffSeesMinor()).toBe(0);

      // The remaining verified guardian can grant again; the dangling grant is superseded.
      await grant('demo-guardian', {
        affiliation_id: affiliationId,
        document_id: doc.document_id,
      }).expect(201);
      expect(await staffSeesMinor()).toBe(1);
    });

    it('a guardian who withdraws ends their consents in the same transaction', async () => {
      const linkId = await secondGuardian();
      const affiliationId = await affiliationInB();
      const doc = await currentDoc();
      const given = await grant('demo-applicant', {
        affiliation_id: affiliationId,
        document_id: doc.document_id,
      }).expect(201);
      expect(await staffSeesMinor()).toBe(1);

      await http()
        .post(`/v1/guardian-links/${linkId}/revoke`)
        .set(auth('demo-applicant'))
        .expect(200);
      expect(await staffSeesMinor()).toBe(0);
      const after = await asOwner(async (c) => ({
        consent: (
          await c.query('SELECT status, end_reason FROM consent WHERE id = $1', [
            given.body.consent_id,
          ])
        ).rows,
        events: (
          await c.query(
            `SELECT 1 FROM outbox WHERE event_type = 'consent.revoked' AND payload->>'consent_id' = $1`,
            [given.body.consent_id],
          )
        ).rowCount,
      }));
      expect(after).toEqual({
        consent: [{ status: 'revoked', end_reason: 'guardian_removed' }],
        events: 1,
      });
    });

    it('the backing link is set by the database and is immutable', async () => {
      await expect(
        asOwner((c) =>
          c.query(`UPDATE consent SET guardian_link_id = NULL WHERE subject_identity_id = $1`, [
            MINOR_A,
          ]),
        ),
      ).rejects.toThrow(/immutable/);
    });
  });
});
