import { Controller, Get } from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import { Actor, Roles } from '../auth/decorators';
import { DatabaseService } from '../db/database.service';

export interface AcademySummary {
  academy_id: string;
  name: string;
}

/** Academies of the active tenant, so staff can pick where an invitation leads (D01-04). */
@Controller('v1/academies')
export class AcademiesController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @Roles('owner', 'instructor', 'reception')
  async list(
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ items: AcademySummary[] }> {
    const items = await this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) =>
        // No tenant filter in SQL: RLS scopes the rows.
        (
          await c.query<AcademySummary>(
            'SELECT id AS academy_id, name FROM academy ORDER BY name, id',
          )
        ).rows,
    );
    return { items };
  }
}

export interface BranchSummary {
  branch_id: string;
  academy_id: string;
  academy_name: string;
  name: string;
  timezone: string;
}

/** Branches of the active tenant, where class sessions take place (E02-01). */
@Controller('v1/branches')
export class BranchesController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @Roles('owner', 'instructor', 'reception')
  async list(
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ items: BranchSummary[] }> {
    const items = await this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) =>
        (
          await c.query<BranchSummary>(
            `SELECT b.id AS branch_id, b.academy_id, a.name AS academy_name, b.name, b.timezone
               FROM branch b JOIN academy a ON a.id = b.academy_id
              ORDER BY a.name, b.name, b.id`,
          )
        ).rows,
    );
    return { items };
  }
}
