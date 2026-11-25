'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '../../../lib/api';
import { checkinUrl, isCheckinCode, zonedToUtc } from '../../../lib/checkin';
import { webOrigin } from '../../../lib/config';
import { qrSvg } from '../../../lib/qr';
import { sessionToken } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{8,128}$/;
const reason = (e: unknown) => (e instanceof ApiError ? e.title : 'error');
const field = (form: FormData, name: string) => String(form.get(name) ?? '');

/** Idempotency key rendered into each form: a double submit replays instead of duplicating. */
const formKey = (form: FormData) => {
  const k = field(form, 'idempotency_key');
  return KEY.test(k) ? k : randomUUID();
};

const classPath = (tenantId: string, sessionId: string) =>
  `/academia/clases/${sessionId}?t=${tenantId}`;

async function token(next: string): Promise<string> {
  const t = await sessionToken();
  if (!t) redirect(`/entrar?next=${next}`);
  return t;
}

export type CreateClassState = { status: 'idle' } | { status: 'error'; reason: string };

export async function createClass(
  _prev: CreateClassState,
  form: FormData,
): Promise<CreateClassState> {
  const t = await token('/academia/clases');
  // target = tenant:branch:timezone, from the list the API returned for this account.
  const [tenantId = '', branchId = '', timeZone = ''] = field(form, 'target').split('|');
  const start = zonedToUtc(field(form, 'starts_at'), timeZone);
  const minutes = Number(field(form, 'duration'));
  if (!UUID.test(tenantId) || !UUID.test(branchId) || !start || !Number.isInteger(minutes))
    return { status: 'error', reason: 'Invalid body' };
  let id: string;
  try {
    const s = await api<{ session_id: string }>('/v1/sessions', {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: {
        branch_id: branchId,
        title: field(form, 'title'),
        starts_at: start.toISOString(),
        ends_at: new Date(start.getTime() + minutes * 60_000).toISOString(),
        capacity: Number(field(form, 'capacity')),
        modality: field(form, 'modality') === 'nogi' ? 'nogi' : 'gi',
      },
    });
    id = s.session_id;
  } catch (e) {
    return { status: 'error', reason: reason(e) };
  }
  redirect(classPath(tenantId, id));
}

export type CodeState =
  | { status: 'ok'; svg: string; url: string; expiresAt: string; refreshAfter: number }
  | { status: 'error'; reason: string };

/** Called by the screen in the room every few seconds (rotating QR). */
export async function rotateCode(tenantId: string, sessionId: string): Promise<CodeState> {
  const t = await sessionToken();
  if (!t) return { status: 'error', reason: 'Authentication required' };
  if (!UUID.test(tenantId) || !UUID.test(sessionId)) return { status: 'error', reason: 'Invalid' };
  try {
    const c = await api<{ code: string; expires_at: string; refresh_after_seconds: number }>(
      `/v1/sessions/${sessionId}/checkin-codes`,
      { method: 'POST', token: t, tenantId },
    );
    const url = checkinUrl(webOrigin(), c.code);
    return {
      status: 'ok',
      svg: await qrSvg(url),
      url,
      expiresAt: c.expires_at,
      refreshAfter: c.refresh_after_seconds,
    };
  } catch (e) {
    return { status: 'error', reason: reason(e) };
  }
}

async function staffWrite(form: FormData, call: (t: string, tenantId: string) => Promise<void>) {
  const tenantId = field(form, 'tenant_id');
  const sessionId = field(form, 'session_id');
  if (!UUID.test(tenantId) || !UUID.test(sessionId)) redirect('/academia/clases');
  const t = await token('/academia/clases');
  let outcome = 'saved';
  try {
    await call(t, tenantId);
  } catch (e) {
    outcome = `error:${encodeURIComponent(reason(e))}`;
  }
  revalidatePath(`/academia/clases/${sessionId}`);
  redirect(`${classPath(tenantId, sessionId)}&r=${outcome}`);
}

export async function recordManual(form: FormData): Promise<void> {
  await staffWrite(form, async (t, tenantId) => {
    await api(`/v1/sessions/${field(form, 'session_id')}/attendance`, {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: { affiliation_id: field(form, 'affiliation_id'), reason: field(form, 'reason') },
    });
  });
}

export async function correctAttendance(form: FormData): Promise<void> {
  const attendanceId = field(form, 'attendance_id');
  await staffWrite(form, async (t, tenantId) => {
    if (!UUID.test(attendanceId)) throw new ApiError(422, 'Invalid body');
    await api(`/v1/attendance/${attendanceId}/correct`, {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: { reason: field(form, 'reason'), expected_version: Number(field(form, 'version')) },
    });
  });
}

export type CheckInState =
  | { status: 'idle' }
  | { status: 'error'; reason: string }
  | { status: 'done'; session: string; academy: string };

/** Student side: presents the code read from the QR link, for themselves or a guarded minor. */
export async function checkIn(_prev: CheckInState, form: FormData): Promise<CheckInState> {
  const t = await sessionToken();
  if (!t) return { status: 'error', reason: 'Authentication required' };
  const code = field(form, 'code');
  const identity = field(form, 'identity_id');
  if (!isCheckinCode(code)) return { status: 'error', reason: 'Check-in code not valid' };
  if (identity && !UUID.test(identity)) return { status: 'error', reason: 'Invalid body' };
  try {
    const r = await api<{ session_title: string; academy_name: string }>('/v1/check-ins', {
      method: 'POST',
      token: t,
      body: identity ? { code, identity_id: identity } : { code },
    });
    revalidatePath('/asistencia');
    return { status: 'done', session: r.session_title, academy: r.academy_name };
  } catch (e) {
    return { status: 'error', reason: reason(e) };
  }
}
