/**
 * Read-only access to the anchor registry over Ethereum JSON-RPC, with plain fetch and no library:
 * reading needs no signature, so verifiers stay dependency-free. Selectors are pinned to the
 * contract ABI by contracts/test/CredentialAnchorRegistry.t.sol.
 */

/** roots(bytes32) */
export const ROOTS_SELECTOR = '0xae6dead7';
/** anchor(bytes32,bytes32) */
export const ANCHOR_SELECTOR = '0xa21f3c6a';
/** topic0 of Anchored(bytes32 indexed batchId, bytes32 root) */
export const ANCHORED_TOPIC = '0xa34b8972ff170527846956acf8a20640ac6f8829b9c748bb92ccccddd797c1f8';

const HEX32 = /^[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO32 = '0'.repeat(64);

/** A registry contract the issuer publishes as its own (D08-07); proofs naming others are rejected. */
export interface AnchorRegistry {
  /** CAIP-2, e.g. eip155:84532 */
  network: string;
  kind: 'testnet' | 'local';
  contract: string;
  /** Public read-only JSON-RPC endpoint a verifier may use. */
  rpcUrl?: string | null;
  activeFrom?: string;
  retiredAt?: string | null;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class RpcError extends Error {
  override name = 'RpcError';
}

let nextId = 1;

export async function jsonRpc<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  options: { fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<T> {
  const doFetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  try {
    const res = await doFetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
      signal: controller.signal,
    });
    if (!res.ok) throw new RpcError(`rpc_http_${res.status}`);
    const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
    if (body.error) throw new RpcError(`rpc_error_${body.error.code ?? 'unknown'}`);
    if (body.result === undefined) throw new RpcError('rpc_no_result');
    return body.result;
  } catch (err) {
    if (err instanceof RpcError) throw err;
    throw new RpcError('rpc_unreachable');
  } finally {
    clearTimeout(timer);
  }
}

/** eip155:<decimal chain id> for the endpoint. */
export async function networkOf(
  rpcUrl: string,
  options: { fetch?: FetchLike } = {},
): Promise<string> {
  const id = await jsonRpc<string>(rpcUrl, 'eth_chainId', [], options);
  if (typeof id !== 'string' || !/^0x[0-9a-f]+$/i.test(id)) throw new RpcError('rpc_bad_chain_id');
  return `eip155:${BigInt(id).toString(10)}`;
}

export function isAddress(value: unknown): value is string {
  return typeof value === 'string' && ADDRESS.test(value);
}

/**
 * Reads roots(batchId) from the registry at the latest block. Returns the root as lowercase hex
 * without 0x, or null when the registry holds none. Throws RpcError when the endpoint cannot
 * answer or serves another network (a verifier must then answer UNKNOWN).
 */
export async function readAnchoredRoot(
  registry: Pick<AnchorRegistry, 'network' | 'contract'>,
  rpcUrl: string,
  batchId: string,
  options: { fetch?: FetchLike } = {},
): Promise<string | null> {
  if (!HEX32.test(batchId)) throw new RpcError('bad_batch_id');
  if (!isAddress(registry.contract)) throw new RpcError('bad_contract');
  if ((await networkOf(rpcUrl, options)) !== registry.network)
    throw new RpcError('rpc_wrong_network');
  const out = await jsonRpc<string>(
    rpcUrl,
    'eth_call',
    [{ to: registry.contract, data: ROOTS_SELECTOR + batchId }, 'latest'],
    options,
  );
  if (typeof out !== 'string' || !/^0x[0-9a-f]{64}$/i.test(out))
    throw new RpcError('rpc_bad_result');
  const root = out.slice(2).toLowerCase();
  return root === ZERO32 ? null : root;
}

/** Finds the registry a proof's chain reference names, comparing addresses case-insensitively. */
export function findRegistry(
  registries: readonly AnchorRegistry[],
  ref: { network: string; contract: string },
): AnchorRegistry | undefined {
  return registries.find(
    (r) =>
      r.network === ref.network &&
      typeof ref.contract === 'string' &&
      r.contract.toLowerCase() === ref.contract.toLowerCase(),
  );
}
