import { publicKeyToMultibase, seedToSecretMultibase } from '@mas/vc';
import { loadConfig } from '../../src/config/config';

const base = {
  DATABASE_URL: 'postgres://u:p@127.0.0.1/db',
  AUTH_DEMO_SECRET: 'x'.repeat(40),
  STORAGE_SIGNING_SECRET: 'y'.repeat(40),
};

describe('loadConfig', () => {
  it('accepts a safe local configuration', () => {
    const c = loadConfig({ ...base, MAS_ENV: 'local' });
    expect(c.env).toBe('local');
    expect(c.host).toBe('127.0.0.1');
    expect(c.journalMedia).toBe(true);
    expect(loadConfig({ ...base, JOURNAL_MEDIA: 'off' }).journalMedia).toBe(false);
  });

  it('reads the credential issuer key: empty turns issuing off, garbage fails fast', () => {
    expect(loadConfig(base).issuerSigningKey).toBeNull();
    expect(loadConfig({ ...base, ISSUER_SIGNING_KEY: '  ' }).issuerSigningKey).toBeNull();
    // A throwaway key made here, so no key literal lives in the repository.
    const seed = new Uint8Array(32).fill(7);
    const fresh = seedToSecretMultibase(seed);
    expect(loadConfig({ ...base, ISSUER_SIGNING_KEY: fresh }).issuerSigningKey).toBe(fresh);
    // A public key, a truncated value and plain text are all refused.
    const publicKey = publicKeyToMultibase(new Uint8Array(32).fill(9));
    for (const bad of ['plain-text', publicKey, fresh.slice(0, 4)])
      expect(() => loadConfig({ ...base, ISSUER_SIGNING_KEY: bad })).toThrow(/ISSUER_SIGNING_KEY/);
  });

  it.each(['production', 'prod', 'staging', ''])('refuses MAS_ENV=%p', (env) => {
    expect(() => loadConfig({ ...base, MAS_ENV: env })).toThrow(/MAS_ENV/);
  });

  it('refuses short or placeholder demo secrets', () => {
    expect(() => loadConfig({ ...base, AUTH_DEMO_SECRET: 'short' })).toThrow(/AUTH_DEMO_SECRET/);
    expect(() =>
      loadConfig({
        ...base,
        AUTH_DEMO_SECRET: 'replace-with-random-local-secret-at-least-32-chars',
      }),
    ).toThrow(/AUTH_DEMO_SECRET/);
  });

  it('requires DATABASE_URL and a valid port', () => {
    expect(() => loadConfig({ AUTH_DEMO_SECRET: base.AUTH_DEMO_SECRET })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, API_PORT: '99999' })).toThrow(/API_PORT/);
  });
});
