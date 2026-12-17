/**
 * Anchoring benchmark (08_BLOCKCHAIN/design.md, D08-06, D02-12): anchors synthetic batches of
 * 1, 10 and 100 leaves and records gas, fee per credential, time to receipt, time to the required
 * confirmations and RPC failures. Leaves are random (synthetic digests, no credential, no
 * person), so the benchmark never touches the database or real data.
 *
 * A mainnet cost is only an estimate under the gas price and ETH price you pass in; it is
 * reported apart and never measured, because V1 never sends to mainnet.
 */
import {
  buildMerkleTree,
  merkleLeaf,
  networkOf,
  newBatchId,
  newNonce,
  rootFromProof,
  type AnchorRegistry,
} from '@mas/vc';
import { JsonRpcAnchorChain } from './chain';
import { deploySignedRegistry } from './deploy-local';
import { EXPLORERS, signingSender, TESTNETS } from './signer';

export interface BenchmarkPlanItem {
  size: number;
  count: number;
}

export interface BenchmarkOptions {
  rpcUrl: string;
  key: string;
  /** An existing registry whose issuer is the key; omitted, a dedicated one is deployed. */
  contract?: string;
  plan: BenchmarkPlanItem[];
  confirmations: number;
  pollMs?: number;
  timeoutMs?: number;
  mainnet?: { gasPriceGwei: number; ethUsd: number };
}

export interface BenchmarkRow {
  size: number;
  txHash: string | null;
  gasUsed: string | null;
  effectiveGasPriceWei: string | null;
  /** gasUsed x effectiveGasPrice (L2 execution on rollups). */
  executionFeeWei: string | null;
  /** L1 data-publication fee charged by OP-stack rollups such as Base; 0 on other chains. */
  l1DataFeeWei: string | null;
  /** executionFeeWei + l1DataFeeWei: what the signer paid, minus any unaccounted operator fee. */
  feeWei: string | null;
  operatorFeeUnaccounted: boolean;
  feePerCredentialWei: string | null;
  receiptMs: number | null;
  finalityMs: number | null;
  rpcFailures: number;
  rootVerified: boolean;
  error: string | null;
}

export interface BenchmarkReport {
  scheme: 'mas-anchor-benchmark/1';
  network: string;
  kind: 'testnet' | 'local';
  contract: string;
  deployTxHash: string | null;
  /** Block explorer to check each txHash independently (testnets only). */
  explorer: string | null;
  confirmations: number;
  startedAt: string;
  finishedAt: string;
  synthetic: true;
  rows: BenchmarkRow[];
  summary: {
    size: number;
    batches: number;
    failed: number;
    avgGasUsed: number | null;
    /** Execution plus L1 data fee (see BenchmarkRow.feeWei). */
    avgFeePerCredentialWei: string | null;
    /** True if any batch had a non-zero OP-stack operator fee left out of the fee. */
    operatorFeeUnaccounted: boolean;
    medianReceiptMs: number | null;
    medianFinalityMs: number | null;
    rpcFailures: number;
    mainnetEstimateUsdPerCredential: number | null;
  }[];
  mainnetAssumptions: { gasPriceGwei: number; ethUsd: number } | null;
}

/** Parses "1x30,10x3,100x1" (batch size x number of batches). */
export function parsePlan(text: string): BenchmarkPlanItem[] {
  const plan = text.split(',').map((part) => {
    const m = /^\s*(\d+)x(\d+)\s*$/.exec(part);
    if (!m) throw new Error(`bad plan item "${part}" (expected SIZExCOUNT)`);
    return { size: Number(m[1]), count: Number(m[2]) };
  });
  for (const p of plan) {
    if (p.size < 1 || p.size > 1024 || p.count < 1 || p.count > 100)
      throw new Error('batch size must be 1..1024 and count 1..100');
  }
  return plan;
}

function errorCode(err: unknown): string {
  if (err instanceof Error && (err.name === 'RpcError' || /^[a-z_]+$/.test(err.message)))
    return err.message.slice(0, 100);
  return (err instanceof Error ? err.name : 'Error').slice(0, 100);
}

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};

