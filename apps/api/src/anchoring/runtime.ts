import type { Pool } from 'pg';
import { activeRegistry, AnchorWorker, type AnchorCounts } from './anchor-worker';
import { JsonRpcAnchorChain } from './chain';
import type { AnchoringConfig } from './config';

/**
 * Keeps the anchor worker pointed at the active registry. The registry is read again on every run,
 * so a rotation (or a local chain redeployed after a reset) takes effect without a restart; the
 * worker's reconciliation then moves earlier batches onto the new registry.
 */
export class AnchorRuntime {
  private worker: AnchorWorker | null = null;
  private registryKey: string | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly config: AnchoringConfig,
    private readonly log: (line: string) => void = () => undefined,
  ) {}

  async runOnce(): Promise<AnchorCounts | null> {
    if (this.config.mode === 'off') return null;
    const registry = await activeRegistry(this.pool);
    const key = registry ? `${registry.network}|${registry.contract}` : null;
    if (!registry || registry.kind !== 'local') {
      this.worker = null;
      this.registryKey = null;
      return null;
    }
    if (!this.worker || key !== this.registryKey) {
      const chain = await JsonRpcAnchorChain.local(registry, this.config.rpcUrl!);
      this.worker = new AnchorWorker(this.pool, chain, this.config.options);
      this.registryKey = key;
      this.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          msg: 'anchoring_on',
          network: registry.network,
          contract: registry.contract,
        }),
      );
    }
    return this.worker.runOnce();
  }
}
