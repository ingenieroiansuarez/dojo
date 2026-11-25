'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '../../../lib/api';
import { sessionToken } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{8,128}$/;
const TECHNIQUE = /^T[0-9]{3,4}$/;
const reason = (e: unknown) => (e instanceof ApiError ? e.title : 'error');
const field = (form: FormData, name: string) => String(form.get(name) ?? '');
const formKey = (form: FormData) => {
  const k = field(form, 'idempotency_key');
  return KEY.test(k) ? k : randomUUID();
};
const LIST = '/academia/curriculos';
const detailPath = (tenantId: string, id: string) => `${LIST}/${id}?t=${tenantId}`;

async function token(): Promise<string> {
  const t = await sessionToken();
  if (!t) redirect(`/entrar?next=${LIST}`);
  return t;
}

/** Runs a write and comes back to the page with its outcome (r=saved | r=error:<reason>). */
async function write(back: string, call: () => Promise<string | void>): Promise<never> {
  let target = back;
  let outcome = 'saved';
  try {
    target = (await call()) ?? back;
  } catch (e) {
    outcome = `error:${encodeURIComponent(reason(e))}`;
  }
  revalidatePath(LIST, 'layout');
  redirect(`${target}${target.includes('?') ? '&' : '?'}r=${outcome}`);
}

/** New draft; target = tenant|academy from the list the API returned for this account. */
export async function createCurriculum(form: FormData): Promise<void> {
  const t = await token();
  const [tenantId = '', academyId = ''] = field(form, 'target').split('|');
  const basedOn = field(form, 'based_on');
  if (!UUID.test(tenantId) || !UUID.test(academyId) || (basedOn && !UUID.test(basedOn)))
    redirect(`${LIST}?r=error:Invalid%20body`);
  await write(LIST, async () => {
    const c = await api<{ curriculum_id: string }>('/v1/curricula', {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: {
        academy_id: academyId,
        title: field(form, 'title'),
        description: field(form, 'description') || null,
        based_on: basedOn || null,
      },
    });
    return detailPath(tenantId, c.curriculum_id);
  });
}

function ids(form: FormData): { tenantId: string; id: string } {
  const tenantId = field(form, 'tenant_id');
  const id = field(form, 'curriculum_id');
  if (!UUID.test(tenantId) || !UUID.test(id)) redirect(LIST);
  return { tenantId, id };
}

export async function addUnit(form: FormData): Promise<void> {
  const { tenantId, id } = ids(form);
  const t = await token();
  const refs = form
    .getAll('technique_refs')
    .map(String)
    .filter((r) => TECHNIQUE.test(r));
  await write(detailPath(tenantId, id), async () => {
    await api(`/v1/curricula/${id}/units`, {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: {
        title: field(form, 'title'),
        objectives: field(form, 'objectives') || null,
        technique_refs: refs,
      },
    });
  });
}

export async function removeUnit(form: FormData): Promise<void> {
  const { tenantId, id } = ids(form);
  const unitId = field(form, 'unit_id');
  const t = await token();
  await write(detailPath(tenantId, id), async () => {
    if (!UUID.test(unitId)) throw new ApiError(422, 'Invalid body');
    await api(`/v1/curricula/${id}/units/${unitId}`, { method: 'DELETE', token: t, tenantId });
  });
}

export async function transitionCurriculum(form: FormData): Promise<void> {
  const { tenantId, id } = ids(form);
  const to = field(form, 'to') === 'archive' ? 'archive' : 'publish';
  const t = await token();
  await write(detailPath(tenantId, id), async () => {
    await api(`/v1/curricula/${id}/${to}`, {
      method: 'POST',
      token: t,
      tenantId,
      body: { expected_version: Number(field(form, 'version')) },
    });
  });
}

/** Plans a class on a unit (or clears it), from the class page. */
export async function planSession(form: FormData): Promise<void> {
  const tenantId = field(form, 'tenant_id');
  const sessionId = field(form, 'session_id');
  const unitId = field(form, 'curriculum_unit_id');
  if (!UUID.test(tenantId) || !UUID.test(sessionId)) redirect('/academia/clases');
  const t = await token();
  const back = `/academia/clases/${sessionId}?t=${tenantId}`;
  let outcome = 'saved';
  try {
    if (unitId && !UUID.test(unitId)) throw new ApiError(422, 'Invalid body');
    await api(`/v1/sessions/${sessionId}/plan`, {
      method: 'PUT',
      token: t,
      tenantId,
      body: { curriculum_unit_id: unitId || null },
    });
  } catch (e) {
    outcome = `error:${encodeURIComponent(reason(e))}`;
  }
  revalidatePath(`/academia/clases/${sessionId}`);
  redirect(`${back}&r=${outcome}`);
}
