import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isRole, type Role } from '@mas/contracts';
import type { Request } from 'express';
import { ProblemException } from '../common/problem';
import { DatabaseService } from '../db/database.service';
import { AuthenticatedRequest, IS_PUBLIC, REQUIRED_ROLES } from './decorators';
import { TokenService } from './token.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const TENANT_HEADER = 'x-tenant-id';

/**
 * Global guard: authenticate (401), then for role-protected routes resolve the requested tenant
 * context against server-side role assignments (403 when the account has no matching role).
 * The client may only *request* a context; it never grants one (US20, threat model).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly db: DatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<Request & AuthenticatedRequest>();
    const header = req.headers.authorization ?? '';
    const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header);
    const accountId = match?.[1] ? await this.tokens.verify(match[1]) : null;
    if (!accountId || !UUID.test(accountId)) {
      throw new ProblemException(HttpStatus.UNAUTHORIZED, 'Authentication required');
    }
    req.mas = { accountId };

    const required = this.reflector.getAllAndOverride<Role[] | undefined>(REQUIRED_ROLES, targets);
    if (!required) return true;

    const tenantId = req.headers[TENANT_HEADER];
    if (typeof tenantId !== 'string' || !UUID.test(tenantId)) {
      throw new ProblemException(
        HttpStatus.BAD_REQUEST,
        'Tenant context required',
        'Send X-Tenant-Id',
      );
    }
    const roles = await this.db.withContext({ accountId }, async (c) => {
      const { rows } = await c.query<{ role: string }>(
        'SELECT DISTINCT role FROM role_assignment WHERE account_id = $1 AND tenant_id = $2',
        [accountId, tenantId],
      );
      return rows.map((r) => r.role).filter(isRole);
    });
    // Same response whether the tenant exists or not, to avoid tenant enumeration.
    if (roles.length === 0 || !roles.some((r) => required.includes(r))) {
      throw new ProblemException(HttpStatus.FORBIDDEN, 'Forbidden in this context');
    }
    req.mas.tenant = { actorId: accountId, tenantId, roles };
    return true;
  }
}
