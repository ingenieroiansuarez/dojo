/**
 * Reproducible SQL migrations (ordered, checksummed, one transaction per file).
 * Runs as the migration (owner) role and provisions the non-owner runtime LOGIN role
 * taken from DATABASE_URL. Never run against a database you did not create for MAS.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const MIGRATIONS_DIR = join(__dirname, '..', 'db', 'migrations');

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}

async function main(): Promise<void> {
  const migrationUrl = required('DATABASE_MIGRATION_URL');
  const runtime = new URL(required('DATABASE_URL'));
  const runtimeUser = decodeURIComponent(runtime.username);
  const runtimePassword = decodeURIComponent(runtime.password);
  if (!/^[a-z_][a-z0-9_]{2,62}$/.test(runtimeUser)) throw new Error('Invalid runtime role name');
  if (runtimeUser === new URL(migrationUrl).username) {
    throw new Error('Runtime role must differ from the migration (owner) role');
  }

  const client = new Client({ connectionString: migrationUrl });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migration (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    await client.query('REVOKE ALL ON schema_migration FROM PUBLIC');

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const { rows } = await client.query<{ checksum: string }>(
        'SELECT checksum FROM schema_migration WHERE name = $1',
        [file],
      );
      if (rows[0]) {
        if (rows[0].checksum !== checksum)
          throw new Error(`Applied migration was modified: ${file}`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migration (name, checksum) VALUES ($1, $2)', [
          file,
          checksum,
        ]);
        await client.query('COMMIT');
        console.log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    // Runtime login role: non-owner, no BYPASSRLS, member of mas_runtime only.
    const ident = client.escapeIdentifier(runtimeUser);
    const pwd = client.escapeLiteral(runtimePassword);
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [runtimeUser]);
    const attrs = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE INHERIT';
    await client.query(
      exists.rowCount
        ? `ALTER ROLE ${ident} ${attrs} PASSWORD ${pwd}`
        : `CREATE ROLE ${ident} ${attrs} PASSWORD ${pwd}`,
    );
    await client.query(`GRANT mas_runtime TO ${ident}`);
    console.log(`runtime role ${runtimeUser} ready`);
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
