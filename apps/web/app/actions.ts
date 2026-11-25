'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '../lib/api';
import { webOrigin } from '../lib/config';
import { isInvitationToken, joinUrl, safeNext } from '../lib/join-link';
import { qrSvg } from '../lib/qr';
import { clearSession, sessionToken, setSession } from '../lib/session';

const reason = (e: unknown) => (e instanceof ApiError ? e.title : 'error');

export async function login(form: FormData): Promise<void> {
  const persona = form.get('persona');
  const next = safeNext(form.get('next'), '/empezar');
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

export type ClaimState =
  | { status: 'idle' }
  | { status: 'error'; reason: string }
  | { status: 'verified'; minorName: string };

/** A guardian redeems the one-time code the academy gave them (D01-05). */
export async function claimGuardianCode(_prev: ClaimState, form: FormData): Promise<ClaimState> {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/empezar');
  const code = String(form.get('code') ?? '').trim();
  if (!isInvitationToken(code)) return { status: 'error', reason: 'Guardian code not valid' };
  try {
    const r = await api<{ minor_display_name: string }>('/v1/guardian-links/claim', {
      method: 'POST',
      token,
      body: { code },
    });
    // The new link makes the minor's affiliations and profile visible: re-render the page with them.
    revalidatePath('/empezar');
    return { status: 'verified', minorName: r.minor_display_name };
  } catch (e) {
    return { status: 'error', reason: reason(e) };
  }
}

const EXPERIENCE = ['none', 'lt_1y', 'y1_3', 'y3_5', 'gt_5y'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISCIPLINE = /^[a-z][a-z0-9_]{1,31}$/;

/** D07-07: self-declared discipline experience for the caller or a minor they guard. */
export async function saveDiscipline(form: FormData): Promise<void> {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/empezar');
  const identityId = String(form.get('identity_id') ?? '');
  const code = String(form.get('discipline') ?? '');
  const experience = String(form.get('experience') ?? '');
  const remove = form.get('intent') === 'remove';
  let failed = false;
  if (
    !UUID.test(identityId) ||
    !DISCIPLINE.test(code) ||
    (!remove && !EXPERIENCE.includes(experience))
  )
    failed = true;
  else
    try {
      await api(
        remove
          ? `/v1/me/disciplines/${code}?identity_id=${identityId}`
          : `/v1/me/disciplines/${code}`,
        remove
          ? { method: 'DELETE', token }
          : { method: 'PUT', token, body: { identity_id: identityId, experience } },
      );
    } catch {
      failed = true;
    }
  redirect(failed ? '/empezar?error=profile' : '/empezar');
}
