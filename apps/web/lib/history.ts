import type { MODALITIES, RESULTS } from './journal';

export type Modality = (typeof MODALITIES)[number];
export const PERIODS = [30, 90, 365] as const;

export interface HistoryItem {
  kind: 'class' | 'promotion' | 'goal' | 'diary' | 'sparring';
  on: string;
  identity_id: string;
  ref_id: string;
  title: string | null;
  academy_name: string | null;
  modality: Modality | null;
  rank: { scheme_code: string; level_code: string; stripes: number } | null;
  rounds: number | null;
  provenance: 'self' | 'validated' | null;
}

export interface ModalityMetrics {
  modality: Modality;
  classes: number;
  diary_entries: number;
  sparring_entries: number;
  validated_sparring: number;
  rounds: number;
  minutes: number;
  results: Record<(typeof RESULTS)[number] | 'none', number>;
}

export interface MyMetrics {
  identity_id: string;
  discipline_code: string;
  days: number | null;
  modalities: ModalityMetrics[];
  positions: { position: string; rounds: number }[];
}

/** The period of the metrics from the query string: 30, 90 or 365 days, or all time (null). */
export function periodOf(v: string | string[] | undefined): number | null {
  const n = Number(v);
  return (PERIODS as readonly number[]).includes(n) ? n : null;
}

/** Rows of the metrics table, in display order. */
export const METRIC_ROWS = [
  'classes',
  'diary_entries',
  'sparring_entries',
  'validated_sparring',
  'rounds',
  'minutes',
] as const;
