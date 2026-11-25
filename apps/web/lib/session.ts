import { cookies } from 'next/headers';
import { webOrigin } from './config';

/**
 * ADR-015: the API token lives only in an httpOnly cookie read by the Next server, which calls the
 * API on the user's behalf. Client JavaScript never sees it.
 */
export const SESSION_COOKIE = 'mas_session';

export async function sessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

export async function setSession(token: string, maxAgeSeconds: number): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: webOrigin().startsWith('https://'),
    path: '/',
    maxAge: maxAgeSeconds,
  });
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
