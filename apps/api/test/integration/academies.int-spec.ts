import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp, TENANT_A, TENANT_B } from './helpers';

const ACADEMY_A = '0a000000-0000-4000-8000-0000000000a1';

describe('D01-04 staff list the academies an invitation can lead to', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const list = (p: string, tenant: string) =>
    http()
      .get('/v1/academies')
      .set({ Authorization: `Bearer ${tokens[p]}`, 'X-Tenant-Id': tenant });

  beforeAll(async () => {
    app = await createTestApp();
    for (const p of ['demo-owner', 'demo-student'])
      tokens[p] = (
        await http().post('/v1/auth/demo-login').send({ persona: p }).expect(200)
      ).body.access_token;
  });
  afterAll(async () => app?.close());

  it('returns only the active tenant academies, and only to staff', async () => {
    const res = await list('demo-owner', TENANT_A).expect(200);
    expect(res.body.items).toEqual([{ academy_id: ACADEMY_A, name: 'Academia demo A' }]);
    // A tenant the caller has no role in, and a student without a staff role, are refused.
    await list('demo-owner', TENANT_B).expect(403);
    await list('demo-student', TENANT_A).expect(403);
  });
});
