import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asOwner, asRuntime, createTestApp, persona, TENANT_A, TENANT_B } from './helpers';
import { IdempotencyService } from '../../src/platform/idempotency.service';

const APPLICANT_AFF = persona('demo-applicant').identity!.affiliationId!;
const ownerA = persona('demo-owner').accountId;
const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const decisionKeys = Object.keys(openapi.components.schemas.AffiliationDecision.properties).sort();

/** Restores the applicant's request. Test-only: bypasses triggers as the owner/superuser role. */
async function resetApplicant(): Promise<void> {
  await asOwner(async (c) => {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query(
      `UPDATE affiliation SET status = 'requested', version = 1, decided_by = NULL, decided_at = NULL WHERE id = $1`,
      [APPLICANT_AFF],
    );
    await c.query(
      'DELETE FROM inbox WHERE event_id IN (SELECT id FROM outbox WHERE tenant_id = $1)',
      [TENANT_A],
    );
    await c.query(
      'DELETE FROM outbox WHERE tenant_id = $1 AND id NOT IN (SELECT event_id FROM outbox_replay)',
      [TENANT_A],
    );
    await c.query('DELETE FROM idempotency_key WHERE tenant_id = $1', [TENANT_A]);
    await c.query('COMMIT');
  });
}

async function effects(since: Date) {
  return asOwner(async (c) => ({
    status: (
      await c.query('SELECT status, version FROM affiliation WHERE id = $1', [APPLICANT_AFF])
    ).rows[0],
    audit: (
      await c.query(
        `SELECT action, outcome, details FROM audit_log WHERE resource_id = $1 AND occurred_at >= $2`,
        [APPLICANT_AFF, since],
      )
    ).rows,
    outbox: (
      await c.query(
        `SELECT event_type, event_version, payload FROM outbox WHERE tenant_id = $1 AND occurred_at >= $2`,
        [TENANT_A, since],
      )
    ).rows,
  }));
}

