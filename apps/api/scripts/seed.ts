/**
 * Loads synthetic demo data (fictitious only). Runs as the migration role and only touches
 * rows flagged is_demo / ids from demo-data.json. Refuses outside local|test|demo.
 */
import { Client } from 'pg';
import data from '../src/demo/demo-data.json';

async function main(): Promise<void> {
  const env = process.env.MAS_ENV ?? 'local';
  if (!['local', 'test', 'demo'].includes(env))
    throw new Error(`Seeding refused for MAS_ENV=${env}`);
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) throw new Error('DATABASE_MIGRATION_URL is required');
  const orgId = (key: string): string => {
    const org = data.organizations.find((o) => o.key === key);
    if (!org) throw new Error(`Unknown org ${key}`);
    return org.id;
  };
  const academyOf = (key: string): string =>
    data.organizations.find((o) => o.key === key)!.academy.id;

  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query('BEGIN');
    // Demo reset scoped to demo rows only (US21): never touches non-demo tenants.
    await db.query(
      'DELETE FROM role_assignment WHERE tenant_id IN (SELECT id FROM organization WHERE is_demo)',
    );
    await db.query(
      'DELETE FROM affiliation WHERE tenant_id IN (SELECT id FROM organization WHERE is_demo)',
    );
    await db.query(
      'DELETE FROM branch WHERE tenant_id IN (SELECT id FROM organization WHERE is_demo)',
    );
    await db.query(
      'DELETE FROM academy WHERE tenant_id IN (SELECT id FROM organization WHERE is_demo)',
    );
    await db.query('DELETE FROM martial_identity WHERE id = ANY($1::uuid[])', [
      [
        ...data.personas.flatMap((p) => (p.identity ? [p.identity.id] : [])),
        ...data.managedIdentities.map((m) => m.id),
      ],
    ]);
    await db.query('DELETE FROM organization WHERE is_demo');
    await db.query('DELETE FROM account WHERE is_demo');

    for (const o of data.organizations) {
      await db.query('INSERT INTO organization (id, name, is_demo) VALUES ($1, $2, true)', [
        o.id,
        o.name,
      ]);
      await db.query('INSERT INTO academy (id, tenant_id, name) VALUES ($1, $2, $3)', [
        o.academy.id,
        o.id,
        o.academy.name,
      ]);
      await db.query(
        'INSERT INTO branch (id, tenant_id, academy_id, name) VALUES ($1, $2, $3, $4)',
        [o.branch.id, o.id, o.academy.id, o.branch.name],
      );
    }
    for (const p of data.personas) {
      const tenant = orgId(p.tenant);
      await db.query('INSERT INTO account (id, display_name, is_demo) VALUES ($1, $2, true)', [
        p.accountId,
        p.name,
      ]);
      for (const role of p.roles) {
        await db.query(
          'INSERT INTO role_assignment (tenant_id, account_id, role) VALUES ($1, $2, $3)',
          [tenant, p.accountId, role],
        );
      }
      if (p.identity) {
        await db.query(
          'INSERT INTO martial_identity (id, account_id, display_name, is_minor) VALUES ($1, $2, $3, $4)',
          [p.identity.id, p.accountId, p.name, p.identity.minor],
        );
        await db.query(
          'INSERT INTO affiliation (tenant_id, academy_id, identity_id, status, is_primary) VALUES ($1, $2, $3, $4, $5)',
          [tenant, academyOf(p.tenant), p.identity.id, p.identity.affiliation, p.identity.primary],
        );
      }
    }
    for (const m of data.managedIdentities) {
      await db.query(
        'INSERT INTO martial_identity (id, account_id, display_name, is_minor) VALUES ($1, NULL, $2, $3)',
        [m.id, m.name, m.minor],
      );
      await db.query(
        'INSERT INTO affiliation (tenant_id, academy_id, identity_id, status, is_primary) VALUES ($1, $2, $3, $4, false)',
        [orgId(m.tenant), academyOf(m.tenant), m.id, m.affiliation],
      );
    }
    await db.query('COMMIT');
    console.log(
      `seeded ${data.organizations.length} demo tenants, ${data.personas.length} personas`,
    );
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    await db.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
