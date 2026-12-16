import { t, type Locale, type MessageKey } from '@mas/design';
import type { DIMENSIONS, RECOMMENDATIONS } from './evaluations';

/** Shapes of the graduation and goal routes (07_API_CONTRACTS/openapi.json: Promotion, Goal...). */
export const TEACHING = ['owner', 'instructor', 'master_issuer'];
export const REJECT_REASONS = ['not_ready', 'needs_evaluation', 'wrong_rank', 'other'] as const;

export interface Rank {
  scheme_code: string;
  level_code: string;
  stripes: number;
}

export interface Promotion extends Rank {
  promotion_id: string;
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  academy_name: string;
  evaluation_id: string;
  status: 'proposed' | 'approved' | 'rejected';
  from: Rank | null;
  proposed_by_me: boolean;
  proposed_at: string;
  decided_at: string | null;
  reject_reason: string | null;
  version: number;
  /** Verifiable credential issued for it (E01-03), if any. */
  credential_id: string | null;
}

export interface Goal {
  goal_id: string;
  identity_id: string;
  affiliation_id: string | null;
  source: 'personal' | 'instructor';
  title: string;
  technique_refs: string[];
  target_date: string | null;
  status: 'open' | 'achieved' | 'dropped';
  version: number;
}

export interface RankScheme {
  scheme_code: string;
  audience: 'adult' | 'youth';
  levels: { level_code: string; position: number; max_stripes: number }[];
}

export interface StudentProgress {
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  is_minor: boolean;
  academy_name: string;
  current_rank: (Rank & { since: string | null }) | null;
  indicators: {
    attendance_since_rank: number;
    days_at_rank: number | null;
    approved_evaluations: number;
    last_evaluation_id: string | null;
    last_recommendation: (typeof RECOMMENDATIONS)[number] | null;
    last_dimension_percent: Record<(typeof DIMENSIONS)[number], number | null> | null;
  };
  goals: Goal[];
  promotions: Promotion[];
}

export interface MyProgress {
  ranks: (Rank & {
    identity_id: string;
    display_name: string;
    managed: boolean;
    since: string | null;
  })[];
  promotions: Promotion[];
  goals: Goal[];
}

const k = (key: string) => key as MessageKey;

/** "Cinturón azul · 2 franjas (BJJ adultos)". Unknown codes fall back to the code itself. */
export function rankLabel(lang: Locale, r: Rank): string {
  const belt = t(lang, k(`belt.${r.level_code}`));
  return `${t(lang, 'prog.rankLine', { belt, stripes: r.stripes })} (${t(lang, k(`rank.${r.scheme_code}`))})`;
}

/**
 * Ranks offered for a student: youth schemes only for minors, and only above the current rank
 * (same scheme and a later belt or more stripes, or youth to adult). The API enforces both too.
 */
export function rankOptions(
  lang: Locale,
  schemes: RankScheme[],
  isMinor: boolean,
  current: Rank | null = null,
): { value: string; label: string }[] {
  const scheme = current ? schemes.find((s) => s.scheme_code === current.scheme_code) : undefined;
  const at = scheme?.levels.find((l) => l.level_code === current!.level_code)?.position ?? 0;
  const higher = (s: RankScheme, position: number, stripes: number) =>
    !current || !scheme
      ? true
      : s.scheme_code === scheme.scheme_code
        ? position > at || (position === at && stripes > current.stripes)
        : scheme.audience === 'youth' && s.audience === 'adult';
  return schemes
    .filter((s) => isMinor || s.audience === 'adult')
    .flatMap((s) =>
      s.levels.flatMap((l) =>
        Array.from({ length: l.max_stripes + 1 }, (_, stripes) => stripes)
          .filter((stripes) => higher(s, l.position, stripes))
          .map((stripes) => ({
            value: `${s.scheme_code}|${l.level_code}|${stripes}`,
            label: rankLabel(lang, {
              scheme_code: s.scheme_code,
              level_code: l.level_code,
              stripes,
            }),
          })),
      ),
    );
}

/** "scheme|level|stripes" back to its parts, or null if malformed. */
export function parseRank(v: string): Rank | null {
  const m = /^([a-z][a-z0-9_]{1,31})\|([a-z][a-z0-9_]{1,31})\|(\d{1,2})$/.exec(v);
  return m ? { scheme_code: m[1]!, level_code: m[2]!, stripes: Number(m[3]) } : null;
}
