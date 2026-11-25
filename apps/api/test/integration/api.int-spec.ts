import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { loadConfig } from '../../src/config/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { persona, runtimeUrl, TENANT_A, TENANT_B } from './helpers';

const openapi = JSON.parse(
  readFileSync(join(__dirname, '../../../../07_API_CONTRACTS/openapi.json'), 'utf8'),
);
const schemaKeys = (name: string): string[] =>
  Object.keys(openapi.components.schemas[name].properties).sort();

describe('Protected API: auth, tenant context and role denial', () => {
  let app: INestApplication;
  const login = async (key: string): Promise<string> => {
    const res = await request(app.getHttpServer())
      .post('/v1/auth/demo-login')
      .send({ persona: key })
      .expect(200);
    return res.body.access_token as string;
  };

  beforeAll(async () => {
    const config = loadConfig({
      MAS_ENV: 'test',
      DATABASE_URL: runtimeUrl(),
      AUTH_DEMO_SECRET: 'integration-'.repeat(4),
    });
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(config)],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => app?.close());

  it('health is public', async () => {
    await request(app.getHttpServer())
      .get('/v1/health')
      .expect(200, { status: 'ok', mode: 'simulated' });
  });

  it('401 problem+json without or with an invalid token', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/students')
      .set('X-Tenant-Id', TENANT_A)
      .expect(401);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({
      type: 'about:blank',
      title: 'Authentication required',
      status: 401,
    });
    await request(app.getHttpServer())
      .get('/v1/students')
      .set('Authorization', 'Bearer abc.def.ghi')
      .expect(401);
  });

  it('rejects unknown demo personas', async () => {
    await request(app.getHttpServer())
      .post('/v1/auth/demo-login')
      .send({ persona: 'nobody' })
      .expect(401);
    await request(app.getHttpServer())
      .post('/v1/auth/demo-login')
      .send({ persona: { $ne: 1 } })
      .expect(401);
  });

  it('owner A lists only tenant A students', async () => {
    const token = await login('demo-owner');
    const res = await request(app.getHttpServer())
      .get('/v1/students')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Tenant-Id', TENANT_A)
      .expect(200);
    const names = res.body.items.map((s: { display_name: string }) => s.display_name);
    expect(names).toEqual(expect.arrayContaining(['Alumno ficticio A', 'Menor ficticio A']));
    expect(names).not.toContain('Alumno ficticio B');
    // Contract: every item matches StudentSummary in 07_API_CONTRACTS/openapi.json exactly.
    for (const item of res.body.items)
      expect(Object.keys(item).sort()).toEqual(schemaKeys('StudentSummary'));
  });

  it('owner A requesting tenant B context gets 403 (tenant escape)', async () => {
    const token = await login('demo-owner');
    const res = await request(app.getHttpServer())
      .get('/v1/students')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Tenant-Id', TENANT_B)
      .expect(403);
    expect(res.body.title).toBe('Forbidden in this context');
  });

  it('a non-existent tenant answers exactly like a foreign one (no enumeration)', async () => {
    const token = await login('demo-owner');
    const res = await request(app.getHttpServer())
      .get('/v1/students')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Tenant-Id', '0c000000-0000-4000-8000-000000000001')
      .expect(403);
    expect(res.body.title).toBe('Forbidden in this context');
  });

  it('student role is denied the roster even in its own tenant', async () => {
    const token = await login('demo-student');
    await request(app.getHttpServer())
      .get('/v1/students')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Tenant-Id', TENANT_A)
      .expect(403);
  });

  it('client-sent role or tenant fields never grant access', async () => {
    const token = await login('demo-student');
    await request(app.getHttpServer())
      .get('/v1/students?role=owner&tenant_id=' + TENANT_A)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Tenant-Id', TENANT_A)
      .set('X-Role', 'owner')
      .expect(403);
  });

  it('tenant context header is required and validated', async () => {
    const token = await login('demo-owner');
    await request(app.getHttpServer())
      .get('/v1/students')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/students')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Tenant-Id', "' OR 1=1 --")
      .expect(400);
  });

  it('owner B sees only tenant B students', async () => {
    const token = await login('demo-other');
    const res = await request(app.getHttpServer())
      .get('/v1/students')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Tenant-Id', TENANT_B)
      .expect(200);
    expect(res.body.items.map((s: { display_name: string }) => s.display_name)).toEqual([
      'Alumno ficticio B',
    ]);
  });

  it('context picker lists only the account own tenants', async () => {
    const token = await login('demo-instructor');
    const res = await request(app.getHttpServer())
      .get('/v1/me/contexts')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body.items).toEqual([
      { tenant_id: TENANT_A, tenant_name: 'MAS (concepto no oficial)', roles: ['instructor'] },
    ]);
    expect(persona('demo-instructor').roles).toEqual(['instructor']);
  });
});
