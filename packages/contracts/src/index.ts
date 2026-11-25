/** Shared contracts between API, web and mobile. Canonical source: 07_API_CONTRACTS. */

/** Money in integer minor units with ISO 4217 currency. Never floats (domain.md). */
export type Money = { amount_minor: number; currency: string };

export type ProviderMode = 'simulated' | 'sandbox' | 'testnet' | 'production';

/** Roles from MASTER_SPECIFICATION. Effective per session, tenant and resource. */
export const ROLES = [
  'student',
  'alumni',
  'instructor',
  'master_issuer',
  'guardian',
  'reception',
  'finance',
  'inventory',
  'editor',
  'moderator',
  'owner',
  'platform_admin',
] as const;
export type Role = (typeof ROLES)[number];

/** Resolved server-side from role assignments; never trusted from the client. */
export type TenantContext = { actorId: string; tenantId: string; roles: readonly Role[] };

export type DomainEvent<T = unknown> = {
  id: string;
  type: string;
  version: number;
  tenant_id: string | null;
  occurred_at: string;
  payload: T;
};

/** RFC 9457 problem details. */
export type Problem = {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
};

export type AccountContext = { tenant_id: string; tenant_name: string; roles: Role[] };

export type StudentSummary = {
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  status: 'requested' | 'approved' | 'rejected' | 'inactive' | 'alumni';
  is_minor: boolean;
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}
export * from './events';
