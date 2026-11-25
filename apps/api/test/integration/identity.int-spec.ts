import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { TokenService } from '../../src/auth/token.service';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';

const ACADEMY_A = '0a000000-0000-4000-8000-0000000000a1';
const ACADEMY_B = '0b000000-0000-4000-8000-0000000000a1';
const MINOR_A = '2a000000-0000-4000-8000-0000000000c1';
// Test-only extra identities, removed in afterAll.
const NEWCOMER_IDENTITY = '2b000000-0000-4000-8000-0000000000e1';
const MINOR_ACCOUNT = '1b000000-0000-4000-8000-0000000000e2';
const MINOR_WITH_ACCOUNT = '2b000000-0000-4000-8000-0000000000e2';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('E01-01 invitations, affiliation requests and guardian links', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const auth = (p: string) => ({ Authorization: `Bearer ${tokens[p]}` });

  const invite = async (p: string, tenant: string, academy: string, body: object = {}) =>
    http()
      .post(`/v1/academies/${academy}/invitations`)
      .set(auth(p))
      .set('X-Tenant-Id', tenant)
      .send(body);
  const redeem = (p: string, body: object) =>
    http().post('/v1/invitations/redeem').set(auth(p)).send(body);
  const myAffiliations = async (p: string) =>
    (await http().get('/v1/me/affiliations').set(auth(p)).expect(200)).body.items as {
      affiliation_id: string;
      academy_id: string;
      identity_id: string;
      managed: boolean;
      status: string;
    }[];

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of [
      'demo-owner',
      'demo-other',
      'demo-student',
      'demo-student-b',
      'demo-guardian',
      'demo-applicant',
      'demo-instructor',
    ])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
    await asOwner(async (c) => {
      // demo-other (owner B) gets an adult identity; a minor gets their own login account.
      await c.query(
        `INSERT INTO martial_identity (id, account_id, display_name) VALUES ($1, $2, 'Nuevo ficticio')`,
        [NEWCOMER_IDENTITY, persona('demo-other').accountId],
      );
      await c.query(
        `INSERT INTO account (id, display_name, is_demo) VALUES ($1, 'Menor con cuenta', true)`,
        [MINOR_ACCOUNT],
      );
      await c.query(
        `INSERT INTO martial_identity (id, account_id, display_name, is_minor) VALUES ($1, $2, 'Menor con cuenta', true)`,
        [MINOR_WITH_ACCOUNT, MINOR_ACCOUNT],
      );
    });
  });

  afterAll(async () => {
    await asOwner(async (c) => {
      const ids = [NEWCOMER_IDENTITY, MINOR_WITH_ACCOUNT, persona('demo-student-b').identity!.id];
      await c.query(
        `DELETE FROM affiliation WHERE identity_id = ANY($1) AND status = 'requested'
            OR (identity_id = $2 AND tenant_id = $3)`,
        [ids, MINOR_A, TENANT_B],
      );
      await c.query(`DELETE FROM affiliation WHERE identity_id = ANY($1)`, [
        [NEWCOMER_IDENTITY, MINOR_WITH_ACCOUNT],
      ]);
      await c.query(
        `DELETE FROM guardian_link WHERE created_by <> $1 OR guardian_account_id IS DISTINCT FROM $2`,
        [persona('demo-owner').accountId, persona('demo-guardian').accountId],
      );
      await c.query('DELETE FROM academy_invitation');
      await c.query('DELETE FROM martial_identity WHERE id = ANY($1)', [
        [NEWCOMER_IDENTITY, MINOR_WITH_ACCOUNT],
      ]);
      await c.query('DELETE FROM account WHERE id = $1', [MINOR_ACCOUNT]);
    });
    await app?.close();
  });

  describe('invitations', () => {
    it('staff create a one-time token; only its hash is stored and audited without the secret', async () => {
      const res = await invite('demo-owner', TENANT_A, ACADEMY_A, {
        max_uses: 2,
        expires_in_hours: 24,
      });
      expect(res.status).toBe(201);
      expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const stored = await asOwner((c) =>
        c.query('SELECT token_hash, max_uses FROM academy_invitation WHERE id = $1', [
          res.body.invitation_id,
        ]),
      );
      expect(stored.rows[0]).toEqual({ token_hash: sha(res.body.token), max_uses: 2 });
      const audit = await asOwner((c) =>
        c.query(`SELECT details::text AS d FROM audit_log WHERE resource_id = $1`, [
          res.body.invitation_id,
        ]),
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].d).not.toContain(res.body.token);
    });

    it('students may not invite; another tenant academy is 404; bodies are strict', async () => {
      expect((await invite('demo-student', TENANT_A, ACADEMY_A)).status).toBe(403);
      expect((await invite('demo-owner', TENANT_A, ACADEMY_B)).status).toBe(404);
      expect((await invite('demo-owner', TENANT_A, ACADEMY_A, { max_uses: 0 })).status).toBe(422);
      expect((await invite('demo-owner', TENANT_A, ACADEMY_A, { role: 'owner' })).status).toBe(422);
    });
  });

  describe('redeeming', () => {
    it('an adult from another tenant requests affiliation (multi-academy) idempotently', async () => {
      const token = (await invite('demo-owner', TENANT_A, ACADEMY_A, { max_uses: 1 })).body.token;
      const first = await redeem('demo-student-b', { token }).expect(201);
      expect(first.body).toMatchObject({
        academy_id: ACADEMY_A,
        academy_name: 'Academia demo A',
        status: 'requested',
      });
      const again = await redeem('demo-student-b', { token }).expect(200);
      expect(again.body.affiliation_id).toBe(first.body.affiliation_id);
      // The repeat did not consume the single use: someone else still cannot use it either way.
      const uses = await asOwner((c) =>
        c.query('SELECT uses FROM academy_invitation WHERE token_hash = $1', [sha(token)]),
      );
      expect(uses.rows[0].uses).toBe(1);
      await redeem('demo-other', { token }).expect(404);

      // Passport view lists both academies; the home tenant owner cannot see the new request.
      const mine = await myAffiliations('demo-student-b');
      expect(mine.map((a) => [a.academy_id, a.status]).sort()).toEqual(
        [
          [ACADEMY_A, 'requested'],
          [ACADEMY_B, 'approved'],
        ].sort(),
      );
      const ownerB = await asRuntime(
        { accountId: persona('demo-other').accountId, tenantId: TENANT_B },
        (c) => c.query('SELECT 1 FROM affiliation WHERE id = $1', [first.body.affiliation_id]),
      );
      expect(ownerB.rowCount).toBe(0);
    });

    it('concurrent redeems of a single-use token by the same identity: one 201, one 200', async () => {
      const token = (await invite('demo-owner', TENANT_A, ACADEMY_A, { max_uses: 1 })).body.token;
      const results = await Promise.all([
        redeem('demo-other', { token }),
        redeem('demo-other', { token }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
      expect(results[0]!.body.affiliation_id).toBe(results[1]!.body.affiliation_id);
      const uses = await asOwner((c) =>
        c.query('SELECT uses FROM academy_invitation WHERE token_hash = $1', [sha(token)]),
      );
      expect(uses.rows[0].uses).toBe(1);
      await asOwner((c) =>
        c.query('DELETE FROM affiliation WHERE id = $1', [results[0]!.body.affiliation_id]),
      );
    });

    it('the request enters the normal approval flow of the inviting tenant', async () => {
      const token = (await invite('demo-owner', TENANT_A, ACADEMY_A)).body.token;
      const req = await redeem('demo-other', { token }).expect(201);
      await http()
        .post(`/v1/affiliations/${req.body.affiliation_id}/decision`)
        .set(auth('demo-owner'))
        .set('X-Tenant-Id', TENANT_A)
        .set('Idempotency-Key', `newcomer-${Date.now()}`)
        .send({ decision: 'approve', expected_version: 1 })
        .expect(200);
      const mine = await myAffiliations('demo-other');
      expect(mine.find((a) => a.affiliation_id === req.body.affiliation_id)?.status).toBe(
        'approved',
      );
    });

    it('unknown, malformed, revoked and expired tokens all answer the same 404', async () => {
      const revoked = (await invite('demo-owner', TENANT_A, ACADEMY_A)).body.token;
      await asOwner((c) =>
        c.query('UPDATE academy_invitation SET revoked_at = now() WHERE token_hash = $1', [
          sha(revoked),
        ]),
      );
      const expired = 'e'.repeat(43);
      await asOwner((c) =>
        c.query(
          `INSERT INTO academy_invitation (tenant_id, academy_id, token_hash, created_by, max_uses, created_at, expires_at)
           VALUES ($1, $2, $3, $4, 5, now() - interval '2 hours', now() - interval '1 hour')`,
          [TENANT_A, ACADEMY_A, sha(expired), persona('demo-owner').accountId],
        ),
      );
      const titles = new Set<string>();
      for (const token of ['A'.repeat(43), 'short', 42, revoked, expired]) {
        const r = await redeem('demo-other', { token }).expect(404);
        titles.add(r.body.title);
      }
      expect([...titles]).toEqual(['Invitation not valid']);
    });

    it('an account without its own adult identity cannot request; nor for someone else', async () => {
      const token = (await invite('demo-owner', TENANT_A, ACADEMY_A, { max_uses: 5 })).body.token;
      await redeem('demo-guardian', { token }).expect(403); // guardian has no identity of their own
      await redeem('demo-student', {
        token,
        identity_id: persona('demo-student-b').identity!.id,
      }).expect(403);
      await redeem('demo-student', { token, identity_id: MINOR_A }).expect(403);
      // A minor with their own login is still requested by a verified guardian, never by themselves.
      const r = await asRuntime({ accountId: MINOR_ACCOUNT }, (c) =>
        c.query('SELECT app.may_act_for($1) AS ok', [MINOR_WITH_ACCOUNT]),
      );
      expect(r.rows[0].ok).toBe(false);
    });

    it('a verified guardian requests for their minor; the minor shows as managed', async () => {
      const token = (await invite('demo-other', TENANT_B, ACADEMY_B)).body.token;
      const r = await redeem('demo-guardian', { token, identity_id: MINOR_A }).expect(201);
      expect(r.body).toMatchObject({
        identity_id: MINOR_A,
        academy_id: ACADEMY_B,
        status: 'requested',
      });
      const mine = await myAffiliations('demo-guardian');
      expect(mine.every((a) => a.managed && a.identity_id === MINOR_A)).toBe(true);
      expect(mine.map((a) => a.academy_id).sort()).toEqual([ACADEMY_A, ACADEMY_B].sort());
      const audit = await asOwner((c) =>
        c.query(`SELECT details FROM audit_log WHERE resource_id = $1`, [r.body.affiliation_id]),
      );
      expect(audit.rows[0].details).toEqual({ on_behalf_of_minor: true });
    });
  });

  describe('guardian links', () => {
    const createLink = (p: string, tenant: string, minor: string) =>
      http()
        .post('/v1/guardian-links')
        .set(auth(p))
        .set('X-Tenant-Id', tenant)
        .send({ minor_identity_id: minor });

    it('staff create a code only for minors approved in their tenant', async () => {
      await createLink('demo-owner', TENANT_A, persona('demo-student').identity!.id).expect(404); // adult
      await createLink('demo-other', TENANT_B, MINOR_A).expect(404); // minor of another tenant (B request not approved)
      await createLink('demo-student', TENANT_A, MINOR_A).expect(403);
      await createLink('demo-owner', TENANT_A, MINOR_A).expect(201);
    });

    it('claim verifies the adult account once; revoke removes all access to the minor', async () => {
      const { code, link_id } = (await createLink('demo-instructor', TENANT_A, MINOR_A).expect(201))
        .body;
      const before = await myAffiliations('demo-applicant');
      expect(before.some((a) => a.identity_id === MINOR_A)).toBe(false);

      const claimed = await http()
        .post('/v1/guardian-links/claim')
        .set(auth('demo-applicant'))
        .send({ code })
        .expect(200);
      expect(claimed.body).toMatchObject({
        link_id,
        minor_identity_id: MINOR_A,
        status: 'verified',
      });
      await http()
        .post('/v1/guardian-links/claim')
        .set(auth('demo-student'))
        .send({ code })
        .expect(404);
      expect(
        (await myAffiliations('demo-applicant')).some(
          (a) => a.identity_id === MINOR_A && a.managed,
        ),
      ).toBe(true);

      // Only that guardian can revoke it.
      await http()
        .post(`/v1/guardian-links/${link_id}/revoke`)
        .set(auth('demo-student'))
        .expect(404);
      await http()
        .post(`/v1/guardian-links/${link_id}/revoke`)
        .set(auth('demo-applicant'))
        .expect(200);
      expect((await myAffiliations('demo-applicant')).some((a) => a.identity_id === MINOR_A)).toBe(
        false,
      );
      const identity = await asRuntime({ accountId: persona('demo-applicant').accountId }, (c) =>
        c.query('SELECT 1 FROM martial_identity WHERE id = $1', [MINOR_A]),
      );
      expect(identity.rowCount).toBe(0);
      await http()
        .post('/v1/guardian-links/claim')
        .set(auth('demo-applicant'))
        .send({ code })
        .expect(404);
    });

    it('a minor cannot claim themselves as guardian', async () => {
      // Make the account-holding minor an approved member of tenant A for this check.
      await asOwner((c) =>
        c.query(
          `INSERT INTO affiliation (tenant_id, academy_id, identity_id, status) VALUES ($1, $2, $3, 'approved')`,
          [TENANT_A, ACADEMY_A, MINOR_WITH_ACCOUNT],
        ),
      );
      const { code } = (await createLink('demo-owner', TENANT_A, MINOR_WITH_ACCOUNT).expect(201))
        .body;
      const minorToken = (await app.get(TokenService).issueDemoToken(MINOR_ACCOUNT)).token;
      const r = await http()
        .post('/v1/guardian-links/claim')
        .set('Authorization', `Bearer ${minorToken}`)
        .send({ code })
        .expect(403);
      expect(r.body.title).toBe('A minor cannot be a guardian');
      const link = await asOwner((c) =>
        c.query('SELECT status FROM guardian_link WHERE code_hash = $1', [sha(code)]),
      );
      expect(link.rows[0].status).toBe('pending');
    });

    it('a minor cannot become guardian of another minor, through the API or directly in SQL', async () => {
      const { code } = (await createLink('demo-owner', TENANT_A, MINOR_A).expect(201)).body;
      const minorToken = (await app.get(TokenService).issueDemoToken(MINOR_ACCOUNT)).token;
      const r = await http()
        .post('/v1/guardian-links/claim')
        .set('Authorization', `Bearer ${minorToken}`)
        .send({ code })
        .expect(403);
      expect(r.body.title).toBe('A minor cannot be a guardian');
      // RLS refuses the same claim even if the API check were bypassed.
      await expect(
        asRuntime({ accountId: MINOR_ACCOUNT }, async (c) => {
          await c.query(`SELECT set_config('app.secret_hash', $1, true)`, [sha(code)]);
          await c.query(
            `UPDATE guardian_link SET guardian_account_id = $1, status = 'verified', verified_at = now()
              WHERE code_hash = $2`,
            [MINOR_ACCOUNT, sha(code)],
          );
        }),
      ).rejects.toThrow(/row-level security/);
      const link = await asOwner((c) =>
        c.query('SELECT status, guardian_account_id FROM guardian_link WHERE code_hash = $1', [
          sha(code),
        ]),
      );
      expect(link.rows[0]).toEqual({ status: 'pending', guardian_account_id: null });
    });
  });

  describe('staff revocation of guardian links', () => {
    const staff = (p: string, tenant: string) => ({ ...auth(p), 'X-Tenant-Id': tenant });

    it('tenant staff list and revoke a link with a coded reason; the guardian loses access at once', async () => {
      const { code, link_id } = (
        await http()
          .post('/v1/guardian-links')
          .set(staff('demo-owner', TENANT_A))
          .send({ minor_identity_id: MINOR_A })
          .expect(201)
      ).body;
      await http()
        .post('/v1/guardian-links/claim')
        .set(auth('demo-applicant'))
        .send({ code })
        .expect(200);
      expect((await myAffiliations('demo-applicant')).some((a) => a.identity_id === MINOR_A)).toBe(
        true,
      );

      const list = await http()
        .get('/v1/guardian-links')
        .query({ minor_identity_id: MINOR_A })
        .set(staff('demo-owner', TENANT_A))
        .expect(200);
      expect(list.body.items).toContainEqual(
        expect.objectContaining({ link_id, status: 'verified', revoked_at: null }),
      );

      const revoke = (p: string, tenant: string, body: object) =>
        http().post(`/v1/guardian-links/${link_id}/staff-revoke`).set(staff(p, tenant)).send(body);
      await revoke('demo-student', TENANT_A, { reason: 'other' }).expect(403); // not staff
      await revoke('demo-other', TENANT_B, { reason: 'other' }).expect(404); // other tenant
      await revoke('demo-owner', TENANT_A, { reason: 'because I said so' }).expect(422);
      await revoke('demo-owner', TENANT_A, { reason: 'other', note: 'x' }).expect(422);
      await revoke('demo-owner', TENANT_A, { reason: 'verification_error' }).expect(200);
      await revoke('demo-owner', TENANT_A, { reason: 'verification_error' }).expect(404);

      expect((await myAffiliations('demo-applicant')).some((a) => a.identity_id === MINOR_A)).toBe(
        false,
      );
      const token = (await invite('demo-owner', TENANT_A, ACADEMY_A)).body.token;
      await redeem('demo-applicant', { token, identity_id: MINOR_A }).expect(403);

      const audit = await asOwner((c) =>
        c.query(
          `SELECT details FROM audit_log WHERE action = 'guardian_link.revoked_by_staff' AND resource_id = $1`,
          [link_id],
        ),
      );
      expect(audit.rows).toEqual([
        { details: { reason: 'verification_error', previous_status: 'verified' } },
      ]);
    });

    it('a pending code revoked by staff can no longer be claimed', async () => {
      const { code, link_id } = (
        await http()
          .post('/v1/guardian-links')
          .set(staff('demo-owner', TENANT_A))
          .send({ minor_identity_id: MINOR_A })
          .expect(201)
      ).body;
      await http()
        .post(`/v1/guardian-links/${link_id}/staff-revoke`)
        .set(staff('demo-instructor', TENANT_A))
        .send({ reason: 'guardian_request' })
        .expect(200);
      await http()
        .post('/v1/guardian-links/claim')
        .set(auth('demo-applicant'))
        .send({ code })
        .expect(404);
    });

    it('listing requires a staff role and a minor id', async () => {
      await http()
        .get('/v1/guardian-links')
        .query({ minor_identity_id: MINOR_A })
        .set(staff('demo-student', TENANT_A))
        .expect(403);
      await http().get('/v1/guardian-links').set(staff('demo-owner', TENANT_A)).expect(422);
      const other = await http()
        .get('/v1/guardian-links')
        .query({ minor_identity_id: MINOR_A })
        .set(staff('demo-other', TENANT_B))
        .expect(200);
      expect(other.body.items).toEqual([]);
    });
  });

  describe('database policies', () => {
    it('staff cannot attach an arbitrary global identity to their tenant', async () => {
      await expect(
        asRuntime({ accountId: persona('demo-owner').accountId, tenantId: TENANT_A }, (c) =>
          c.query(
            `INSERT INTO affiliation (tenant_id, academy_id, identity_id, status) VALUES ($1, $2, $3, 'requested')`,
            [TENANT_A, ACADEMY_A, persona('demo-student-b').identity!.id],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it('nobody can insert an affiliation that is already approved or primary', async () => {
      await expect(
        asRuntime({ accountId: persona('demo-student-b').accountId }, (c) =>
          c.query(
            `INSERT INTO affiliation (tenant_id, academy_id, identity_id, status) VALUES ($1, $2, $3, 'approved')`,
            [TENANT_A, ACADEMY_A, persona('demo-student-b').identity!.id],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it('without the token no invitation or foreign academy is visible', async () => {
      const r = await asRuntime({ accountId: persona('demo-student-b').accountId }, async (c) => ({
        inv: (await c.query('SELECT 1 FROM academy_invitation')).rowCount,
        links: (await c.query('SELECT 1 FROM guardian_link')).rowCount,
      }));
      expect(r).toEqual({ inv: 0, links: 0 });
    });

    it('a guardian link cannot be re-pointed to another adult after verification', async () => {
      await expect(
        asOwner((c) =>
          c.query(`UPDATE guardian_link SET guardian_account_id = $1 WHERE status = 'verified'`, [
            persona('demo-student').accountId,
          ]),
        ),
      ).rejects.toThrow(/verified guardian cannot change/);
    });
  });
});
