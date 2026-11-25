import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Role, TenantContext } from '@mas/contracts';

export const IS_PUBLIC = 'mas:isPublic';
export const REQUIRED_ROLES = 'mas:requiredRoles';
export const TENANT_SCOPED = 'mas:tenantScoped';

/** Route needs no authentication. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

/** Route runs inside a tenant context (X-Tenant-Id) and needs one of these roles there. */
export const Roles = (...roles: Role[]): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_ROLES, roles);

export interface AuthenticatedRequest {
  mas?: { accountId: string; tenant?: TenantContext };
}

export const Actor = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  return req.mas;
});
