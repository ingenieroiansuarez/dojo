/** E02-03 training diary and sparring (types and form parsing shared by pages and actions). */
export const MODALITIES = ['gi', 'nogi'] as const;
export const RESULTS = [
  'submitted_partner',
  'was_submitted',
  'points_win',
  'points_loss',
  'draw',
  'flow',
] as const;
/** Round rows shown in the sparring form; empty rows are skipped. */
export const ROUND_ROWS = 5;

export interface SparringRound {
  round_no: number;
  minutes: number;
  partner_label: string | null;
  result: (typeof RESULTS)[number] | null;
  positions: string[];
  notes: string | null;
}

export interface JournalEntry {
  entry_id: string;
  identity_id: string;
  kind: 'diary' | 'sparring';
  discipline_code: string;
  modality: (typeof MODALITIES)[number];
  occurred_on: string;
  title: string | null;
  notes: string | null;
  tags: string[];
  technique_refs: string[];
  goal_id: string | null;
  source: 'self';
  provenance: 'self' | 'validated';
  validated_by: string[];
  shares: { affiliation_id: string; academy_name: string; shared_at: string }[];
  rounds: SparringRound[];
  version: number;
  created_at: string;
  updated_at: string;
}

export type RoundInput = Omit<SparringRound, 'round_no'>;

const POSITION = /^pos-[a-z0-9-]{2,40}$/;

/** Reads the round rows of a sparring form; rows without minutes are left out. */
export function parseRounds(form: {
  get(name: string): unknown;
  getAll(name: string): unknown[];
}): RoundInput[] {
  const out: RoundInput[] = [];
  for (let i = 1; i <= ROUND_ROWS; i++) {
    const minutes = Number(String(form.get(`minutes_${i}`) ?? '').trim());
    if (!Number.isInteger(minutes) || minutes < 1) continue;
    const result = String(form.get(`result_${i}`) ?? '');
    const partner = String(form.get(`partner_${i}`) ?? '').trim();
    out.push({
      minutes,
      partner_label: partner || null,
      result: (RESULTS as readonly string[]).includes(result)
        ? (result as (typeof RESULTS)[number])
        : null,
      positions: [
        ...new Set(
          form
            .getAll(`positions_${i}`)
            .map(String)
            .filter((p) => POSITION.test(p)),
        ),
      ],
      notes: null,
    });
  }
  return out;
}

/** "a, b ,B" -> ['a', 'b']: lower case, trimmed, unique, at most 10. */
export function parseTags(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 30),
    ),
  ].slice(0, 10);
}
