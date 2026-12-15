/**
 * Verifiable Credentials Data Model 2.0 checks on top of the eddsa-jcs-2022 proof.
 *
 * Result states follow 08_BLOCKCHAIN/design.md: VERIFIED only when every check that can run passes
 * and the issuer key was published as active when the proof was created; INVALID when something is
 * provably wrong (tampering, bad signature, wrong window); UNKNOWN when the verifier lacks what it
 * needs to decide (issuer key list unavailable, unknown key, status service unreachable).
 */
import { publicKeyFromDidKeyVm } from './keys';
import { verifyProof, type DataIntegrityProof, type JsonObject } from './eddsa-jcs-2022';

export const VC_V2_CONTEXT = 'https://www.w3.org/ns/credentials/v2';
const XSD_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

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
    anchor: 'not_anchored';
  };
  issuer?: string;
  environment?: string;
  proof?: DataIntegrityProof;
}

export interface VerifyOptions {
  /** Keys the verifier trusts for the issuer. null or undefined means the list could not be fetched. */
  trustedKeys?: IssuerKey[] | null;
  now?: Date;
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
  if (typeof doc.validFrom !== 'string' || !XSD_DATETIME.test(doc.validFrom)) {
    problems.push('valid_from_invalid');
  }
  if (doc.validUntil !== undefined) {
    if (typeof doc.validUntil !== 'string' || !XSD_DATETIME.test(doc.validUntil)) {
      problems.push('valid_until_invalid');
    }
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
      anchor: 'not_anchored',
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
  if (typeof proof.created !== 'string' || !XSD_DATETIME.test(proof.created)) {
    return invalid('proof_created_invalid');
  }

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

  const now = options.now ?? new Date();
  const validFrom = new Date(credential.validFrom as string);
  const created = new Date(proof.created);
  if (now < validFrom) {
    result.checks.validity = 'not_yet_valid';
    return invalid('not_yet_valid');
  }
  if (typeof credential.validUntil === 'string' && now > new Date(credential.validUntil)) {
    result.checks.validity = 'expired';
    return invalid('expired');
  }
  result.checks.validity = 'ok';

  if (!options.trustedKeys) {
    result.checks.issuerKey = 'unavailable';
    result.reasons.push('issuer_keys_unavailable');
  } else if (!trusted) {
    result.checks.issuerKey = 'unknown';
    result.reasons.push('issuer_key_unknown');
  } else if (
    created < new Date(trusted.activeFrom) ||
    (trusted.retiredAt && created >= new Date(trusted.retiredAt))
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

  result.status = result.reasons.length === 0 ? 'VERIFIED' : 'UNKNOWN';
  return result;
}

/** What a holder exports (D02-14): the credential plus what an offline verifier needs. */
export interface CredentialBundle {
  format: 'mas-credential-bundle/1';
  credential: JsonObject;
  issuerKeys: IssuerKey[];
  /** Where the issuer publishes its key history, to cross-check issuerKeys. */
  issuerKeysUrl?: string;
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
