import { asRuntime, asRuntimeWithTemporaryGrant, persona, TENANT_A, TENANT_B } from './helpers';

const ownerA = persona('demo-owner').accountId;
const ownerB = persona('demo-other').accountId;

describe('PostgreSQL RLS with the non-owner runtime role', () => {
  it('runtime role is not owner, superuser or BYPASSRLS', async () => {
    const r = await asRuntime({}, async (c) => {
      const role = await c.query(
        `SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = current_user`,
      );
      const owners = await c.query(
        `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user`,
      );
      return { role: role.rows[0], owned: owners.rows[0].n as number };
    });
    expect(r.role).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
    expect(r.owned).toBe(0);
  });

  it('every tenant table has RLS enabled and forced', async () => {
    const rows = await asRuntime(
      {},
      async (c) =>
        (
          await c.query(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
         WHERE relname IN ('account','organization','martial_identity','academy','branch','affiliation','role_assignment')`)
        ).rows,
    );
    expect(rows).toHaveLength(7);
    for (const r of rows)
      expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([r.relname, true, true]);
  });

  it('without context no tenant data is visible', async () => {
    const counts = await asRuntime({}, async (c) => {
      const out: Record<string, number> = {};
      for (const t of [
        'account',
        'organization',
        'martial_identity',
        'academy',
        'branch',
        'affiliation',
        'role_assignment',
      ]) {
        out[t] = (await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
      }
      return out;
    });
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);
  });

  it('tenant A context sees only tenant A rows', async () => {
    const r = await asRuntime({ accountId: ownerA, tenantId: TENANT_A }, async (c) => ({
      aff: (await c.query('SELECT DISTINCT tenant_id FROM affiliation')).rows.map(
        (x) => x.tenant_id,
      ),
      ids: (await c.query('SELECT display_name FROM martial_identity ORDER BY 1')).rows.map(
        (x) => x.display_name,
      ),
      orgs: (await c.query('SELECT id FROM organization')).rows.map((x) => x.id),
    }));
    expect(r.aff).toEqual([TENANT_A]);
    expect(r.ids).not.toContain('Alumno ficticio B');
    expect(r.orgs).toEqual([TENANT_A]);
  });

  it('tenant B context sees only tenant B identities', async () => {
    const ids = await asRuntime({ accountId: ownerB, tenantId: TENANT_B }, async (c) =>
      (await c.query('SELECT display_name FROM martial_identity')).rows.map((x) => x.display_name),
    );
    expect(ids).toEqual(['Alumno ficticio B']);
  });

  const INSERT_AFF = `INSERT INTO affiliation (tenant_id, academy_id, identity_id, status) VALUES ($1, $2, $3, 'requested')`;
  const academyA = '0a000000-0000-4000-8000-0000000000a1';
  const academyB = '0b000000-0000-4000-8000-0000000000a1';
  const grantInsert = 'GRANT INSERT ON affiliation';

  it('staff cannot insert affiliations for other identities (only self or guardian requests, E01-01)', async () => {
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query(INSERT_AFF, [TENANT_A, academyA, persona('demo-student').identity!.id]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('WITH CHECK blocks writing rows into another tenant', async () => {
    await expect(
      asRuntimeWithTemporaryGrant(grantInsert, { accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query(INSERT_AFF, [TENANT_B, academyB, persona('demo-student').identity!.id]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('composite FK blocks linking a tenant A row to a tenant B academy', async () => {
    const studentA = persona('demo-student').accountId;
    await expect(
      asRuntimeWithTemporaryGrant(grantInsert, { accountId: studentA, tenantId: TENANT_A }, (c) =>
        c.query(INSERT_AFF, [TENANT_A, academyB, persona('demo-student').identity!.id]),
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('uniqueness errors do not reveal affiliations of another tenant', async () => {
    // student B is affiliated to academy B; a tenant A row for the same identity must not collide.
    const studentB = persona('demo-student-b').accountId;
    await expect(
      asRuntimeWithTemporaryGrant(grantInsert, { accountId: studentB, tenantId: TENANT_A }, (c) =>
        c.query(INSERT_AFF, [TENANT_A, academyA, persona('demo-student-b').identity!.id]),
      ),
    ).resolves.toBeDefined();
  });

  it('an account sees only its own role assignments outside a tenant', async () => {
    const rows = await asRuntime(
      { accountId: ownerA },
      async (c) => (await c.query('SELECT account_id, role FROM role_assignment')).rows,
    );
    expect(rows).toEqual([{ account_id: ownerA, role: 'owner' }]);
  });

  it('runtime role cannot grant itself roles or create tenants', async () => {
    await expect(
      asRuntime({ accountId: ownerA, tenantId: TENANT_A }, (c) =>
        c.query(
          `INSERT INTO role_assignment (tenant_id, account_id, role) VALUES ($1, $2, 'platform_admin')`,
          [TENANT_A, ownerA],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asRuntime({ accountId: ownerA }, (c) =>
        c.query(`INSERT INTO organization (name) VALUES ('x')`),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
