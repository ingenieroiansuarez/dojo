import { jsonRpc, readAnchoredRoot } from '@mas/vc';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { parsePlan, runBenchmark } from '../../src/anchoring/benchmark';
import { JsonRpcAnchorChain } from '../../src/anchoring/chain';
import { loadAnchoringConfig } from '../../src/anchoring/config';
import { deploySignedRegistry, REGISTRY_ARTIFACT } from '../../src/anchoring/deploy-local';
import { chainFor, opStackFees } from '../../src/anchoring/signer';

/**
 * E01-04 part 2: the viem-signed path that a testnet uses, run against Anvil with a throwaway
 * random key (funded with anvil_setBalance), never a real wallet. Same Anvil rules as
 * anchoring.int-spec.ts: skipped locally without anvil, required in CI.
 */
const anvilBin = process.env.ANVIL_BIN ?? 'anvil';
const haveAnvil = spawnSync(anvilBin, ['--version']).status === 0;
if (!haveAnvil && process.env.CI) throw new Error('anvil is required in CI (Foundry)');
const describeChain = haveAnvil ? describe : describe.skip;

describe('anchoring config and network guards', () => {
  it('testnet mode needs a signer key; mainnet chains are refused', () => {
    expect(() =>
      loadAnchoringConfig({ CREDENTIAL_ANCHORING: 'testnet', ANCHOR_RPC_URL: 'http://x' }),
    ).toThrow(/ANCHOR_SIGNER_KEY/);
    expect(() =>
      loadAnchoringConfig({
        CREDENTIAL_ANCHORING: 'testnet',
        ANCHOR_RPC_URL: 'http://x',
        ANCHOR_SIGNER_KEY: '0x1234',
      }),
    ).toThrow(/ANCHOR_SIGNER_KEY/);
    const ok = loadAnchoringConfig({
      CREDENTIAL_ANCHORING: 'testnet',
      ANCHOR_RPC_URL: 'http://x',
      ANCHOR_SIGNER_KEY: generatePrivateKey(),
    });
    expect(ok.mode).toBe('testnet');
    // Local mode never keeps a key around.
    expect(
      loadAnchoringConfig({
        CREDENTIAL_ANCHORING: 'local',
        ANCHOR_RPC_URL: 'http://x',
        ANCHOR_SIGNER_KEY: generatePrivateKey(),
      }).signerKey,
    ).toBeNull();
    for (const mainnet of ['eip155:1', 'eip155:8453', 'eip155:137'])
      expect(() => chainFor(mainnet)).toThrow(/no mainnet/);
    expect(chainFor('eip155:84532').id).toBe(84532);
  });

  it('benchmark plans are parsed and bounded', () => {
    expect(parsePlan('1x30,10x3,100x1')).toEqual([
      { size: 1, count: 30 },
      { size: 10, count: 3 },
      { size: 100, count: 1 },
    ]);
    expect(() => parsePlan('0x1')).toThrow();
    expect(() => parsePlan('5')).toThrow();
  });

  it('counts the L1 data fee of OP-stack receipts and flags an operator fee it cannot compute', () => {
    expect(opStackFees({ gasUsed: 46_000n })).toEqual({ l1Fee: 0n, operatorFeeUnaccounted: false });
    expect(
      opStackFees({ l1Fee: 1234n, operatorFeeScalar: '0x0', operatorFeeConstant: '0x0' }),
    ).toEqual({ l1Fee: 1234n, operatorFeeUnaccounted: false });
    expect(opStackFees({ l1Fee: '0x10', operatorFeeScalar: '0x3e8' })).toEqual({
      l1Fee: 16n,
      operatorFeeUnaccounted: true,
    });
  });
});

describeChain('E01-04 signed anchoring with viem (Anvil standing in for a testnet)', () => {
  let anvil: ChildProcess;
  let rpcUrl: string;
  const key = generatePrivateKey();
  const address = privateKeyToAccount(key).address;
  const rpc = <T>(method: string, params: unknown[] = []) => jsonRpc<T>(rpcUrl, method, params);

  beforeAll(async () => {
    if (!existsSync(REGISTRY_ARTIFACT)) throw new Error('run `forge build` in contracts/ first');
    const port = 19545 + Math.floor(Math.random() * 1000);
    rpcUrl = `http://127.0.0.1:${port}`;
    // A block every second, like a real chain, so confirmations accrue on their own.
    anvil = spawn(anvilBin, ['--port', String(port), '--block-time', '1', '--silent'], {
      stdio: 'ignore',
    });
    for (let i = 0; i < 50; i++) {
      try {
        await rpc('eth_chainId');
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    await rpc('anvil_setBalance', [address, '0x56bc75e2d63100000']); // 100 test ether
  });

  afterAll(() => {
    anvil?.kill();
  });

  it('deploys with the signer as issuer, anchors signed batches and benchmarks them', async () => {
    const deployed = await deploySignedRegistry('eip155:31337', rpcUrl, key);
    const registry = { ...deployed, kind: 'local' as const, rpcUrl };
    // Only the registry's issuer may sign for it.
    await expect(JsonRpcAnchorChain.signed(registry, rpcUrl, generatePrivateKey())).rejects.toThrow(
      'signer_not_registry_issuer',
    );
    // A testnet registry served by the wrong endpoint is refused before anything is sent.
    await expect(
      JsonRpcAnchorChain.signed(
        { ...registry, network: 'eip155:84532', kind: 'testnet' },
        rpcUrl,
        key,
      ),
    ).rejects.toThrow('rpc_wrong_network');

    const report = await runBenchmark({
      rpcUrl,
      key,
      contract: deployed.contract,
      plan: [
        { size: 1, count: 2 },
        { size: 8, count: 1 },
      ],
      confirmations: 2,
      pollMs: 200,
      timeoutMs: 30_000,
      mainnet: { gasPriceGwei: 1, ethUsd: 3000 },
    });
    expect(report).toMatchObject({ network: 'eip155:31337', kind: 'local', synthetic: true });
    expect(report.rows).toHaveLength(3);
    for (const row of report.rows) {
      expect(row).toMatchObject({ error: null, rootVerified: true });
      expect(Number(row.gasUsed)).toBeGreaterThan(21_000);
      // Anvil is not a rollup: no L1 data fee, so the total is the execution fee.
      expect(row.l1DataFeeWei).toBe('0');
      expect(row.feeWei).toBe(row.executionFeeWei);
      expect(row.finalityMs).toBeGreaterThanOrEqual(row.receiptMs!);
    }
    const [one, eight] = report.summary;
    // Gas per transaction barely depends on batch size: batching divides the cost per credential.
    expect(BigInt(eight!.avgFeePerCredentialWei!)).toBeLessThan(
      BigInt(one!.avgFeePerCredentialWei!),
    );
    expect(eight!.mainnetEstimateUsdPerCredential).toBeLessThan(
      one!.mainnetEstimateUsdPerCredential!,
    );
    // On chain: only selector, batch id and root, signed by the issuer.
    const tx = await rpc<{ from: string; input: string }>('eth_getTransactionByHash', [
      report.rows[0]!.txHash,
    ]);
    expect(tx.from.toLowerCase()).toBe(address.toLowerCase());
    expect(tx.input).toMatch(/^0xa21f3c6a[0-9a-f]{128}$/);
    const batchId = tx.input.slice(10, 74);
    expect(await readAnchoredRoot(registry, rpcUrl, batchId)).toBe(tx.input.slice(74));
  });
});
