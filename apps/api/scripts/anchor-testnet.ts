/**
 * Deploys the anchor registry on a testnet (Base Sepolia by default intent; Amoy and Sepolia are
 * also allowed) signed with ANCHOR_SIGNER_KEY and publishes it as the active registry (E01-04).
 * Never mainnet: the chain id comes from the RPC and anything but a known testnet is refused.
 *
 *   ANCHOR_RPC_URL           endpoint used to send (may carry a provider key; never stored)
 *   ANCHOR_PUBLIC_RPC_URL    public read-only endpoint without any key, published for verifiers
 *   ANCHOR_SIGNER_KEY        faucet-only wallet, secret
 *   DATABASE_MIGRATION_URL   owner connection, like the seed
 */
import { networkOf } from '@mas/vc';
import { Client } from 'pg';
import { deploySignedRegistry, publishLocalRegistry } from '../src/anchoring/deploy-local';
import { EXPLORERS, TESTNETS } from '../src/anchoring/signer';

async function main(): Promise<void> {
  const env = process.env.MAS_ENV ?? 'local';
  if (!['local', 'test', 'demo'].includes(env)) throw new Error(`refused for MAS_ENV=${env}`);
  const rpcUrl = process.env.ANCHOR_RPC_URL?.trim();
  const publicRpc = process.env.ANCHOR_PUBLIC_RPC_URL?.trim();
  const key = process.env.ANCHOR_SIGNER_KEY?.trim();
  const dbUrl = process.env.DATABASE_MIGRATION_URL;
  if (!rpcUrl || !publicRpc || !key || !dbUrl)
    throw new Error(
      'ANCHOR_RPC_URL, ANCHOR_PUBLIC_RPC_URL, ANCHOR_SIGNER_KEY and DATABASE_MIGRATION_URL are required',
    );
  const network = await networkOf(rpcUrl);
  if (!(TESTNETS as readonly string[]).includes(network))
    throw new Error(`${network} is not an allowed testnet`);
  if ((await networkOf(publicRpc)) !== network)
    throw new Error('ANCHOR_PUBLIC_RPC_URL serves another network');
  const deployed = await deploySignedRegistry(network, rpcUrl, key);
  const db = new Client({ connectionString: dbUrl });
  await db.connect();
  try {
    await db.query('BEGIN');
    const outcome = await publishLocalRegistry(db, deployed, publicRpc, env, 'testnet');
    if (outcome !== 'published') throw new Error(`unexpected registry state: ${outcome}`);
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await db.end();
  }
  const explorer = EXPLORERS[network];
  console.log(`anchor registry ${deployed.contract} on ${network} (testnet: no real value)`);
  if (explorer) console.log(`${explorer}/tx/${deployed.txHash}`);
}

main().catch((err: unknown) => {
  // Our own errors and RpcError codes carry no secrets; library errors (viem) can echo the RPC
  // URL, which may hold a provider key, so only their class name is printed.
  const e = err instanceof Error ? err : new Error('unknown');
  console.error(e.name === 'Error' || e.name === 'RpcError' ? `${e.name}: ${e.message}` : e.name);
  process.exit(1);
});
