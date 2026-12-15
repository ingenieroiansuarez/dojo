/**
 * Ed25519 keys as Multikey (multicodec ed25519-pub 0xed01, ed25519-priv 0x8026) and did:key.
 * Uses WebCrypto only, so the same code runs in Node 22 and in browsers.
 */
import { multibaseDecode, multibaseEncode } from './base58';

const PUB_PREFIX = [0xed, 0x01];
const PRIV_PREFIX = [0x80, 0x26];
// PKCS#8 wrapper for a raw 32-byte Ed25519 seed (RFC 8410).
const PKCS8_PREFIX = [
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

function subtle() {
  const c = globalThis.crypto;
  if (!c?.subtle) throw new Error('WebCrypto is not available');
  return c.subtle;
}

function withPrefix(prefix: number[], body: Uint8Array): Uint8Array {
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix, 0);
  out.set(body, prefix.length);
  return out;
}

function stripPrefix(prefix: number[], bytes: Uint8Array, length: number, what: string) {
  if (bytes.length !== prefix.length + length || prefix.some((b, i) => bytes[i] !== b)) {
    throw new Error(`not an Ed25519 ${what} multikey`);
  }
  return bytes.slice(prefix.length);
}

export function publicKeyFromMultibase(publicKeyMultibase: string): Uint8Array {
  return stripPrefix(PUB_PREFIX, multibaseDecode(publicKeyMultibase), 32, 'public');
}

export function publicKeyToMultibase(raw: Uint8Array): string {
  if (raw.length !== 32) throw new Error('Ed25519 public key must be 32 bytes');
  return multibaseEncode(withPrefix(PUB_PREFIX, raw));
}

export function seedFromSecretMultibase(secretKeyMultibase: string): Uint8Array {
  return stripPrefix(PRIV_PREFIX, multibaseDecode(secretKeyMultibase), 32, 'secret');
}

export function seedToSecretMultibase(seed: Uint8Array): string {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  return multibaseEncode(withPrefix(PRIV_PREFIX, seed));
}

/** did:key for an Ed25519 key and the matching verification method id. */
export function didKeyFor(publicKeyMultibase: string): { did: string; verificationMethod: string } {
  publicKeyFromMultibase(publicKeyMultibase);
  const did = `did:key:${publicKeyMultibase}`;
  return { did, verificationMethod: `${did}#${publicKeyMultibase}` };
}

/** Resolves a did:key verification method to its public key, or returns null if it is not one. */
export function publicKeyFromDidKeyVm(verificationMethod: string): string | null {
  const match = /^did:key:(z6Mk[1-9A-HJ-NP-Za-km-z]+)#(z6Mk[1-9A-HJ-NP-Za-km-z]+)$/.exec(
    verificationMethod,
  );
  if (!match || match[1] !== match[2]) return null;
  try {
    publicKeyFromMultibase(match[1]!);
    return match[1]!;
  } catch {
    return null;
  }
}

export interface Signer {
  publicKeyMultibase: string;
  did: string;
  verificationMethod: string;
  sign(data: Uint8Array): Promise<Uint8Array>;
}

export async function signerFromSeed(seed: Uint8Array): Promise<Signer> {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const key = await subtle().importKey(
    'pkcs8',
    new Uint8Array(withPrefix(PKCS8_PREFIX, seed)),
    { name: 'Ed25519' },
    true,
    ['sign'],
  );
  const jwk = await subtle().exportKey('jwk', key);
  if (!jwk.x) throw new Error('could not derive the public key');
  const raw = base64UrlDecode(jwk.x);
  const publicKeyMultibase = publicKeyToMultibase(raw);
  const { did, verificationMethod } = didKeyFor(publicKeyMultibase);
  return {
    publicKeyMultibase,
    did,
    verificationMethod,
    async sign(data) {
      return new Uint8Array(await subtle().sign({ name: 'Ed25519' }, key, new Uint8Array(data)));
    },
  };
}

export async function signerFromSecretMultibase(secretKeyMultibase: string): Promise<Signer> {
  return signerFromSeed(seedFromSecretMultibase(secretKeyMultibase));
}

export function generateSeed(): Uint8Array {
  const seed = new Uint8Array(32);
  globalThis.crypto.getRandomValues(seed);
  return seed;
}

export async function verifyEd25519(
  publicKeyMultibase: string,
  signature: Uint8Array,
  data: Uint8Array,
): Promise<boolean> {
  if (signature.length !== 64) return false;
  const key = await subtle().importKey(
    'raw',
    new Uint8Array(publicKeyFromMultibase(publicKeyMultibase)),
    { name: 'Ed25519' },
    false,
    ['verify'],
  );
  return subtle().verify({ name: 'Ed25519' }, key, new Uint8Array(signature), new Uint8Array(data));
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest('SHA-256', new Uint8Array(bytes)));
}

function base64UrlDecode(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
