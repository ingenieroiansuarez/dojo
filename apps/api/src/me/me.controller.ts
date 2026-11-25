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
}
