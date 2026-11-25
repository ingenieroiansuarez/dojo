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
