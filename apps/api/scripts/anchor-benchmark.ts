/**
 * Anchoring benchmark (E01-04): synthetic batches on Anvil or a testnet, signed with
 * ANCHOR_SIGNER_KEY. Prints a JSON report and writes it to ANCHOR_BENCH_OUT if set.
 *
 *   ANCHOR_RPC_URL, ANCHOR_SIGNER_KEY        required (faucet-only wallet)
 *   ANCHOR_BENCH_PLAN=1x30,10x3,100x1        batch size x number of batches
 *   ANCHOR_BENCH_CONTRACT                    reuse a registry (default: deploy a dedicated one)
 *   ANCHOR_CONFIRMATIONS=2
 *   MAINNET_GAS_PRICE_GWEI, ETH_USD          optional assumptions for a labelled mainnet estimate
 */
import { writeFileSync } from 'node:fs';
import { parsePlan, runBenchmark } from '../src/anchoring/benchmark';

async function main(): Promise<void> {
  const rpcUrl = process.env.ANCHOR_RPC_URL?.trim();
  const key = process.env.ANCHOR_SIGNER_KEY?.trim();
  if (!rpcUrl || !key) throw new Error('ANCHOR_RPC_URL and ANCHOR_SIGNER_KEY are required');
  const gwei = Number(process.env.MAINNET_GAS_PRICE_GWEI);
  const usd = Number(process.env.ETH_USD);
  const report = await runBenchmark(
    {
      rpcUrl,
      key,
      contract: process.env.ANCHOR_BENCH_CONTRACT?.trim() || undefined,
      plan: parsePlan(process.env.ANCHOR_BENCH_PLAN ?? '1x30,10x3,100x1'),
      confirmations: Number(process.env.ANCHOR_CONFIRMATIONS ?? 2),
      mainnet: gwei > 0 && usd > 0 ? { gasPriceGwei: gwei, ethUsd: usd } : undefined,
    },
    (line) => process.stderr.write(`${line}\n`),
  );
  const json = JSON.stringify(report, null, 2);
  if (process.env.ANCHOR_BENCH_OUT) writeFileSync(process.env.ANCHOR_BENCH_OUT, `${json}\n`);
  console.log(json);
}

main().catch((err: unknown) => {
  // Our own errors and RpcError codes carry no secrets; library errors (viem) can echo the RPC
  // URL, which may hold a provider key, so only their class name is printed.
  const e = err instanceof Error ? err : new Error('unknown');
  console.error(e.name === 'Error' || e.name === 'RpcError' ? `${e.name}: ${e.message}` : e.name);
  process.exit(1);
});
