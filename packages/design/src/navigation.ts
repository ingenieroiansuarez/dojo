import type { Role } from '@mas/contracts';
import type { MessageKey } from './i18n';

/**
 * D07-06: five bottom tabs plus contextual navigation. These models decide what to show; they
 * never grant access. Every screen still calls the API, which checks tenant, role and RLS.
 */
export const TAB_KEYS = ['home', 'journey', 'library', 'community', 'profile'] as const;
export type TabKey = (typeof TAB_KEYS)[number];

export type Tab = {
  key: TabKey;
  label: MessageKey;
  /** Minors: community without discovery, public feed or adult DMs (flows_wireframes.md). */
  restricted: boolean;
};

export function tabsFor(viewer: { isMinor: boolean }): Tab[] {
  return TAB_KEYS.map((key) => ({
    key,
    label: `tab.${key}` as MessageKey,
    restricted: key === 'community' && viewer.isMinor,
  }));
}

export const WORKSPACE_MODULES = [
  'dashboard',
  'students',
  'affiliations',
  'classes',
  'evaluations',
  'checkin',
  'payments',
  'finance',
  'inventory',
  'content',
  'moderation',
  'reports',
  'settings',
  'tenants',
] as const;
export type WorkspaceModule = (typeof WORKSPACE_MODULES)[number];

/** Web workspace modules per staff role (D07-16). Students, alumni and guardians use the app. */
const MODULES_BY_ROLE: Partial<Record<Role, readonly WorkspaceModule[]>> = {
  owner: [
    'dashboard',
    'students',
    'affiliations',
    'classes',
    'payments',
    'finance',
    'inventory',
    'reports',
    'settings',
  ],
  instructor: ['dashboard', 'students', 'affiliations', 'classes', 'evaluations', 'checkin'],
  master_issuer: ['dashboard', 'evaluations'],
  reception: ['dashboard', 'checkin', 'students', 'payments'],
  finance: ['dashboard', 'payments', 'finance', 'reports'],
  inventory: ['dashboard', 'inventory'],
  editor: ['dashboard', 'content'],
  moderator: ['dashboard', 'moderation'],
  platform_admin: ['dashboard', 'tenants'],
};

/** Union of the modules of the viewer's roles, in canonical order. Unknown roles add nothing. */
export function workspaceFor(roles: readonly Role[]): WorkspaceModule[] {
  const allowed = new Set(roles.flatMap((r) => MODULES_BY_ROLE[r] ?? []));
  return WORKSPACE_MODULES.filter((m) => allowed.has(m));
}

/** Demo personas offered by the navigation preview (D07-19). Synthetic only. */
export const DEMO_VIEWS = [
  { id: 'owner', roles: ['owner'], isMinor: false },
  { id: 'instructor', roles: ['instructor'], isMinor: false },
  { id: 'reception', roles: ['reception'], isMinor: false },
  { id: 'finance', roles: ['finance'], isMinor: false },
  { id: 'student', roles: ['student'], isMinor: false },
  { id: 'minor', roles: ['student'], isMinor: true },
  { id: 'guardian', roles: ['guardian'], isMinor: false },
] as const satisfies readonly { id: string; roles: readonly Role[]; isMinor: boolean }[];
export type DemoViewId = (typeof DEMO_VIEWS)[number]['id'];
