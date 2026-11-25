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
