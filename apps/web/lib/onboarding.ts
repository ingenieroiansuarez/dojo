/**
 * D07-07: what the next step is for each person, derived only from what the API returns
 * (roles per tenant and affiliations). It never grants anything; the API checks every action.
 */
export interface Context {
  tenant_id: string;
  tenant_name: string;
  roles: string[];
}
export interface Affiliation {
  affiliation_id: string;
  academy_name: string;
  identity_display_name: string;
  managed: boolean;
  status: string;
  is_primary: boolean;
}

export type Step =
  | { kind: 'invite'; tenants: string[] }
  | { kind: 'join' }
  | { kind: 'pending'; academies: string[] }
  | { kind: 'member'; academies: string[]; primary: string | null }
  | { kind: 'guardian'; minors: string[] }
  | { kind: 'claim' };

const STAFF = ['owner', 'instructor', 'reception'];

export function nextSteps(contexts: Context[], affiliations: Affiliation[]): Step[] {
  const steps: Step[] = [];
  const staffTenants = contexts.filter((c) => c.roles.some((r) => STAFF.includes(r)));
  if (staffTenants.length)
    steps.push({ kind: 'invite', tenants: staffTenants.map((c) => c.tenant_name) });

  const own = affiliations.filter((a) => !a.managed);
  const approved = own.filter((a) => a.status === 'approved');
  const pending = own.filter((a) => a.status === 'requested');
  if (approved.length)
    steps.push({
      kind: 'member',
      academies: approved.map((a) => a.academy_name),
      primary: approved.find((a) => a.is_primary)?.academy_name ?? null,
    });
  if (pending.length)
    steps.push({ kind: 'pending', academies: pending.map((a) => a.academy_name) });
  const minors = [
    ...new Set(affiliations.filter((a) => a.managed).map((a) => a.identity_display_name)),
  ];
  const isGuardian = minors.length > 0 || contexts.some((c) => c.roles.includes('guardian'));
  // Staff and guardians without a membership of their own are not told to join an academy.
  if (!approved.length && !pending.length && !staffTenants.length && !isGuardian)
    steps.push({ kind: 'join' });
  if (minors.length) steps.push({ kind: 'guardian', minors });
  if (isGuardian || !staffTenants.length) steps.push({ kind: 'claim' });
  return steps;
}