describe('Affiliation decision: idempotency, audit and outbox in one transaction', () => {
  let app: INestApplication;
  const logs: string[] = [];
  const tokens: Record<string, string> = {};
  const decide = (opts: { persona?: string; tenant?: string; key?: string; body?: unknown }) => {
    const persona = opts.persona ?? 'demo-owner';
    const req = request(app.getHttpServer())
      .post(`/v1/affiliations/${APPLICANT_AFF}/decision`)
      .set('Authorization', `Bearer ${tokens[persona]}`)
      .set('X-Tenant-Id', opts.tenant ?? TENANT_A);
    if (opts.key !== undefined) req.set('Idempotency-Key', opts.key);
    return req.send((opts.body ?? { decision: 'approve', expected_version: 1 }) as object);
  };

  beforeAll(async () => {
    app = await createTestApp((line) => logs.push(line));
    for (const p of ['demo-owner', 'demo-other', 'demo-student'])
      tokens[p] = (
        await request(app.getHttpServer())
          .post('/v1/auth/demo-login')
          .send({ persona: p })
          .expect(200)
      ).body.access_token;
  });
  afterAll(async () => app?.close());
  beforeEach(resetApplicant);

  it('approves once and writes exactly one audit row and one catalogued event', async () => {
    const t0 = new Date();
    const res = await decide({ key: 'approve-key-0001' }).expect(200);
    expect(res.body).toMatchObject({
      affiliation_id: APPLICANT_AFF,
      status: 'approved',
      version: 2,
    });
    expect(res.headers['idempotency-replayed']).toBe('false');
    expect(Object.keys(res.body).sort()).toEqual(decisionKeys); // matches the OpenAPI contract
    const e = await effects(t0);
    expect(e.status).toEqual({ status: 'approved', version: 2 });
    expect(e.audit).toEqual([
      {
        action: 'affiliation.approved',
        outcome: 'succeeded',
        details: { from: 'requested', to: 'approved', version: 2 },
      },
    ]);
    expect(e.outbox).toEqual([
      {
        event_type: 'affiliation.approved',
        event_version: 1,
        payload: { affiliation_id: APPLICANT_AFF },
      },
    ]);
  });

  it('a retried request with the same key replays the stored response without new effects', async () => {
    const t0 = new Date();
    const first = await decide({ key: 'approve-key-0002' }).expect(200);
    const again = await decide({ key: 'approve-key-0002' }).expect(200);
    expect(again.body).toEqual(first.body);
    expect(again.headers['idempotency-replayed']).toBe('true');
    const e = await effects(t0);
    expect(e.audit).toHaveLength(1);
    expect(e.outbox).toHaveLength(1);
  });

  it('concurrent retries with one key produce a single effect', async () => {
    const t0 = new Date();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => decide({ key: 'approve-key-race' })),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.map((r) => r.body)).toEqual(Array(5).fill(results[0]!.body));
    const e = await effects(t0);
    expect(e.audit).toHaveLength(1);
    expect(e.outbox).toHaveLength(1);
  });

  it('reusing a key with a different body is a 409 and changes nothing', async () => {
    await decide({ key: 'approve-key-0003' }).expect(200);
    const res = await decide({
      key: 'approve-key-0003',
      body: { decision: 'reject', expected_version: 1 },
    }).expect(409);
    expect(res.body.title).toBe('Idempotency key reused with a different request');
  });

  it('requires a well-formed Idempotency-Key', async () => {
    await decide({}).expect(400);
    await decide({ key: 'short' }).expect(400);
  });

  it('rejects invalid transitions and stale versions with 409, without effects', async () => {
    await decide({ key: 'approve-key-0004' }).expect(200);
    const t0 = new Date();
    const again = await decide({
      key: 'approve-key-0005',
      body: { decision: 'reject', expected_version: 2 },
    }).expect(409);
    expect(again.body.title).toBe('Invalid transition');
    const stale = await decide({
      key: 'approve-key-0006',
      body: { decision: 'reject', expected_version: 1 },
    }).expect(409);
    expect(stale.body.title).toBe('Version conflict');
    const e = await effects(t0);
    expect(e.audit).toHaveLength(0);
    expect(e.outbox).toHaveLength(0);
  });

  it('a reject decision is audited and emits no event (no catalogued event for it)', async () => {
    const t0 = new Date();
    await decide({
      key: 'reject-key-0001',
      body: { decision: 'reject', expected_version: 1 },
    }).expect(200);
    const e = await effects(t0);
    expect(e.status).toEqual({ status: 'rejected', version: 2 });
    expect(e.audit.map((a) => a.action)).toEqual(['affiliation.rejected']);
    expect(e.outbox).toHaveLength(0);
  });

  it('validates the body strictly (422)', async () => {
    await decide({ key: 'bad-body-0001', body: { decision: 'approve' } }).expect(422);
    await decide({
      key: 'bad-body-0002',
      body: { decision: 'promote', expected_version: 1 },
    }).expect(422);
    await decide({
      key: 'bad-body-0003',
      body: { decision: 'approve', expected_version: 1, status: 'approved' },
    }).expect(422);
  });

  it('tenant B owner cannot see or decide tenant A affiliations (404, nothing changes)', async () => {
    const t0 = new Date();
    await decide({ persona: 'demo-other', tenant: TENANT_B, key: 'cross-tenant-01' }).expect(404);
    await decide({ persona: 'demo-other', tenant: TENANT_A, key: 'cross-tenant-02' }).expect(403);
    const e = await effects(t0);
    expect(e.status).toEqual({ status: 'requested', version: 1 });
    expect(e.audit).toHaveLength(0);
  });

  it('students cannot decide affiliations', async () => {
    await decide({ persona: 'demo-student', key: 'student-key-01' }).expect(403);
  });

  it('if the outbox write fails the whole transaction rolls back (atomicity)', async () => {
    const t0 = new Date();
    await asOwner((c) => c.query('REVOKE INSERT ON outbox FROM mas_runtime'));
    try {
      await decide({ key: 'atomic-key-0001' }).expect(500);
    } finally {
      await asOwner((c) => c.query('GRANT INSERT ON outbox TO mas_runtime'));
    }
    const e = await effects(t0);
    expect(e.status).toEqual({ status: 'requested', version: 1 });
    expect(e.audit).toHaveLength(0);
    const keys = await asOwner((c) =>
      c.query(`SELECT 1 FROM idempotency_key WHERE key = 'atomic-key-0001'`),
    );
    expect(keys.rowCount).toBe(0);
    // The client can now retry the same key successfully.
    await decide({ key: 'atomic-key-0001' }).expect(200);
  });

  it('access logs carry request ids and pseudonymous tenants but no tokens, ids or names', async () => {
    logs.length = 0;
    const res = await decide({ key: 'log-key-000001' })
      .set('X-Request-Id', 'req-test-12345678')
      .expect(200);
    expect(res.headers['x-request-id']).toBe('req-test-12345678');
    const line = logs.map((l) => JSON.parse(l)).find((l) => l.request_id === 'req-test-12345678');
    expect(line).toMatchObject({
      msg: 'http_request',
      method: 'POST',
      route: '/v1/affiliations/:id/decision',
      status: 200,
    });
    expect(line.tenant).toMatch(/^[0-9a-f]{12}$/);
    const all = logs.join('\n');
    for (const secret of [
      tokens['demo-owner']!,
      TENANT_A,
      ownerA,
      APPLICANT_AFF,
      'Aspirante ficticio A',
    ]) {
      expect(all).not.toContain(secret);
    }
  });

  it('the audit row carries the request id', async () => {
    const t0 = new Date();
    await decide({ key: 'audit-req-0001' }).set('X-Request-Id', 'req-audit-87654321').expect(200);
    const rows = await asOwner((c) =>
      c.query('SELECT request_id FROM audit_log WHERE resource_id = $1 AND occurred_at >= $2', [
        APPLICANT_AFF,
        t0,
      ]),
    );
    expect(rows.rows).toEqual([{ request_id: 'req-audit-87654321' }]);
  });
});

