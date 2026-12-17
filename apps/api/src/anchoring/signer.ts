/**
 * Transaction signing for anchoring on a testnet (E01-04 part 2). Ian chose viem (2026-12-17)
 * over hand-rolled secp256k1/keccak, which 08_BLOCKCHAIN/design.md rules out.
 *
 * Only Anvil and known testnets: a mainnet chain id is refused here, in the config and in the
 * database (anchor_registry). The key comes from the ANCHOR_SIGNER_KEY secret, belongs to a wallet
 * used for nothing else, holds faucet funds only, and is never logged: errors are reduced to their
 * class name before anything is written, because viem messages can echo the RPC URL.
 */
import { createPublicClient, createWalletClient, http, type Chain, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { anvil, baseSepolia, polygonAmoy, sepolia } from 'viem/chains';

const CHAINS: Record<string, Chain> = {
  'eip155:31337': anvil,
  'eip155:84532': baseSepolia,
  'eip155:80002': polygonAmoy,
  'eip155:11155111': sepolia,
};

export const TESTNETS = ['eip155:84532', 'eip155:80002', 'eip155:11155111'] as const;

/** Public block explorers, to check a transaction independently. */
export const EXPLORERS: Record<string, string> = {
  'eip155:84532': 'https://sepolia.basescan.org',
  'eip155:80002': 'https://amoy.polygonscan.com',
  'eip155:11155111': 'https://sepolia.etherscan.io',
};

const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/;

export function chainFor(network: string): Chain {
  const chain = CHAINS[network];
  if (!chain) throw new Error(`${network} is not an allowed anchoring network (no mainnet in V1)`);
  return chain;
}

export function isSignerKey(value: unknown): value is Hex {
  return typeof value === 'string' && PRIVATE_KEY.test(value);
}

export interface SentTransaction {
  hash: string;
}

export interface TxSender {
  /** Lowercase address that signs. */
  readonly address: string;
  send(tx: { to?: string; data: string }): Promise<string>;
  /** Gas used and the fees actually charged, for the benchmark. */
  costOf(hash: string): Promise<TxCost>;
}

export interface TxCost {
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  blockNumber: bigint;
  /** OP-stack chains (Base) also charge an L1 data fee, reported on the receipt; 0 elsewhere. */
  l1Fee: bigint;
  /**
   * OP-stack operator fee parameters are on the receipt but their formula changes between network
   * upgrades, so it is not computed: true means a non-zero operator fee is not in the total.
   */
  operatorFeeUnaccounted: boolean;
}

function toBig(v: unknown): bigint {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(v);
  if (typeof v === 'string' && v !== '') return BigInt(v);
  return 0n;
}

/** Reads the extra OP-stack fee fields from a receipt, whether viem formatted them or not. */
export function opStackFees(receipt: object): { l1Fee: bigint; operatorFeeUnaccounted: boolean } {
  const r = receipt as Record<string, unknown>;
  const scalar = toBig(r.operatorFeeScalar);
  const constant = toBig(r.operatorFeeConstant);
  return { l1Fee: toBig(r.l1Fee), operatorFeeUnaccounted: scalar !== 0n || constant !== 0n };
}

export function signingSender(network: string, rpcUrl: string, key: string): TxSender {
  if (!isSignerKey(key)) throw new Error('ANCHOR_SIGNER_KEY must be a 32-byte hex private key');
  const chain = chainFor(network);
  const account = privateKeyToAccount(key);
  const transport = http(rpcUrl, { retryCount: 2, timeout: 20_000 });
  const wallet = createWalletClient({ account, chain, transport });
  const reader = createPublicClient({ chain, transport });
  return {
    address: account.address.toLowerCase(),
    async send({ to, data }) {
      const hash = await wallet.sendTransaction({
        account,
        chain,
        to: to as Hex | undefined,
        data: data as Hex,
      });
      return hash.toLowerCase();
    },
    async costOf(hash) {
      const r = await reader.waitForTransactionReceipt({ hash: hash as Hex, timeout: 120_000 });
      return {
        gasUsed: r.gasUsed,
        effectiveGasPrice: r.effectiveGasPrice,
        blockNumber: r.blockNumber,
        ...opStackFees(r),
      };
    },
  };
}
