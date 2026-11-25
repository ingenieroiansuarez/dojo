import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ApiError } from './api';
import { sessionToken } from './session';

/** Helpers shared by server actions that write and come back with ?r=saved|error:<reason>. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{8,128}$/;
const TECHNIQUE = /^T[0-9]{3,4}$/;

export const field = (form: FormData, name: string) => String(form.get(name) ?? '');
export const formKey = (form: FormData) => {
  const k = field(form, 'idempotency_key');
  return KEY.test(k) ? k : randomUUID();
};
export const uuids = (form: FormData, name: string) =>
  form
    .getAll(name)
    .map(String)
    .filter((v) => UUID.test(v));
export const techniqueRefs = (form: FormData) =>
  form
    .getAll('technique_refs')
    .map(String)
    .filter((r) => TECHNIQUE.test(r));

export async function token(back: string): Promise<string> {
  const t = await sessionToken();
  if (!t) redirect(`/entrar?next=${back.split('?')[0]}`);
  return t;
}

/** Runs a write; the call may return another page to land on (e.g. the created item). */
export async function write(
  revalidate: string,
  back: string,
  call: () => Promise<string | void>,
): Promise<never> {
  let target = back;
  let outcome = 'saved';
  try {
    target = (await call()) ?? back;
  } catch (e) {
    outcome = `error:${encodeURIComponent(e instanceof ApiError ? e.title : 'error')}`;
  }
  revalidatePath(revalidate, 'layout');
  redirect(`${target}${target.includes('?') ? '&' : '?'}r=${outcome}`);
}
