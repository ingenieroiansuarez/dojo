import { Inject, Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import { APP_CONFIG, AppConfig } from '../config/config';

const ISSUER = 'mas-local-demo';
const AUDIENCE = 'mas-api';
const TTL_SECONDS = 60 * 60;

/**
 * Demo-only tokens for synthetic personas (ADR-010 pending: the real auth provider will replace
 * this behind the same guard). Tokens carry identity only; tenant and roles are resolved
 * server-side on every request, never read from the token or the body.
 */
@Injectable()
export class TokenService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async issueDemoToken(accountId: string): Promise<{ token: string; expiresIn: number }> {
    const token = await new SignJWT({ demo: true })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(accountId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${TTL_SECONDS}s`)
      .sign(this.config.demoAuthSecret);
    return { token, expiresIn: TTL_SECONDS };
  }

  /** Returns the account id, or null for any invalid, expired or tampered token. */
  async verify(token: string): Promise<string | null> {
    try {
      const { payload } = await jwtVerify(token, this.config.demoAuthSecret, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: AUDIENCE,
      });
      return typeof payload.sub === 'string' ? payload.sub : null;
    } catch {
      return null;
    }
  }
}
