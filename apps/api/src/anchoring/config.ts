import { DEFAULT_ANCHOR_OPTIONS, type AnchorWorkerOptions } from './anchor-worker';
import { isSignerKey } from './signer';

export type AnchoringMode = 'off' | 'local' | 'testnet';

export interface AnchoringConfig {
  /**
   * Feature flag CREDENTIAL_ANCHORING (E01-04). off (default): no batches. local: batches are
   * anchored on a local Anvil chain, a simulation that is labelled as such everywhere. testnet:
   * signed with ANCHOR_SIGNER_KEY (a faucet-only wallet) on the active testnet registry.
   */
  mode: AnchoringMode;
  rpcUrl: string | null;
  /** Secret, testnet only. Never logged or returned. */
  signerKey: string | null;
  options: AnchorWorkerOptions;
}

function positive(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
}

export function loadAnchoringConfig(source: NodeJS.ProcessEnv = process.env): AnchoringConfig {
  const mode = (source.CREDENTIAL_ANCHORING ?? 'off').trim() || 'off';
  if (mode !== 'off' && mode !== 'local' && mode !== 'testnet') {
    throw new Error('CREDENTIAL_ANCHORING must be off, local or testnet');
  }
  const rpcUrl = source.ANCHOR_RPC_URL?.trim() || null;
  if (mode !== 'off' && !rpcUrl) throw new Error('ANCHOR_RPC_URL is required when anchoring');
  const signerKey = source.ANCHOR_SIGNER_KEY?.trim() || null;
  if (mode === 'testnet' && !isSignerKey(signerKey)) {
    throw new Error('ANCHOR_SIGNER_KEY (32-byte hex) is required for testnet anchoring');
  }
  const batchMax = positive(
    'ANCHOR_BATCH_MAX',
    source.ANCHOR_BATCH_MAX,
    DEFAULT_ANCHOR_OPTIONS.batchMax,
  );
  if (batchMax < 1 || batchMax > 1024) throw new Error('ANCHOR_BATCH_MAX must be 1..1024');
  return {
    mode,
    rpcUrl,
    signerKey: mode === 'testnet' ? signerKey : null,
    options: {
      ...DEFAULT_ANCHOR_OPTIONS,
      batchMax,
      batchWaitMs: positive(
        'ANCHOR_BATCH_WAIT_MS',
        source.ANCHOR_BATCH_WAIT_MS,
        DEFAULT_ANCHOR_OPTIONS.batchWaitMs,
      ),
      confirmations: Math.max(
        1,
        positive(
          'ANCHOR_CONFIRMATIONS',
          source.ANCHOR_CONFIRMATIONS,
          DEFAULT_ANCHOR_OPTIONS.confirmations,
        ),
      ),
    },
  };
}