export async function runBenchmark(
  options: BenchmarkOptions,
  log: (line: string) => void = () => undefined,
): Promise<BenchmarkReport> {
  const network = await networkOf(options.rpcUrl);
  const kind: 'testnet' | 'local' = (TESTNETS as readonly string[]).includes(network)
    ? 'testnet'
    : 'local';
  const startedAt = new Date().toISOString();
  let contract = options.contract?.toLowerCase();
  let deployTxHash: string | null = null;
  if (!contract) {
    const deployed = await deploySignedRegistry(network, options.rpcUrl, options.key);
    contract = deployed.contract;
    deployTxHash = deployed.txHash;
    log(JSON.stringify({ msg: 'benchmark_registry_deployed', network, contract }));
  }
  const registry: AnchorRegistry = { network, kind, contract, rpcUrl: null };
  const chain = await JsonRpcAnchorChain.signed(registry, options.rpcUrl, options.key);
  const sender = signingSender(network, options.rpcUrl, options.key);
  const pollMs = options.pollMs ?? 1000;
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  const rows: BenchmarkRow[] = [];

  for (const item of options.plan) {
    for (let n = 0; n < item.count; n++) {
      const row: BenchmarkRow = {
        size: item.size,
        txHash: null,
        gasUsed: null,
        effectiveGasPriceWei: null,
        executionFeeWei: null,
        l1DataFeeWei: null,
        feeWei: null,
        operatorFeeUnaccounted: false,
        feePerCredentialWei: null,
        receiptMs: null,
        finalityMs: null,
        rpcFailures: 0,
        rootVerified: false,
        error: null,
      };
      rows.push(row);
      try {
        const nonces = Array.from({ length: item.size }, () => newNonce());
        const digests = Array.from({ length: item.size }, () => newNonce());
        const leaves = await Promise.all(nonces.map((x, i) => merkleLeaf(x, digests[i]!)));
        const { root, paths } = await buildMerkleTree(leaves);
        const batchId = newBatchId();
        const t0 = Date.now();
        for (let attempt = 0; !row.txHash; attempt++) {
          try {
            row.txHash = await chain.send(batchId, root);
          } catch (err) {
            row.rpcFailures += 1;
            if (attempt >= 2) throw err;
            await new Promise((r) => setTimeout(r, pollMs * 2 ** attempt));
          }
        }
        let receiptBlock: number | null = null;
        while (Date.now() - t0 < timeoutMs) {
          try {
            const r = await chain.receipt(row.txHash);
            if (r) {
              if (!r.ok) throw new Error('tx_reverted');
              receiptBlock ??= r.blockNumber;
              row.receiptMs ??= Date.now() - t0;
              if ((await chain.head()) - r.blockNumber + 1 >= options.confirmations) {
                row.finalityMs = Date.now() - t0;
                break;
              }
            }
          } catch (err) {
            if (err instanceof Error && err.message === 'tx_reverted') throw err;
            row.rpcFailures += 1;
          }
          await new Promise((r) => setTimeout(r, pollMs));
        }
        if (row.finalityMs === null) throw new Error('confirmation_timeout');
        const cost = await sender.costOf(row.txHash);
        const execution = cost.gasUsed * cost.effectiveGasPrice;
        const fee = execution + cost.l1Fee;
        row.gasUsed = cost.gasUsed.toString();
        row.effectiveGasPriceWei = cost.effectiveGasPrice.toString();
        row.executionFeeWei = execution.toString();
        row.l1DataFeeWei = cost.l1Fee.toString();
        row.feeWei = fee.toString();
        row.operatorFeeUnaccounted = cost.operatorFeeUnaccounted;
        row.feePerCredentialWei = (fee / BigInt(item.size)).toString();
        // The root on chain and one holder proof must check out.
        const pick = Math.floor(Math.random() * item.size);
        const recomputed = await rootFromProof({
          nonce: nonces[pick]!,
          digest: digests[pick]!,
          path: paths[pick]!,
        });
        row.rootVerified = (await chain.rootOf(batchId)) === root && recomputed === root;
        // A missing or different root (reorg, testnet reset) is a failed batch, not a success.
        if (!row.rootVerified) throw new Error('root_not_verified');
      } catch (err) {
        row.error = errorCode(err);
      }
      log(JSON.stringify({ msg: 'benchmark_batch', ...row }));
    }
  }

  const summary = options.plan.map(({ size }) => {
    const mine = rows.filter((r) => r.size === size);
    const ok = mine.filter((r) => r.error === null);
    const gas = ok.map((r) => Number(r.gasUsed));
    const perCred = ok.map((r) => BigInt(r.feePerCredentialWei!));
    const avgGas = gas.length ? Math.round(gas.reduce((a, b) => a + b, 0) / gas.length) : null;
    return {
      size,
      batches: mine.length,
      failed: mine.length - ok.length,
      avgGasUsed: avgGas,
      avgFeePerCredentialWei: perCred.length
        ? (perCred.reduce((a, b) => a + b, 0n) / BigInt(perCred.length)).toString()
        : null,
      operatorFeeUnaccounted: ok.some((r) => r.operatorFeeUnaccounted),
      medianReceiptMs: median(ok.map((r) => r.receiptMs!)),
      medianFinalityMs: median(ok.map((r) => r.finalityMs!)),
      rpcFailures: mine.reduce((a, r) => a + r.rpcFailures, 0),
      mainnetEstimateUsdPerCredential:
        options.mainnet && avgGas !== null
          ? (avgGas * options.mainnet.gasPriceGwei * 1e-9 * options.mainnet.ethUsd) / size
          : null,
    };
  });
  // De-duplicate sizes that appear twice in a plan.
  const seen = new Set<number>();
  return {
    scheme: 'mas-anchor-benchmark/1',
    network,
    kind,
    contract,
    deployTxHash,
    explorer: EXPLORERS[network] ?? null,
    confirmations: options.confirmations,
    startedAt,
    finishedAt: new Date().toISOString(),
    synthetic: true,
    rows,
    summary: summary.filter((s) => !seen.has(s.size) && seen.add(s.size)),
    mainnetAssumptions: options.mainnet ?? null,
  };
}
