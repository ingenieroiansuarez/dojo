import { Controller, Get } from '@nestjs/common';
import type { StudentSummary, TenantContext } from '@mas/contracts';
import { Actor, Roles } from '../auth/decorators';
import { DatabaseService } from '../db/database.service';

/** First protected read API (FIRST_EXECUTION_PROMPT): roster of the active tenant. */
@Controller('v1/students')
export class StudentsController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @Roles('instructor', 'owner', 'reception', 'master_issuer')
  async list(
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ items: StudentSummary[] }> {
    const items = await this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        // No tenant filter in SQL on purpose: RLS must scope rows. The integration suite proves it.
        const { rows } = await c.query<StudentSummary>(
          `SELECT af.id AS affiliation_id, mi.id AS identity_id, mi.display_name, af.status, mi.is_minor
             FROM affiliation af JOIN martial_identity mi ON mi.id = af.identity_id
            ORDER BY mi.display_name, af.id`,
        );
        return rows;
      },
    );
    return { items };
  }
}
