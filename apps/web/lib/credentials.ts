import type { AnchorRegistry, IssuerKey, JsonObject, VerificationResult } from '@mas/vc';

/** Shapes of the credential routes (07_API_CONTRACTS/openapi.json: Credential, IssuerKeys). */
export interface Credential {
  credential_id: string;
  promotion_id: string;
  discipline_code: string;
  scheme_code: string;
  level_code: string;
  stripes: number;
  academy_name: string;
  issued_at: string;
  verification_method: string;
  digest: string;
  document: JsonObject;
  anchor_status: 'not_batched' | 'pending' | 'anchored';
}

export interface IssuerKeys {
  issuer: string | null;
  keys: IssuerKey[];
  anchorRegistries: AnchorRegistry[];
}

export const MAX_INPUT_BYTES = 64 * 1024;

export type ParsedInput =
  | { ok: true; credential: unknown; bundleKeys: IssuerKey[] | null; anchor: unknown }
  | { ok: false; error: 'empty' | 'too_big' | 'not_json' };

/**
 * Reads what the person pasted or chose: a bare credential or an exported bundle. The bundle's own
 * key list is returned apart, never trusted: the page verifies against the issuer's published keys.
 */
export function parseInput(text: string): ParsedInput {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, error: 'empty' };
  if (new TextEncoder().encode(trimmed).length > MAX_INPUT_BYTES)
    return { ok: false, error: 'too_big' };
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'not_json' };
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    (value as { format?: unknown }).format === 'mas-credential-bundle/1'
  ) {
    const b = value as { credential?: unknown; issuerKeys?: unknown; anchor?: unknown };
    return {
      ok: true,
      credential: b.credential,
      bundleKeys: Array.isArray(b.issuerKeys) ? (b.issuerKeys as IssuerKey[]) : null,
      // The proof is checked, never trusted: only the issuer's published registries count.
      anchor: b.anchor,
    };
  }
  return { ok: true, credential: value, bundleKeys: null, anchor: undefined };
}

/** True when the bundle carries a key the issuer does not publish (a warning, not a verdict). */
export function bundleKeysDiffer(bundle: IssuerKey[] | null, published: IssuerKey[] | null) {
  if (!bundle || !published) return false;
  const known = new Set(published.map((k) => `${k.verificationMethod}|${k.publicKeyMultibase}`));
  return bundle.some((k) => !known.has(`${k.verificationMethod}|${k.publicKeyMultibase}`));
}

/** The rank facts of a credential subject, if it looks like ours (display only). */
export function subjectFacts(credential: unknown): {
  discipline: string;
  scheme_code: string;
  level_code: string;
  stripes: number;
  awardedOn: string;
  academy: string | null;
} | null {
  const s = (credential as { credentialSubject?: Record<string, unknown> } | null)
    ?.credentialSubject;
  if (!s || typeof s !== 'object') return null;
  const { discipline, rankScheme, rank, stripes, awardedOn, awardedBy } = s as Record<
    string,
    unknown
  >;
  if (
    typeof discipline !== 'string' ||
    typeof rankScheme !== 'string' ||
    typeof rank !== 'string' ||
    typeof stripes !== 'number' ||
    typeof awardedOn !== 'string'
  )
    return null;
  const academy =
    typeof awardedBy === 'object' && awardedBy !== null
      ? ((awardedBy as { name?: unknown }).name as string | undefined)
      : undefined;
  return {
    discipline,
    scheme_code: rankScheme,
    level_code: rank,
    stripes,
    awardedOn,
    academy: typeof academy === 'string' ? academy : null,
  };
}

export type { VerificationResult };
