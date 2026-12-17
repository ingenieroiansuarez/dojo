/**
 * Chain adapters for the anchor worker (E01-04). Reads use plain JSON-RPC from @mas/vc. Writes:
 *
 * - local: Anvil (chain 31337) with its unlocked development account, through eth_sendTransaction,
 *   so no private key exists anywhere. The adapter refuses any other network.
 * - signed: viem signs with the ANCHOR_SIGNER_KEY secret (testnet, or Anvil in tests); see
 *   signer.ts. The signer must be the registry's issuer.
 */
import {
  ANCHOR_SELECTOR,
  ANCHORED_TOPIC,
  jsonRpc,
  networkOf,
  readAnchoredRoot,
  RpcError,
  type AnchorRegistry,
  type FetchLike,
} from '@mas/vc';
import { signingSender, TESTNETS, type TxSender } from './signer';

/** demoIssuer() */
const DEMO_ISSUER_SELECTOR = '0xabe11e45';
const HEX32 = /^[0-9a-f]{64}$/;
const TX_HASH = /^0x[0-9a-f]{64}$/;

export interface ChainReceipt {
  ok: boolean;
  blockNumber: number;
}

export interface ChainAnchorLog {
  txHash: string;
  blockNumber: number;
  root: string;
}

export interface AnchorChain {
  readonly registry: AnchorRegistry;
  send(batchId: string, root: string): Promise<string>;
  receipt(txHash: string): Promise<ChainReceipt | null>;
  head(): Promise<number>;
  rootOf(batchId: string): Promise<string | null>;
  /** The Anchored event for a batch id, if the registry ever emitted one. */
  findAnchor(batchId: string): Promise<ChainAnchorLog | null>;
}

function quantity(value: unknown): number {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value))
    throw new RpcError('rpc_bad_quantity');
  return Number(BigInt(value));
}

/** Reads demoIssuer() from the registry: the only address allowed to anchor there. */
async function registryIssuer(
  registry: AnchorRegistry,
  rpcUrl: string,
  fetchImpl?: FetchLike,
): Promise<string> {
  const opts = { fetch: fetchImpl };
  if ((await networkOf(rpcUrl, opts)) !== registry.network) throw new RpcError('rpc_wrong_network');
  const word = await jsonRpc<string>(
    rpcUrl,
    'eth_call',
    [{ to: registry.contract, data: DEMO_ISSUER_SELECTOR }, 'latest'],
    opts,
  );
  if (typeof word !== 'string' || !/^0x[0-9a-f]{64}$/i.test(word))
    throw new RpcError('registry_not_found');
  return `0x${word.slice(-40).toLowerCase()}`;
}

export class JsonRpcAnchorChain implements AnchorChain {
  private constructor(
    readonly registry: AnchorRegistry,
    private readonly rpcUrl: string,
    private readonly from: string,
    private readonly fetchImpl?: FetchLike,
    private readonly sender?: TxSender,
  ) {}

  /**
   * Signs with viem (testnet, or Anvil in tests). The signer must be the registry's issuer, and
   * the endpoint must serve the registry's network.
   */
  static async signed(
    registry: AnchorRegistry,
    rpcUrl: string,
    key: string,
    fetchImpl?: FetchLike,
  ): Promise<JsonRpcAnchorChain> {
    const allowed =
      (registry.kind === 'testnet' && (TESTNETS as readonly string[]).includes(registry.network)) ||
      (registry.kind === 'local' && registry.network === 'eip155:31337');
    if (!allowed) throw new Error('signed anchoring only on Anvil or a known testnet');
    const sender = signingSender(registry.network, rpcUrl, key);
    const issuer = await registryIssuer(registry, rpcUrl, fetchImpl);
    if (issuer !== sender.address) throw new Error('signer_not_registry_issuer');
    return new JsonRpcAnchorChain(registry, rpcUrl, issuer, fetchImpl, sender);
  }

  /** Connects to a local Anvil registry; checks the network and finds the issuer account. */
  static async local(
    registry: AnchorRegistry,
    rpcUrl: string,
    fetchImpl?: FetchLike,
  ): Promise<JsonRpcAnchorChain> {
    if (registry.kind !== 'local' || registry.network !== 'eip155:31337')
      throw new Error('the local adapter only sends to Anvil (eip155:31337)');
    const from = await registryIssuer(registry, rpcUrl, fetchImpl);
    return new JsonRpcAnchorChain(registry, rpcUrl, from, fetchImpl);
  }

  private call<T>(method: string, params: unknown[]): Promise<T> {
    return jsonRpc<T>(this.rpcUrl, method, params, { fetch: this.fetchImpl });
  }

  async send(batchId: string, root: string): Promise<string> {
    if (!HEX32.test(batchId) || !HEX32.test(root))
      throw new Error('batch id and root are 32-byte hex');
    const data = ANCHOR_SELECTOR + batchId + root;
    const tx = this.sender
      ? await this.sender.send({ to: this.registry.contract, data })
      : await this.call<string>('eth_sendTransaction', [
          { from: this.from, to: this.registry.contract, data },
        ]);
    if (typeof tx !== 'string' || !TX_HASH.test(tx.toLowerCase()))
      throw new RpcError('rpc_bad_tx_hash');
    return tx.toLowerCase();
  }

  async receipt(txHash: string): Promise<ChainReceipt | null> {
    const r = await this.call<{ status?: string; blockNumber?: string } | null>(
      'eth_getTransactionReceipt',
      [txHash],
    );
    if (!r || !r.blockNumber) return null;
    return { ok: r.status === '0x1', blockNumber: quantity(r.blockNumber) };
  }

  async head(): Promise<number> {
    return quantity(await this.call<string>('eth_blockNumber', []));
  }

  rootOf(batchId: string): Promise<string | null> {
    return readAnchoredRoot(this.registry, this.rpcUrl, batchId, { fetch: this.fetchImpl });
  }

  async findAnchor(batchId: string): Promise<ChainAnchorLog | null> {
    const logs = await this.call<
      { transactionHash: string; blockNumber: string; data: string; removed?: boolean }[]
    >('eth_getLogs', [
      {
        address: this.registry.contract,
        topics: [ANCHORED_TOPIC, `0x${batchId}`],
        fromBlock: '0x0',
        toBlock: 'latest',
      },
    ]);
    const log = Array.isArray(logs) ? logs.find((l) => !l.removed) : undefined;
    if (!log) return null;
    return {
      txHash: log.transactionHash.toLowerCase(),
      blockNumber: quantity(log.blockNumber),
      root: log.data.replace(/^0x/, '').toLowerCase(),
    };
  }
}
