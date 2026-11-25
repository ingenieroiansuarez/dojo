import { asOwner, asRuntime } from './helpers';

/**
 * Foundation gate (E00-05): schema-wide guards that keep holding as migrations are added, instead
 * of checking a hand-maintained list of tables.
 */
const BOOKKEEPING = ['schema_migration'];

describe('Foundation gate: schema-wide isolation guards', () => {
  it('every application table has RLS enabled and forced (new tables included)', async () => {
    const { rows } = await asOwner((c) =>
      c.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname IN ('public', 'app') AND c.relkind IN ('r', 'p')
          ORDER BY 1`,
      ),
    );
    const app = rows.filter((r) => !BOOKKEEPING.includes(r.relname));
    expect(app.length).toBeGreaterThanOrEqual(12);
    for (const r of app)
      expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([r.relname, true, true]);
  });

  it('the runtime role cannot read migration bookkeeping', async () => {
    await expect(asRuntime({}, (c) => c.query('SELECT 1 FROM schema_migration'))).rejects.toThrow(
      /permission denied/,
    );
  });

  it('nothing is granted to PUBLIC on application tables', async () => {
    const { rows } = await asOwner((c) =>
      c.query(`SELECT table_name, privilege_type FROM information_schema.table_privileges
                WHERE grantee = 'PUBLIC' AND table_schema IN ('public', 'app')`),
    );
    expect(rows).toEqual([]);
  });

  it('no SECURITY DEFINER functions exist (they would run with owner rights)', async () => {
    const { rows } = await asOwner((c) =>
      c.query(`SELECT n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname IN ('public', 'app') AND p.prosecdef`),
    );
    expect(rows).toEqual([]);
  });

  it('runtime can neither read nor rewrite audit, outbox or inbox', async () => {
    for (const table of ['audit_log', 'outbox', 'inbox', 'outbox_replay']) {
      await expect(asRuntime({}, (c) => c.query(`SELECT 1 FROM ${table} LIMIT 1`))).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it('the audit log rejects UPDATE and DELETE even for the owner', async () => {
    await expect(
      asOwner((c) => c.query(`UPDATE audit_log SET outcome = 'failed'`)),
    ).rejects.toThrow(/append-only/);
    await expect(asOwner((c) => c.query('DELETE FROM audit_log'))).rejects.toThrow(/append-only/);
  });
});
