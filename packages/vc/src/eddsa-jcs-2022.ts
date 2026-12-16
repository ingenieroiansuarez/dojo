/**
 * W3C Data Integrity EdDSA Cryptosuites v1.0, cryptosuite eddsa-jcs-2022 (W3C Recommendation).
 * https://www.w3.org/TR/vc-di-eddsa/#eddsa-jcs-2022
 *
 * hashData = SHA-256(JCS(proofConfig)) || SHA-256(JCS(unsecuredDocument)); the proof value is the
 * Ed25519 signature over hashData, base58btc multibase encoded.
 */
import { multibaseDecode, multibaseEncode } from './base58';
import { canonicalBytes } from './jcs';
import { sha256, type Signer, verifyEd25519 } from './keys';

export const CRYPTOSUITE = 'eddsa-jcs-2022';
const XSD_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export type JsonObject = { [key: string]: unknown };

export interface DataIntegrityProof extends JsonObject {
  type: 'DataIntegrityProof';
  cryptosuite: typeof CRYPTOSUITE;
  created?: string;
  verificationMethod: string;
  proofPurpose: string;
  proofValue?: string;
  '@context'?: unknown;
}

export interface ProofOptions {
  created: string;
  proofPurpose?: string;
  /** Copied from the document by default, as in the specification's examples. */
  context?: unknown;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function hashData(proofConfig: JsonObject, document: JsonObject): Promise<Uint8Array> {
  const [proofHash, docHash] = await Promise.all([
    sha256(canonicalBytes(proofConfig)),
    sha256(canonicalBytes(document)),
  ]);
  const out = new Uint8Array(64);
  out.set(proofHash, 0);
  out.set(docHash, 32);
  return out;
}

/** Returns a copy of the document with a DataIntegrityProof. The input is not modified. */
export async function createProof<T extends JsonObject>(
  unsecuredDocument: T,
  signer: Signer,
  options: ProofOptions,
): Promise<T & { proof: DataIntegrityProof }> {
  if ('proof' in unsecuredDocument) throw new Error('document already has a proof');
  if (!XSD_DATETIME.test(options.created))
    throw new Error('created must be an XML Schema dateTime');
  const context = options.context === undefined ? unsecuredDocument['@context'] : options.context;
  const proofConfig: DataIntegrityProof = {
    type: 'DataIntegrityProof',
    cryptosuite: CRYPTOSUITE,
    created: options.created,
    verificationMethod: signer.verificationMethod,
    proofPurpose: options.proofPurpose ?? 'assertionMethod',
    ...(context === undefined ? {} : { '@context': context }),
  };
  const signature = await signer.sign(await hashData(proofConfig, unsecuredDocument));
  return {
    ...unsecuredDocument,
    proof: { ...proofConfig, proofValue: multibaseEncode(signature) },
  };
}

export type ProofCheck =
  | { ok: true; proof: DataIntegrityProof }
  | { ok: false; reason: string; proof?: DataIntegrityProof };

/**
 * Verifies the proof's signature with the given public key. Trust in the key (who it belongs to,
 * when it was valid) is the caller's decision; see verifyCredential.
 */
export async function verifyProof(
  securedDocument: unknown,
  publicKeyMultibase: string,
  expectedProofPurpose = 'assertionMethod',
): Promise<ProofCheck> {
  if (!isObject(securedDocument)) return { ok: false, reason: 'document_not_object' };
  const { proof, ...unsecured } = securedDocument;
  if (!isObject(proof)) return { ok: false, reason: 'proof_missing' };
  const p = proof as DataIntegrityProof;
  if (p.type !== 'DataIntegrityProof' || p.cryptosuite !== CRYPTOSUITE) {
    return { ok: false, reason: 'proof_type_unsupported', proof: p };
  }
  if (p.proofPurpose !== expectedProofPurpose) {
    return { ok: false, reason: 'proof_purpose_mismatch', proof: p };
  }
  if (typeof p.verificationMethod !== 'string') {
    return { ok: false, reason: 'verification_method_missing', proof: p };
  }
  if (p.created !== undefined && (typeof p.created !== 'string' || !XSD_DATETIME.test(p.created))) {
    return { ok: false, reason: 'proof_created_invalid', proof: p };
  }
  if (typeof p.proofValue !== 'string')
    return { ok: false, reason: 'proof_value_missing', proof: p };
  const { proofValue, ...proofConfig } = p;
  if (proofConfig['@context'] !== undefined) {
    const docContext = unsecured['@context'];
    const proofContext = proofConfig['@context'];
    const asList = (v: unknown) => (Array.isArray(v) ? v : [v]);
    const d = asList(docContext);
    const c = asList(proofContext);
    const prefixMatches =
      c.length <= d.length && c.every((entry, i) => JSON.stringify(entry) === JSON.stringify(d[i]));
    if (!prefixMatches) return { ok: false, reason: 'proof_context_mismatch', proof: p };
  }
  let signature: Uint8Array;
  try {
    signature = multibaseDecode(proofValue);
  } catch {
    return { ok: false, reason: 'proof_value_malformed', proof: p };
  }
  let data: Uint8Array;
  try {
    data = await hashData(proofConfig, unsecured);
  } catch {
    return { ok: false, reason: 'not_canonicalizable', proof: p };
  }
  let valid: boolean;
  try {
    valid = await verifyEd25519(publicKeyMultibase, signature, data);
  } catch {
    return { ok: false, reason: 'public_key_invalid', proof: p };
  }
  return valid ? { ok: true, proof: p } : { ok: false, reason: 'signature_invalid', proof: p };
}
