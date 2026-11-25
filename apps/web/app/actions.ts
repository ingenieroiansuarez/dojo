'use server';

import { redirect } from 'next/navigation';
import { api, ApiError } from '../lib/api';
import { webOrigin } from '../lib/config';
import { isInvitationToken, joinUrl, safeNext } from '../lib/join-link';
import { qrSvg } from '../lib/qr';
import { clearSession, sessionToken, setSession } from '../lib/session';

const reason = (e: unknown) => (e instanceof ApiError ? e.title : 'error');

export async function login(form: FormData): Promise<void> {
  const persona = form.get('persona');
  const next = safeNext(form.get('next'), '/academia/invitaciones');
  let ok = false;
  try {
    const r = await api<{ access_token: string; expires_in: number }>('/v1/auth/demo-login', {
      method: 'POST',
      body: { persona: typeof persona === 'string' ? persona : '' },
    });
    await setSession(r.access_token, r.expires_in);
    ok = true;
  } catch {
    // Unknown persona or API down: back to the form (redirect must happen outside the try).
  }
  redirect(ok ? next : `/entrar?error=1&next=${encodeURIComponent(next)}`);
}

export async function logout(): Promise<void> {
  await clearSession();
  redirect('/entrar');
}

export type InviteState =
  | { status: 'idle' }
  | { status: 'error'; reason: string }
  | { status: 'created'; url: string; svg: string; expiresAt: string; maxUses: number };

export async function createInvitation(_prev: InviteState, form: FormData): Promise<InviteState> {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/invitaciones');
  const [tenantId, academyId] = String(form.get('target') ?? '').split(':');
  const maxUses = Number(form.get('max_uses') ?? 1);
  const hours = Number(form.get('expires_in_hours') ?? 168);
  try {
    const inv = await api<{ token: string; expires_at: string; max_uses: number }>(
      `/v1/academies/${encodeURIComponent(academyId ?? '')}/invitations`,
      { method: 'POST', token, tenantId, body: { max_uses: maxUses, expires_in_hours: hours } },
    );
    const url = joinUrl(webOrigin(), inv.token);
    return {
      status: 'created',
      url,
      svg: await qrSvg(url),
      expiresAt: inv.expires_at,
      maxUses: inv.max_uses,
    };
  } catch (e) {
    return { status: 'error', reason: reason(e) };
  }
}

export type JoinState =
  | { status: 'idle' }
  | { status: 'error'; reason: string }
  | { status: 'sent'; academyName: string; affiliationStatus: string };

export async function redeemInvitation(_prev: JoinState, form: FormData): Promise<JoinState> {
  const token = await sessionToken();
  if (!token) return { status: 'error', reason: 'Authentication required' };
  const secret = String(form.get('token') ?? '');
  if (!isInvitationToken(secret)) return { status: 'error', reason: 'Invitation not valid' };
  try {
    // An identity already affiliated gets its existing affiliation back with its real status.
    const r = await api<{ academy_name: string; status: string }>('/v1/invitations/redeem', {
      method: 'POST',
      token,
      body: { token: secret },
    });
    return { status: 'sent', academyName: r.academy_name, affiliationStatus: r.status };
  } catch (e) {
    return { status: 'error', reason: reason(e) };
  }
}
