import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { AppModule } from '../../src/app.module';
import type { LogSink } from '../../src/common/access-log';
import { loadConfig } from '../../src/config/config';
import data from '../../src/demo/demo-data.json';

export const TENANT_A = data.organizations[0]!.id;
export const TENANT_B = data.organizations[1]!.id;
export const persona = (key: string) => {
  const p = data.personas.find((x) => x.key === key);
  if (!p) throw new Error(key);
  return p;
};

export function runtimeUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required for integration tests');
  return url;
}

/** Runs fn as the runtime (non-owner) role with the given transaction-local context. */
export async function asRuntime<T>(
  ctx: { accountId?: string; tenantId?: string },
  fn: (c: Client) => Promise<T>,
): Promise<T> {
  const c = new Client({ connectionString: runtimeUrl() });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      "SELECT set_config('app.account_id', $1, true), set_config('app.tenant_id', $2, true)",
      [ctx.accountId ?? '', ctx.tenantId ?? ''],
    );
    const r = await fn(c);
    await c.query('ROLLBACK');
    return r;
  } finally {
    await c.end();
  }
}

/**
 * Runs fn as the runtime role but with a temporary grant applied in the same (rolled back)
 * transaction. Lets tests prove RLS WITH CHECK policies without shipping write privileges.
 */
export async function asRuntimeWithTemporaryGrant<T>(
  grant: string,
  ctx: { accountId?: string; tenantId?: string },
  fn: (c: Client) => Promise<T>,
): Promise<T> {
  const owner = process.env.DATABASE_MIGRATION_URL;
  if (!owner) throw new Error('DATABASE_MIGRATION_URL is required for integration tests');
  const runtimeRole = new URL(runtimeUrl()).username;
  const c = new Client({ connectionString: owner });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`${grant} TO mas_runtime`);
    await c.query(`SET LOCAL ROLE ${c.escapeIdentifier(runtimeRole)}`);
    await c.query(
      "SELECT set_config('app.account_id', $1, true), set_config('app.tenant_id', $2, true)",
      [ctx.accountId ?? '', ctx.tenantId ?? ''],
    );
    return await fn(c);
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    await c.end();
  }
}

/** Boots the real Nest app against the integration database with throwaway secrets. */
export async function createTestApp(
  sink: LogSink = () => undefined,
  overrides: NodeJS.ProcessEnv = {},
): Promise<INestApplication> {
  const config = loadConfig({
    MAS_ENV: 'test',
    DATABASE_URL: runtimeUrl(),
    AUTH_DEMO_SECRET: 'integration-'.repeat(4),
    STORAGE_SIGNING_SECRET: 'integration-storage-'.repeat(3),
    STORAGE_DIR: mkdtempSync(join(tmpdir(), 'mas-storage-')),
    ...overrides,
  });
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot(config, sink)],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

/** Runs a query as the migration (owner) role. Test setup/inspection only. */
export async function asOwner<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