describe('Database guards behind the API', () => {
  beforeEach(resetApplicant);

  it('the transition trigger rejects illegal state changes even for direct SQL', async () => {
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query(`UPDATE affiliation SET status = 'alumni', version = version + 1 WHERE id = $1`, [
          APPLICANT_AFF,
        ]),
      ),
    ).rejects.toThrow(/invalid affiliation transition requested -> alumni/);
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query(`UPDATE affiliation SET status = 'approved' WHERE id = $1`, [APPLICANT_AFF]),
      ),
    ).rejects.toThrow(/version must increment/);
  });

  it('runtime cannot change identity or tenant columns of an affiliation', async () => {
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query(`UPDATE affiliation SET tenant_id = $2 WHERE id = $1`, [APPLICANT_AFF, TENANT_B]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('audit log is write-only for the API and append-only for everyone', async () => {
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query('SELECT * FROM audit_log'),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) => c.query('DELETE FROM audit_log')),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asOwner((c) => c.query(`UPDATE audit_log SET outcome = 'failed'`)),
    ).rejects.toThrow(/append-only/);
    await expect(asOwner((c) => c.query('DELETE FROM audit_log'))).rejects.toThrow(/append-only/);
  });

  it('API cannot audit on behalf of another actor or tenant', async () => {
    const ownerB = persona('demo-other').accountId;
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO audit_log (tenant_id, actor_account_id, action, resource_type, resource_id, outcome)
           VALUES ($1, $2, 'affiliation.approved', 'affiliation', $3, 'succeeded')`,
          [TENANT_A, ownerB, APPLICANT_AFF],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO outbox (tenant_id, event_type, event_version, payload) VALUES ($1, 'x.y', 1, '{}')`,
          [TENANT_B],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('the same key in another tenant context is an independent key, not a hidden 500', async () => {
    // An account with roles in two tenants: the tenant-A record must neither block nor leak into B.
    const svc = new IdempotencyService();
    const scope = (tenantId: string) => ({
      actorAccountId: ownerA,
      tenantId,
      operation: 'decideAffiliation',
      key: 'shared-key-0001',
      request: { same: true },
    });
    const bodies = await asRuntime({ accountId: ownerA, tenantId: TENANT_A }, async (c) => {
      const a = await svc.run(c as never, scope(TENANT_A), async () => ({
        status: 200,
        body: { t: 'A' },
      }));
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [TENANT_B]);
      const b = await svc.run(c as never, scope(TENANT_B), async () => ({
        status: 200,
        body: { t: 'B' },
      }));
      return [a, b];
    });
    expect(bodies.map((r) => [r.body, r.replayed])).toEqual([
      [{ t: 'A' }, false],
      [{ t: 'B' }, false],
    ]);
  });
});
