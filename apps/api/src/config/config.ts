export type MasEnv = 'local' | 'test' | 'demo';
const ALLOWED_ENVS: readonly MasEnv[] = ['local', 'test', 'demo'];

export interface AppConfig {
  env: MasEnv;
  host: string;
  port: number;
  databaseUrl: string;
  demoAuthSecret: Uint8Array;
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
  const secret = source.AUTH_DEMO_SECRET ?? '';
  if (secret.length < 32 || secret.startsWith('replace-with')) {
    throw new Error('AUTH_DEMO_SECRET must be a random value of at least 32 characters');
  }
  const port = Number(source.API_PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('API_PORT is invalid');
  return {
    env,
    host: source.API_HOST ?? '127.0.0.1',
    port,
    databaseUrl,
    demoAuthSecret: new TextEncoder().encode(secret),
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
