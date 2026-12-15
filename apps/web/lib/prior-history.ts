/** E01-02 prior martial history (types, form parsing and what each role may attest). */
import type { Rank } from './progress';

export const TRUST_LEVELS = ['self_declared', 'corroborated', 'verified', 'certified'] as const;
export type TrustLevel = (typeof TRUST_LEVELS)[number];
export const ATTESTATION_KINDS = ['testimony', 'verification', 'certification'] as const;
export type AttestationKind = (typeof ATTESTATION_KINDS)[number];

export interface HistoryEvidence {
  evidence_id: string;
  kind: 'link' | 'document';
  label: string | null;
  url: string | null;
  content_type: string | null;
  byte_size: number | null;
  created_at: string;
}

export interface HistoryClaim {
  claim_id: string;
  identity_id: string;
  kind: 'rank' | 'training';
  discipline_code: string;
  rank: Rank | null;
  awarded_on: string | null;
  started_on: string | null;
  ended_on: string | null;
  academy_label: string | null;
  master_label: string | null;
  country_code: string | null;
  notes: string | null;
  trust_level: TrustLevel;
  evidence: HistoryEvidence[];
  attestations: {
    kind: AttestationKind;
    academy_name: string;
    claim_version: number;
    current: boolean;
    note: string | null;
    attested_at: string;
  }[];
  shares: { affiliation_id: string; academy_name: string; shared_at: string }[];
  version: number;
  created_at: string;
  updated_at: string;
}

/** Same limits as the API: certificate photos or PDFs up to 5 MB, at most 10 pieces per claim. */
export const EVIDENCE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
export const EVIDENCE_ACCEPT = EVIDENCE_TYPES.join(',');
export const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;
export const MAX_EVIDENCE = 10;

export function evidenceUpload(file: {
  type: string;
  size: number;
}): { contentType: string } | { error: 'type' | 'size' | 'empty' } {
  const type = file.type.toLowerCase();
  if (!EVIDENCE_TYPES.includes(type)) return { error: 'type' };
  if (file.size === 0) return { error: 'empty' };
  if (file.size > EVIDENCE_MAX_BYTES) return { error: 'size' };
  return { contentType: type };
}

const COUNTRY = /^[A-Z]{2}$/;
const RANK = /^([a-z][a-z0-9_]{1,31})\|([a-z][a-z0-9_]{1,31})\|(\d{1,2})$/;

/**
 * Reads the claim form into the API body (without ids). Empty optional fields are left out; the
 * API validates the rest, so a bad rank or date comes back as an error instead of being dropped.
 */
export function parseClaim(
  form: { get(name: string): unknown },
  kind: 'rank' | 'training',
): Record<string, unknown> {
  const str = (name: string) => String(form.get(name) ?? '').trim();
  const opt = (name: string) => str(name) || undefined;
  const country = str('country_code').toUpperCase();
  const common = {
    academy_label: opt('academy_label'),
    master_label: opt('master_label'),
    country_code: COUNTRY.test(country) ? country : undefined,
    notes: opt('notes'),
  };
  if (kind === 'rank') {
    const m = RANK.exec(str('rank'));
    return {
      ...common,
      rank: m ? { scheme_code: m[1], level_code: m[2], stripes: Number(m[3]) } : undefined,
      awarded_on: opt('awarded_on'),
    };
  }
  return { ...common, started_on: opt('started_on'), ended_on: opt('ended_on') };
}

/**
 * What the caller's roles in the academy allow on a claim, as the API enforces it: owners only
 * testify; instructors also verify a claim with evidence; master issuers also certify a rank
 * claim this academy verified. Kinds already given for this version are not offered again.
 */
export function attestationsOffered(
  roles: readonly string[],
  claim: Pick<HistoryClaim, 'kind' | 'evidence' | 'attestations'>,
): AttestationKind[] {
  const done = new Set(claim.attestations.filter((a) => a.current).map((a) => a.kind));
  const out: AttestationKind[] = [];
  const teaching = roles.some((r) => ['owner', 'instructor', 'master_issuer'].includes(r));
  const instructs = roles.some((r) => ['instructor', 'master_issuer'].includes(r));
  if (teaching && !done.has('testimony')) out.push('testimony');
  if (instructs && claim.evidence.length > 0 && !done.has('verification')) out.push('verification');
  if (
    roles.includes('master_issuer') &&
    claim.kind === 'rank' &&
    done.has('verification') &&
    !done.has('certification')
  )
    out.push('certification');
  return out;
}
