/**
 * Invitation links (D01-04). The secret travels in the URL fragment, which browsers never send to
 * a server, so it stays out of access logs, proxies and Referer headers.
 */
export const JOIN_PATH = '/unirse';

/** Invitation secrets are 32 random bytes in base64url (apps/api identity/secrets.ts). */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function isInvitationToken(value: string): boolean {
  return TOKEN.test(value);
}

export function joinUrl(origin: string, token: string): string {
  if (!isInvitationToken(token)) throw new Error('not an invitation token');
  const url = new URL(JOIN_PATH, origin);
  url.hash = `t=${token}`;
  return url.toString();
}

/** Reads the token from a location hash such as "#t=…"; anything else gives null. */
export function tokenFromHash(hash: string): string | null {
  const m = /^#?t=([A-Za-z0-9_-]+)$/.exec(hash);
  return m && isInvitationToken(m[1]!) ? m[1]! : null;
}

/** Only same-site paths are allowed as a post-login destination (no open redirect). */
export function safeNext(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^\/(?![/\\])[\w\-/]*$/.test(value) ? value : fallback;
}
