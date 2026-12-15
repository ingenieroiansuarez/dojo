import { seedFromSecretMultibase } from '@mas/vc';
export type MasEnv = 'local' | 'test' | 'demo';
const ALLOWED_ENVS: readonly MasEnv[] = ['local', 'test', 'demo'];

export interface AppConfig {
  env: MasEnv;
  host: string;
  port: number;
  databaseUrl: string;
  demoAuthSecret: Uint8Array;
  storageDir: string;
  storageSigningSecret: Uint8Array;
  /**
   * Feature flag for diary photos, voice and video (D03-07). On by default in local/test/demo;
   * JOURNAL_MEDIA=off turns the routes off. Uploads are type-checked but not virus-scanned yet.
   */
  journalMedia: boolean;
  /**
   * Feature flag for prior-history documents (E01-02: photos and PDFs of certificates). On by
   * default in local/test/demo; HISTORY_EVIDENCE=off turns the upload and download routes off.
   * Links stay available. Uploads are type-checked but not virus-scanned yet.
   */
  historyEvidence: boolean;
  /**
   * Ed25519 secret key (Multikey secretKeyMultibase, z3u2...) that signs verifiable credentials
   * (E01-03, ADR-016). Empty: issuing is off (503) while verification and holder reads still work.
   * Demo/test only; production needs KMS/HSM (08_BLOCKCHAIN/design.md).
   */
  issuerSigningKey: string | null;
}

function secretFrom(name: string, value: string | undefined): Uint8Array {
  const v = value ?? '';
  if (v.length < 32 || v.startsWith('replace-with')) {
    throw new Error(`${name} must be a random value of at least 32 characters`);
  }
  return new TextEncoder().encode(v);
}

function issuerKeyFrom(value: string | undefined): string | null {
  const v = (value ?? '').trim();
  if (v === '') return null;
  try {
    seedFromSecretMultibase(v);
  } catch {
    throw new Error('ISSUER_SIGNING_KEY must be an Ed25519 secretKeyMultibase (z3u2...)');
  }
  return v;
}

/** Fails fast on unsafe configuration. V0/V1 have no production environment (ACCEPTANCE_CRITERIA). */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const env = (source.MAS_ENV ?? 'local') as MasEnv;
  if (!ALLOWED_ENVS.includes(env)) {
    throw new Error(
      `MAS_ENV must be one of ${ALLOWED_ENVS.join(', ')}; production is not configured`,
    );
  }
  const databaseUrl = source.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const port = Number(source.API_PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('API_PORT is invalid');
  return {
    env,
    host: source.API_HOST ?? '127.0.0.1',
    port,
    databaseUrl,
    demoAuthSecret: secretFrom('AUTH_DEMO_SECRET', source.AUTH_DEMO_SECRET),
    storageDir: source.STORAGE_DIR ?? '.data/storage',
    storageSigningSecret: secretFrom('STORAGE_SIGNING_SECRET', source.STORAGE_SIGNING_SECRET),
    journalMedia: (source.JOURNAL_MEDIA ?? 'on') !== 'off',
    historyEvidence: (source.HISTORY_EVIDENCE ?? 'on') !== 'off',
    issuerSigningKey: issuerKeyFrom(source.ISSUER_SIGNING_KEY),
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
