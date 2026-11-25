import { Controller, Get } from '@nestjs/common';
import { isRole, type AccountContext } from '@mas/contracts';
import { Actor } from '../auth/decorators';
import { DatabaseService } from '../db/database.service';

/** Context picker (D07-09): lists only tenants where the account holds a role. */
@Controller('v1/me')
export class MeController {
  constructor(private readonly db: DatabaseService) {}

  @Get('contexts')
  async contexts(@Actor() actor: { accountId: string }): Promise<{ items: AccountContext[] }> {
    const items = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<{ tenant_id: string; tenant_name: string; roles: string[] }>(
        `SELECT o.id AS tenant_id, o.name AS tenant_name, array_agg(DISTINCT ra.role ORDER BY ra.role) AS roles
           FROM role_assignment ra JOIN organization o ON o.id = ra.tenant_id
          WHERE ra.account_id = $1
          GROUP BY o.id, o.name ORDER BY o.name`,
        [actor.accountId],
      );
      return rows.map((r) => ({
        tenant_id: r.tenant_id,
        tenant_name: r.tenant_name,
        roles: r.roles.filter(isRole),
      }));
    });
    return { items };
  }

  /**
   * Lifelong passport view (D02-01, D02-08): the caller's affiliations in every academy, plus those
   * of minors they are the verified guardian of. Runs without tenant context; RLS limits the rows.
   */
  @Get('affiliations')
  async affiliations(@Actor() actor: { accountId: string }): Promise<{ items: MyAffiliation[] }> {
    const items = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<MyAffiliation>(
        `SELECT af.id AS affiliation_id, af.academy_id, a.name AS academy_name, af.identity_id,
                mi.display_name AS identity_display_name, (mi.account_id IS DISTINCT FROM $1) AS managed,
                af.status, af.is_primary
           FROM affiliation af
           JOIN academy a ON a.id = af.academy_id
           JOIN martial_identity mi ON mi.id = af.identity_id
          ORDER BY managed, a.name, af.created_at`,
        [actor.accountId],
      );
      return rows;
    });
    return { items };
  }
}

export interface MyAffiliation {
  affiliation_id: string;
  academy_id: string;
  academy_name: string;
  identity_id: string;
  identity_display_name: string;
  /** True for a minor managed by the caller as verified guardian. */
  managed: boolean;
  status: string;
  is_primary: boolean;
}
