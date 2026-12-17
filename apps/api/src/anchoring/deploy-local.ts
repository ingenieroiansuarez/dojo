/**
 * Local Anvil deployment of the anchor registry (E01-04). Used by scripts/anchor-local.ts and the
 * integration tests. Refuses any chain but 31337 and sends from Anvil's unlocked development
 * account, so no private key exists anywhere.
 */
import { jsonRpc, networkOf } from '@mas/vc';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientBase } from 'pg';
import { chainFor, signingSender } from './signer';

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
  const bytecode = registryBytecode(artifact);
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

export type PublishOutcome = 'published' | 'already_active' | 'address_retired';

/**
 * Publishes a freshly deployed registry and retires the active one (kept as history). Owner
 * connection. After a local chain reset, Anvil redeploys at the same address (same account,
 * nonce 0): if that address is the active registry, nothing changes and the worker re-anchors its
 * vanished roots there; if it is a retired one, the caller deploys again to get a new address.
 */
export async function publishLocalRegistry(
  db: ClientBase,
  registry: { network: string; contract: string },
  rpcUrl: string,
  environment: string,
  kind: 'local' | 'testnet' = 'local',
): Promise<PublishOutcome> {
  const known = (
    await db.query<{ retired_at: Date | null }>(
      'SELECT retired_at FROM anchor_registry WHERE network = $1 AND contract = $2',
      [registry.network, registry.contract],
    )
  ).rows[0];
  if (known) return known.retired_at ? 'address_retired' : 'already_active';
  await db.query('UPDATE anchor_registry SET retired_at = now() WHERE retired_at IS NULL');
  await db.query(
    `INSERT INTO anchor_registry (network, contract, kind, rpc_url, environment)
     VALUES ($1, $2, $5, $3, $4)`,
    [registry.network, registry.contract, rpcUrl, environment, kind],
  );
  return 'published';
}

/** Deploys until the address is not a retired registry (at most a few tries), then publishes. */
export async function deployAndPublishLocal(
  db: ClientBase,
  rpcUrl: string,
  publicRpcUrl: string,
  environment: string,
): Promise<{
  network: string;
  contract: string;
  outcome: Exclude<PublishOutcome, 'address_retired'>;
}> {
  for (let i = 0; i < 5; i++) {
    const registry = await deployLocalRegistry(rpcUrl);
    const outcome = await publishLocalRegistry(db, registry, publicRpcUrl, environment);
    if (outcome !== 'address_retired') return { ...registry, outcome };
  }
  throw new Error('every new deployment landed on a retired registry address');
}

function registryBytecode(artifact: string): string {
  try {
    return (JSON.parse(readFileSync(artifact, 'utf8')) as { bytecode: { object: string } }).bytecode
      .object;
  } catch {
    throw new Error('contract artifact missing: run `forge build` in contracts/ first');
  }
}

/**
 * Deploys the registry signed by ANCHOR_SIGNER_KEY (testnet, or Anvil in tests). The signer
 * becomes the registry's only issuer. Refuses any network signer.ts does not allow.
 */
export async function deploySignedRegistry(
  network: string,
  rpcUrl: string,
  key: string,
  artifact = REGISTRY_ARTIFACT,
): Promise<{ network: string; contract: string; txHash: string }> {
  chainFor(network);
  if ((await networkOf(rpcUrl)) !== network) throw new Error(`the RPC does not serve ${network}`);
  const sender = signingSender(network, rpcUrl, key);
  const issuerWord = sender.address.replace(/^0x/, '').padStart(64, '0');
  const txHash = await sender.send({ data: registryBytecode(artifact) + issuerWord });
  for (let i = 0; i < 300; i++) {
    const r = await jsonRpc<{ contractAddress?: string; status?: string } | null>(
      rpcUrl,
      'eth_getTransactionReceipt',
      [txHash],
    );
    if (r?.status === '0x0') throw new Error('registry deployment reverted');
    if (r?.contractAddress) return { network, contract: r.contractAddress.toLowerCase(), txHash };
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error('registry deployment not mined after 5 minutes');
}
