/**
 * Batch anchoring of signed credentials (08_BLOCKCHAIN/design.md, E01-04).
 *
 * leaf  = SHA-256(LEAF_DOMAIN || nonce(32 bytes, random per credential) || digest(32 bytes))
 * node  = SHA-256(NODE_DOMAIN || left || right)
 *
 * `digest` is SHA-256 of the JCS canonical form of the signed credential. The random nonce makes a
 * leaf unguessable even for someone who knows the credential's contents, so nothing on chain can be
 * matched to a person or a rank. Distinct one-byte domains for leaves and nodes rule out passing an
 * inner node off as a leaf (second preimage). An odd node at the end of a level is promoted
 * unchanged. Only the root and a random batch id go on chain; the holder gets nonce and proof.
 */
import { toHex } from './base58';
import { canonicalBytes } from './jcs';
import { sha256 } from './keys';

const LEAF_DOMAIN = 0x00;
const NODE_DOMAIN = 0x01;
const HEX32 = /^[0-9a-f]{64}$/;

export const ANCHOR_SCHEME = 'mas-merkle-sha256/1';

export interface MerkleStep {
  /** Side of the sibling relative to the running hash. */
  position: 'left' | 'right';
  hash: string;
}

/** What the holder keeps to prove their credential was in an anchored batch. */
export interface AnchorProof {
  scheme: typeof ANCHOR_SCHEME;
  batchId: string;
  nonce: string;
  digest: string;
  path: MerkleStep[];
  root: string;
  /** Where the root was published; null while the batch is not anchored yet. */
  chain: AnchorChainRef | null;
}

export interface AnchorChainRef {
  /** CAIP-2 id, e.g. eip155:84532 (Base Sepolia) or eip155:31337 (local Anvil). */
  network: string;
  /** testnet or local: never mainnet in V1. */
  kind: 'testnet' | 'local';
  contract: string;
  txHash: string;
  blockNumber: number;
}

function fromHex(hex: string): Uint8Array {
  if (!HEX32.test(hex)) throw new Error('expected 32 bytes as lowercase hex');
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function hashWith(domain: number, ...parts: Uint8Array[]): Promise<Uint8Array> {
  const out = new Uint8Array(1 + parts.reduce((n, p) => n + p.length, 0));
  out[0] = domain;
  let at = 1;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return sha256(out);
}

/** SHA-256 of the JCS canonical form of the signed credential (proof included), as hex. */
export async function credentialDigest(signedCredential: unknown): Promise<string> {
  return toHex(await sha256(canonicalBytes(signedCredential)));
}

export async function merkleLeaf(nonceHex: string, digestHex: string): Promise<string> {
  return toHex(await hashWith(LEAF_DOMAIN, fromHex(nonceHex), fromHex(digestHex)));
}

async function node(left: string, right: string): Promise<string> {
  return toHex(await hashWith(NODE_DOMAIN, fromHex(left), fromHex(right)));
}

/** Builds the tree for leaves in the given order; returns the root and one path per leaf. */
export async function buildMerkleTree(
  leaves: string[],
): Promise<{ root: string; paths: MerkleStep[][] }> {
  if (leaves.length === 0) throw new Error('a batch needs at least one leaf');
  for (const l of leaves) fromHex(l);
  const paths: MerkleStep[][] = leaves.map(() => []);
  // positions[i] = index of leaf i's running node in the current level
  let positions = leaves.map((_, i) => i);
  let level = [...leaves];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) next.push(await node(level[i]!, level[i + 1]!));
      else next.push(level[i]!);
    }
    positions = positions.map((p, leaf) => {
      const sibling = p % 2 === 0 ? p + 1 : p - 1;
      if (sibling < level.length) {
        paths[leaf]!.push({ position: p % 2 === 0 ? 'right' : 'left', hash: level[sibling]! });
      }
      return Math.floor(p / 2);
    });
    level = next;
  }
  return { root: level[0]!, paths };
}

/** Random 32-byte nonce as lowercase hex. */
export function newNonce(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function newBatchId(): string {
  return newNonce();
}

/** Recomputes the root from nonce, digest and path. */
export async function rootFromProof(
  proof: Pick<AnchorProof, 'nonce' | 'digest' | 'path'>,
): Promise<string> {
  let running = await merkleLeaf(proof.nonce, proof.digest);
  for (const step of proof.path) {
    if (step.position !== 'left' && step.position !== 'right') throw new Error('bad step');
    running =
      step.position === 'right' ? await node(running, step.hash) : await node(step.hash, running);
  }
  return running;
}

export type AnchorCheck =
  | { status: 'anchored'; chain: AnchorChainRef }
  | { status: 'not_anchored' }
  | { status: 'mismatch'; reason: string }
  | { status: 'unknown'; reason: string };

/**
 * Checks an anchor proof against the credential's own digest and against the root that a chain
 * lookup returned. `onChainRoot` is what the registry holds for proof.batchId: undefined when the
 * lookup could not be made (UNKNOWN, never anchored), null when the chain has no root for it.
 */
export async function checkAnchor(
  proof: unknown,
  credentialDigest: string,
  onChainRoot: string | null | undefined,
): Promise<AnchorCheck> {
  if (proof === undefined || proof === null) return { status: 'not_anchored' };
  const p = proof as Partial<AnchorProof>;
  if (
    p.scheme !== ANCHOR_SCHEME ||
    typeof p.batchId !== 'string' ||
    !HEX32.test(p.batchId) ||
    typeof p.nonce !== 'string' ||
    !HEX32.test(p.nonce) ||
    typeof p.root !== 'string' ||
    !HEX32.test(p.root) ||
    !Array.isArray(p.path) ||
    p.path.length > 64 ||
    !p.path.every(
      (s) =>
        s &&
        (s.position === 'left' || s.position === 'right') &&
        typeof s.hash === 'string' &&
        HEX32.test(s.hash),
    )
  )
    return { status: 'mismatch', reason: 'anchor_proof_malformed' };
  if (p.digest !== credentialDigest)
    return { status: 'mismatch', reason: 'anchor_digest_mismatch' };
  const root = await rootFromProof({ nonce: p.nonce, digest: p.digest, path: p.path });
  if (root !== p.root) return { status: 'mismatch', reason: 'anchor_path_invalid' };
  if (!p.chain) return { status: 'not_anchored' };
  if (
    typeof p.chain !== 'object' ||
    typeof p.chain.network !== 'string' ||
    !/^eip155:[0-9]+$/.test(p.chain.network) ||
    typeof p.chain.contract !== 'string' ||
    typeof p.chain.txHash !== 'string'
  )
    return { status: 'mismatch', reason: 'anchor_proof_malformed' };
  if (p.chain.kind !== 'testnet' && p.chain.kind !== 'local')
    return { status: 'mismatch', reason: 'anchor_network_unsupported' };
  if (onChainRoot === undefined) return { status: 'unknown', reason: 'anchor_lookup_unavailable' };
  if (onChainRoot === null) return { status: 'mismatch', reason: 'anchor_root_not_on_chain' };
  if (onChainRoot.toLowerCase().replace(/^0x/, '') !== root)
    return { status: 'mismatch', reason: 'anchor_root_differs' };
  return { status: 'anchored', chain: p.chain };
}
