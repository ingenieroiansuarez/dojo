/**
 * Local Anvil deployment of the anchor registry (E01-04). Used by scripts/anchor-local.ts and the
 * integration tests. Refuses any chain but 31337 and sends from Anvil's unlocked development
 * account, so no private key exists anywhere.
 */
import { jsonRpc, networkOf } from '@mas/vc';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientBase } from 'pg';

export const REGISTRY_ARTIFACT = join(
  __dirname,
  '../../../../contracts/out/CredentialAnchorRegistry.sol/CredentialAnchorRegistry.json',
);

export async function deployLocalRegistry(
  rpcUrl: string,
  artifact = REGISTRY_ARTIFACT,
): Promise<{ network: string; contract: string }> {
  const network = await networkOf(rpcUrl);
  if (network !== 'eip155:31337') throw new Error(`${network} is not a local Anvil chain`);
  let bytecode: string;
  try {
    bytecode = (JSON.parse(readFileSync(artifact, 'utf8')) as { bytecode: { object: string } })
      .bytecode.object;
  } catch {
    throw new Error('contract artifact missing: run `forge build` in contracts/ first');
  }
  const [from] = await jsonRpc<string[]>(rpcUrl, 'eth_accounts', []);
  if (!from) throw new Error('Anvil exposes no unlocked account');
  const issuerWord = from.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const tx = await jsonRpc<string>(rpcUrl, 'eth_sendTransaction', [
    { from, data: bytecode + issuerWord },
  ]);
  for (let i = 0; i < 50; i++) {
    const r = await jsonRpc<{ contractAddress?: string; status?: string } | null>(
      rpcUrl,
      'eth_getTransactionReceipt',
      [tx],
    );
    if (r?.status === '0x0') throw new Error('registry deployment reverted');
    if (r?.contractAddress) return { network, contract: r.contractAddress.toLowerCase() };
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error('registry deployment not mined');
}

/** Retires the active registry (kept as history) and publishes this one. Owner connection. */
export async function publishLocalRegistry(
  db: ClientBase,
  registry: { network: string; contract: string },
  rpcUrl: string,
  environment: string,
): Promise<void> {
  await db.query('UPDATE anchor_registry SET retired_at = now() WHERE retired_at IS NULL');
  await db.query(
    `INSERT INTO anchor_registry (network, contract, kind, rpc_url, environment)
     VALUES ($1, $2, 'local', $3, $4)`,
    [registry.network, registry.contract, rpcUrl, environment],
  );
}
