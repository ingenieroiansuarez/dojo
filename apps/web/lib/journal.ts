/** E02-03 / E02-04 training diary, sparring and competition results (types and form parsing). */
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
  kind: 'diary' | 'sparring' | 'competition';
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
  competition: CompetitionResult | null;
  media: JournalMedia[];
  version: number;
  created_at: string;
  updated_at: string;
}

/** D03-11: one event as the subject typed it. A result never promotes anyone. */
export interface CompetitionResult {
  event_name: string;
  organizer: string | null;
  division: string | null;
  placement: number | null;
  matches_won: number;
  matches_lost: number;
  evidence_url: string | null;
}

export type RoundInput = Omit<SparringRound, 'round_no'>;

export interface JournalMedia {
  media_id: string;
  entry_id: string;
  kind: 'photo' | 'voice' | 'video';
  content_type: string;
  byte_size: number;
  created_at: string;
}

/** What the diary accepts (D03-07), as the API checks it: type and size per kind. */
export const MEDIA_TYPES: Record<string, { kind: JournalMedia['kind']; maxBytes: number }> = {
  'image/jpeg': { kind: 'photo', maxBytes: 5 * 1048576 },
  'image/png': { kind: 'photo', maxBytes: 5 * 1048576 },
  'image/webp': { kind: 'photo', maxBytes: 5 * 1048576 },
  'audio/mp4': { kind: 'voice', maxBytes: 10 * 1048576 },
  'audio/x-m4a': { kind: 'voice', maxBytes: 10 * 1048576 },
  'audio/webm': { kind: 'voice', maxBytes: 10 * 1048576 },
  'audio/ogg': { kind: 'voice', maxBytes: 10 * 1048576 },
  'audio/mpeg': { kind: 'voice', maxBytes: 10 * 1048576 },
  'video/mp4': { kind: 'video', maxBytes: 25 * 1048576 },
  'video/webm': { kind: 'video', maxBytes: 25 * 1048576 },
  'video/quicktime': { kind: 'video', maxBytes: 25 * 1048576 },
};
export const MEDIA_ACCEPT = Object.keys(MEDIA_TYPES).join(',');
export const MAX_MEDIA = 6;

/**
 * The Content-Type to send for a picked file, or why it cannot be sent. Browsers label .m4a as
 * audio/x-m4a; the API knows it as audio/mp4. The API checks the real bytes either way.
 */
export function mediaUpload(file: {
  type: string;
  size: number;
}): { contentType: string } | { error: 'type' | 'size' | 'empty' } {
  const type = file.type.split(';')[0]!.trim().toLowerCase();
  const spec = Object.hasOwn(MEDIA_TYPES, type) ? MEDIA_TYPES[type] : undefined;
  if (!spec) return { error: 'type' };
  if (file.size === 0) return { error: 'empty' };
  if (file.size > spec.maxBytes) return { error: 'size' };
  return { contentType: type === 'audio/x-m4a' ? 'audio/mp4' : type };
}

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

const EVIDENCE_URL = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?(\/\S*)?$/;

/** Whether a link may be shown as evidence: https only, as the API stores it. */
export const safeEvidenceUrl = (v: string | null): string | null =>
  v !== null && EVIDENCE_URL.test(v) ? v : null;

/**
 * Reads the competition form. Empty optional fields become null or 0; the API validates the rest
 * (an http:// or malformed link comes back as an error instead of being dropped silently).
 */
export function parseCompetition(form: { get(name: string): unknown }): CompetitionResult {
  const str = (name: string) => String(form.get(name) ?? '').trim();
  const opt = (name: string) => str(name) || null;
  const int = (name: string) => {
    const v = str(name);
    return v === '' ? null : Number(v);
  };
  return {
    event_name: str('event_name'),
    organizer: opt('organizer'),
    division: opt('division'),
    placement: int('placement'),
    matches_won: int('matches_won') ?? 0,
    matches_lost: int('matches_lost') ?? 0,
    evidence_url: opt('evidence_url'),
  };
}
