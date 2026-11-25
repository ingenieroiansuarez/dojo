'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '../../lib/api';
import { sessionToken } from '../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const field = (form: FormData, name: string) => String(form.get(name) ?? '');
/** The form carries a fresh id per render, so a resubmit replays instead of duplicating. */
const clientId = (form: FormData, name: string) => {
  const v = field(form, name);
  return UUID.test(v) ? v : randomUUID();
};

async function token(): Promise<string> {
  const t = await sessionToken();
  if (!t) redirect('/entrar?next=/progreso');
  return t;
}

async function write(call: () => Promise<unknown>): Promise<never> {
  let outcome = 'saved';
  try {
    await call();
  } catch (e) {
    outcome = `error:${encodeURIComponent(e instanceof ApiError ? e.title : 'error')}`;
  }
  revalidatePath('/progreso');
  redirect(`/progreso?r=${outcome}`);
}

export async function createPersonalGoal(form: FormData): Promise<void> {
  const t = await token();
  const identityId = field(form, 'identity_id');
  await write(() =>
    api('/v1/me/goals', {
      method: 'POST',
      token: t,
      body: {
        goal_id: clientId(form, 'goal_id'),
        ...(UUID.test(identityId) ? { identity_id: identityId } : {}),
        title: field(form, 'title'),
        target_date: field(form, 'target_date') || null,
      },
    }),
  );
}

export async function closePersonalGoal(form: FormData): Promise<void> {
  const t = await token();
  const goalId = field(form, 'goal_id');
  if (!UUID.test(goalId)) redirect('/progreso');
  await write(() =>
    api(`/v1/me/goals/${goalId}/close`, {
      method: 'POST',
      token: t,
      body: { status: field(form, 'status'), expected_version: Number(field(form, 'version')) },
    }),
  );
}
