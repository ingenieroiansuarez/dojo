import { Client } from 'pg';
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
