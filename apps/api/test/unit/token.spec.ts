import { SignJWT } from 'jose';
import { TokenService } from '../../src/auth/token.service';
import { loadConfig } from '../../src/config/config';

const config = loadConfig({
  DATABASE_URL: 'postgres://x',
  AUTH_DEMO_SECRET: 's'.repeat(40),
  STORAGE_SIGNING_SECRET: 't'.repeat(40),
  MAS_ENV: 'test',
});
const tokens = new TokenService(config);
const ACCOUNT = '1a000000-0000-4000-8000-000000000001';

describe('TokenService', () => {
  it('round-trips a demo token to the account id', async () => {
    const { token } = await tokens.issueDemoToken(ACCOUNT);
    await expect(tokens.verify(token)).resolves.toBe(ACCOUNT);
  });

  it('rejects a tampered payload', async () => {
    const { token } = await tokens.issueDemoToken(ACCOUNT);
    const [h, , s] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({
        sub: '1b000000-0000-4000-8000-000000000001',
        iss: 'mas-local-demo',
        aud: 'mas-api',
      }),
    ).toString('base64url');
    await expect(tokens.verify(`${h}.${forged}.${s}`)).resolves.toBeNull();
  });

  it('rejects alg=none and tokens signed with another secret', async () => {
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(`{"sub":"${ACCOUNT}"}`).toString('base64url')}.`;
    await expect(tokens.verify(none)).resolves.toBeNull();
    const other = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(ACCOUNT)
      .setIssuer('mas-local-demo')
      .setAudience('mas-api')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('o'.repeat(40)));
    await expect(tokens.verify(other)).resolves.toBeNull();
  });

  it('rejects expired tokens', async () => {
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(ACCOUNT)
      .setIssuer('mas-local-demo')
      .setAudience('mas-api')
      .setIssuedAt(1)
      .setExpirationTime(2)
      .sign(config.demoAuthSecret);
    await expect(tokens.verify(expired)).resolves.toBeNull();
  });
});
