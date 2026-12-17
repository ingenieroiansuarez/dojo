/**
 * Verifiable Credentials Data Model 2.0 checks on top of the eddsa-jcs-2022 proof.
 *
 * Result states follow 08_BLOCKCHAIN/design.md: VERIFIED only when every check that can run passes
 * and the issuer key was published as active when the proof was created; INVALID when something is
 * provably wrong (tampering, bad signature, wrong window); UNKNOWN when the verifier lacks what it
 * needs to decide (issuer key list unavailable, unknown key, status service unreachable).
 */
import { checkAnchor, credentialDigest, type AnchorChainRef, type AnchorProof } from './anchor';
import { publicKeyFromDidKeyVm } from './keys';
import { verifyProof, type DataIntegrityProof, type JsonObject } from './eddsa-jcs-2022';
import { findRegistry, type AnchorRegistry } from './rpc';

export const VC_V2_CONTEXT = 'https://www.w3.org/ns/credentials/v2';
const XSD_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Parses an XML Schema dateTime into epoch milliseconds, or null when it is not a real instant
 * (e.g. month 99). Date() alone would turn those into NaN, and every comparison with NaN is false,
 * which would silently skip a window check.
 */
function instant(value: unknown): number | null {
  if (typeof value !== 'string' || !XSD_DATETIME.test(value)) return null;
  const [, y, mo, d, h, mi, se] = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/
    .exec(value)!
    .map(Number);
  const daysInMonth = new Date(Date.UTC(y!, mo!, 0)).getUTCDate();
  if (mo! < 1 || mo! > 12 || d! < 1 || d! > daysInMonth || h! > 23 || mi! > 59 || se! > 59)
    return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export interface IssuerKey {
  verificationMethod: string;
  publicKeyMultibase: string;
  /** When the issuer started signing with this key (ISO dateTime). */
  activeFrom: string;
  /** When the issuer stopped signing with it; proofs created later are rejected. */
  retiredAt?: string | null;
  /** 'demo' marks a showcase issuer whose credentials have no official standing. */
  environment?: string;
}

export type VerificationStatus = 'VERIFIED' | 'INVALID' | 'UNKNOWN';

export interface VerificationResult {
  status: VerificationStatus;
  /** Machine-readable reasons, in the order they were found. Empty when VERIFIED. */
  reasons: string[];
  checks: {
    shape: 'ok' | 'failed';
    signature: 'ok' | 'failed' | 'not_checked';
    issuerKey: 'trusted' | 'retired' | 'unknown' | 'unavailable' | 'not_checked';
    validity: 'ok' | 'not_yet_valid' | 'expired' | 'not_checked';
    status: 'not_applicable' | 'unchecked';
    /**
     * not_anchored: no anchor proof given. pending: the batch has no chain reference yet.
     * anchored: the registry holds the batch root. mismatch: the proof is false or tampered.
     * unavailable: the registry list or the chain could not be read.
     */
    anchor: 'not_anchored' | 'pending' | 'anchored' | 'mismatch' | 'unavailable' | 'not_checked';
  };
  issuer?: string;
  environment?: string;
  proof?: DataIntegrityProof;
  /** Where the credential's batch root was found, when checks.anchor is anchored. */
  anchor?: AnchorChainRef;
}

export interface VerifyOptions {
  /** Keys the verifier trusts for the issuer. null or undefined means the list could not be fetched. */
  trustedKeys?: IssuerKey[] | null;
  now?: Date;
  /** The holder's anchor proof (bundle.anchor), if any. */
  anchorProof?: unknown;
  /** Registries the issuer publishes. null means the list could not be fetched. */
  anchorRegistries?: AnchorRegistry[] | null;
  /**
   * Reads the root the registry holds for a batch (null when none). Throwing means the chain could
   * not be read, which makes the answer UNKNOWN. Without it an anchored proof cannot be confirmed.
   */
  lookupRoot?: (registry: AnchorRegistry, batchId: string) => Promise<string | null>;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function issuerId(issuer: unknown): string | undefined {
  if (typeof issuer === 'string') return issuer;
  if (isObject(issuer) && typeof issuer.id === 'string') return issuer.id;
  return undefined;
}

function shapeProblems(doc: JsonObject): string[] {
  const problems: string[] = [];
  const context = doc['@context'];
  if (!Array.isArray(context) || context[0] !== VC_V2_CONTEXT) problems.push('context_invalid');
  const type = doc.type;
  if (!Array.isArray(type) || !type.includes('VerifiableCredential')) problems.push('type_invalid');
  if (!issuerId(doc.issuer)) problems.push('issuer_missing');
  if (instant(doc.validFrom) === null) problems.push('valid_from_invalid');
  if (doc.validUntil !== undefined && instant(doc.validUntil) === null) {
    problems.push('valid_until_invalid');
  }
  const subject = doc.credentialSubject;
  if (!isObject(subject) && !(Array.isArray(subject) && subject.length > 0)) {
    problems.push('subject_missing');
  }
  return problems;
}

export async function verifyCredential(
  credential: unknown,
  options: VerifyOptions = {},
): Promise<VerificationResult> {
  const result: VerificationResult = {
    status: 'UNKNOWN',
    reasons: [],
    checks: {
      shape: 'ok',
      signature: 'not_checked',
      issuerKey: 'not_checked',
      validity: 'not_checked',
      status: 'not_applicable',
      anchor: 'not_checked',
    },
  };
  const invalid = (reason: string) => {
    result.reasons.push(reason);
    result.status = 'INVALID';
    return result;
  };
  if (!isObject(credential)) {
    result.checks.shape = 'failed';
    return invalid('document_not_object');
  }
  const problems = shapeProblems(credential);
  if (problems.length > 0) {
    result.checks.shape = 'failed';
    result.reasons.push(...problems);
    result.status = 'INVALID';
    return result;
  }
  const issuer = issuerId(credential.issuer)!;
  result.issuer = issuer;

  const proof = credential.proof;
  if (!isObject(proof) || typeof proof.verificationMethod !== 'string') {
    return invalid('proof_missing');
  }
  const vm = proof.verificationMethod;
  if (!vm.startsWith(`${issuer}#`)) return invalid('verification_method_not_issuer');
  const created = instant(proof.created);
  if (created === null) return invalid('proof_created_invalid');

  // Signature first: tampering is reported as INVALID even when the key list is unavailable.
  const trusted = options.trustedKeys?.find((k) => k.verificationMethod === vm);
  const publicKey = trusted?.publicKeyMultibase ?? publicKeyFromDidKeyVm(vm);
  if (!publicKey) {
    result.checks.issuerKey = options.trustedKeys ? 'unknown' : 'unavailable';
    result.reasons.push(options.trustedKeys ? 'issuer_key_unknown' : 'issuer_keys_unavailable');
    return result;
  }
  const check = await verifyProof(credential, publicKey);
  if (!check.ok) {
    result.checks.signature = 'failed';
    if (check.proof) result.proof = check.proof;
    return invalid(check.reason);
  }
  result.checks.signature = 'ok';
  result.proof = check.proof;

  const now = (options.now ?? new Date()).getTime();
  const validFrom = instant(credential.validFrom)!;
  if (now < validFrom) {
    result.checks.validity = 'not_yet_valid';
    return invalid('not_yet_valid');
  }
  if (credential.validUntil !== undefined && now > instant(credential.validUntil)!) {
    result.checks.validity = 'expired';
    return invalid('expired');
  }
  result.checks.validity = 'ok';

  if (!options.trustedKeys) {
    result.checks.issuerKey = 'unavailable';
    result.reasons.push('issuer_keys_unavailable');
  } else if (
    !trusted ||
    instant(trusted.activeFrom) === null ||
    (trusted.retiredAt != null && instant(trusted.retiredAt) === null)
  ) {
    // A key entry with unreadable dates cannot vouch for anything.
    result.checks.issuerKey = 'unknown';
    result.reasons.push('issuer_key_unknown');
  } else if (
    created < instant(trusted.activeFrom)! ||
    (trusted.retiredAt != null && created >= instant(trusted.retiredAt)!)
  ) {
    result.checks.issuerKey = 'retired';
    return invalid('issuer_key_not_active_at_issuance');
  } else {
    result.checks.issuerKey = 'trusted';
    if (trusted.environment) result.environment = trusted.environment;
  }

  if (credential.credentialStatus !== undefined) {
    // Status lists arrive with E01-05; until then a credential that declares one cannot be VERIFIED.
    result.checks.status = 'unchecked';
    result.reasons.push('status_unchecked');
  }

  const anchorFailure = await checkCredentialAnchor(credential, options, result);
  if (anchorFailure) return invalid(anchorFailure);

  result.status = result.reasons.length === 0 ? 'VERIFIED' : 'UNKNOWN';
  return result;
}

/**
 * Anchor step (08_BLOCKCHAIN/design.md). Runs only after the signature is valid. Returns a reason
 * when the proof is provably false (INVALID); pushes a reason for UNKNOWN when it cannot decide.
 */
async function checkCredentialAnchor(
  credential: JsonObject,
  options: VerifyOptions,
  result: VerificationResult,
): Promise<string | undefined> {
  const proof = options.anchorProof;
  if (proof === undefined || proof === null) {
    result.checks.anchor = 'not_anchored';
    return undefined;
  }
  const digest = await credentialDigest(credential);
  const offChain = await checkAnchor(proof, digest, undefined);
  if (offChain.status === 'mismatch') {
    result.checks.anchor = 'mismatch';
    return offChain.reason;
  }
  if (offChain.status === 'not_anchored') {
    result.checks.anchor = 'pending';
    return undefined;
  }
  const chain = (proof as AnchorProof).chain!;
  if (!options.anchorRegistries) {
    result.checks.anchor = 'unavailable';
    result.reasons.push('anchor_registries_unavailable');
    return undefined;
  }
  const registry = findRegistry(options.anchorRegistries, chain);
  if (!registry) {
    // Anyone can deploy a contract holding any root: only the issuer's own registries count.
    result.checks.anchor = 'mismatch';
    return 'anchor_registry_unknown';
  }
  if (registry.kind !== chain.kind) {
    result.checks.anchor = 'mismatch';
    return 'anchor_network_kind_differs';
  }
  let onChainRoot: string | null | undefined;
  try {
    onChainRoot = options.lookupRoot
      ? await options.lookupRoot(registry, (proof as AnchorProof).batchId)
      : undefined;
  } catch {
    onChainRoot = undefined;
  }
  const onChain = await checkAnchor(proof, digest, onChainRoot);
  if (onChain.status === 'anchored') {
    result.checks.anchor = 'anchored';
    result.anchor = { ...onChain.chain, kind: registry.kind };
    return undefined;
  }
  if (onChain.status === 'mismatch') {
    result.checks.anchor = 'mismatch';
    return onChain.reason;
  }
  result.checks.anchor = 'unavailable';
  result.reasons.push('anchor_lookup_unavailable');
  return undefined;
}

/** What a holder exports (D02-14): the credential plus what an offline verifier needs. */
export interface CredentialBundle {
  format: 'mas-credential-bundle/1';
  credential: JsonObject;
  issuerKeys: IssuerKey[];
  /** Where the issuer publishes its key history, to cross-check issuerKeys. */
  issuerKeysUrl?: string;
  /** Merkle proof that the credential is in an anchored batch (E01-04); absent before batching. */
  anchor?: AnchorProof;
  /** The issuer's anchor registries, to cross-check against issuerKeysUrl like the keys. */
  anchorRegistries?: AnchorRegistry[];
  instructions: Record<string, string>;
}

export function isCredentialBundle(value: unknown): value is CredentialBundle {
  return (
    isObject(value) &&
    value.format === 'mas-credential-bundle/1' &&
    isObject(value.credential) &&
    Array.isArray(value.issuerKeys)
  );
}
