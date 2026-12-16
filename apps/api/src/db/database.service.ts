import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/config';

export interface DbContext {
  accountId: string;
  tenantId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Every user query runs inside a transaction with transaction-local context
 * (set_config(..., true)), so pooled connections never leak another request's tenant.
 * The pool connects as the non-owner runtime role; RLS is the second line of defence.
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({ connectionString: config.databaseUrl, max: 10 });
  }

  async withContext<T>(ctx: DbContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!UUID.test(ctx.accountId) || (ctx.tenantId !== undefined && !UUID.test(ctx.tenantId))) {
      throw new Error('Invalid database context');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.account_id', $1, true), set_config('app.tenant_id', $2, true)",
        [ctx.accountId, ctx.tenantId ?? ''],
      );
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** For public routes: no account and no tenant, so only policies open to everyone apply. */
  async withoutActor<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(
        "SELECT set_config('app.account_id', '', true), set_config('app.tenant_id', '', true)",
      );
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
