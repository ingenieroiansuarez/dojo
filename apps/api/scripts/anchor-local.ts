/**
 * Deploys the anchor registry on a local Anvil chain and publishes it as the active registry
 * (E01-04). Local simulation only: refuses any chain but 31337. Runs as the migration role.
 *
 *   anvil &                                   # Foundry
 *   (cd contracts && forge build)
 *   pnpm --filter @mas/api anchor:local       # needs ANCHOR_RPC_URL and DATABASE_MIGRATION_URL
 *
 * Anvil keeps nothing after it stops: run this again after restarting it. The worker then
 * re-anchors earlier batches on the new registry under the same batch ids.
 */
import { Client } from 'pg';
import { deployLocalRegistry, publishLocalRegistry } from '../src/anchoring/deploy-local';

async function main(): Promise<void> {
  const env = process.env.MAS_ENV ?? 'local';
  if (!['local', 'test', 'demo'].includes(env)) throw new Error(`refused for MAS_ENV=${env}`);
  const rpcUrl = process.env.ANCHOR_RPC_URL;
  const dbUrl = process.env.DATABASE_MIGRATION_URL;
  if (!rpcUrl || !dbUrl) throw new Error('ANCHOR_RPC_URL and DATABASE_MIGRATION_URL are required');
  const registry = await deployLocalRegistry(rpcUrl);
  const db = new Client({ connectionString: dbUrl });
  await db.connect();
  try {
    await db.query('BEGIN');
    await publishLocalRegistry(
      db,
      registry,
      process.env.ANCHOR_PUBLIC_RPC_URL?.trim() || rpcUrl,
      env,
    );
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await db.end();
  }
  console.log(
    `anchor registry ${registry.contract} on ${registry.network} (local simulation, not a public network)`,
  );
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
