'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '../../../lib/api';
import { parseRank } from '../../../lib/progress';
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
const studentPath = (tenantId: string, affiliationId: string) =>
  `/academia/alumnos/${affiliationId}?t=${tenantId}`;

async function token(): Promise<string> {
  const t = await sessionToken();
  if (!t) redirect('/entrar?next=/academia/alumnos');
  return t;
}

/** Runs a write and comes back with its outcome (r=saved | r=error:<reason>). */
async function write(back: string, call: () => Promise<unknown>): Promise<never> {
  let outcome = 'saved';
  try {
    await call();
  } catch (e) {
    outcome = `error:${encodeURIComponent(reason(e))}`;
  }
  revalidatePath('/academia', 'layout');
  redirect(`${back}${back.includes('?') ? '&' : '?'}r=${outcome}`);
}

function ids(form: FormData): { tenantId: string; affiliationId: string } {
  const tenantId = field(form, 'tenant_id');
  const affiliationId = field(form, 'affiliation_id');
  if (!UUID.test(tenantId) || !UUID.test(affiliationId))
    redirect('/academia/alumnos?r=error:Invalid%20body');
  return { tenantId, affiliationId };
}

export async function createGoal(form: FormData): Promise<void> {
  const t = await token();
  const { tenantId, affiliationId } = ids(form);
  await write(studentPath(tenantId, affiliationId), () =>
    api('/v1/goals', {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: {
        affiliation_id: affiliationId,
        title: field(form, 'title'),
        technique_refs: form
          .getAll('technique_refs')
          .map(String)
          .filter((x) => TECHNIQUE.test(x)),
        target_date: field(form, 'target_date') || null,
      },
    }),
  );
}

export async function closeGoal(form: FormData): Promise<void> {
  const t = await token();
  const { tenantId, affiliationId } = ids(form);
  const goalId = field(form, 'goal_id');
  if (!UUID.test(goalId)) redirect(studentPath(tenantId, affiliationId));
  await write(studentPath(tenantId, affiliationId), () =>
    api(`/v1/goals/${goalId}/close`, {
      method: 'POST',
      token: t,
      tenantId,
      body: { status: field(form, 'status'), expected_version: Number(field(form, 'version')) },
    }),
  );
}

export async function proposePromotion(form: FormData): Promise<void> {
  const t = await token();
  const { tenantId, affiliationId } = ids(form);
  const rank = parseRank(field(form, 'rank'));
  if (!rank) redirect(`${studentPath(tenantId, affiliationId)}&r=error:Invalid%20rank`);
  await write(studentPath(tenantId, affiliationId), () =>
    api('/v1/promotions', {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: { affiliation_id: affiliationId, evaluation_id: field(form, 'evaluation_id'), ...rank },
    }),
  );
}

/** Approve or reject; back to where the decision was taken (student page or pending list). */
export async function decidePromotion(form: FormData): Promise<void> {
  const t = await token();
  const tenantId = field(form, 'tenant_id');
  const promotionId = field(form, 'promotion_id');
  const back = field(form, 'back') === 'pending' ? '/academia/graduaciones' : null;
  const affiliationId = field(form, 'affiliation_id');
  if (!UUID.test(tenantId) || !UUID.test(promotionId) || (!back && !UUID.test(affiliationId)))
    redirect('/academia/graduaciones?r=error:Invalid%20body');
  const decision = field(form, 'decision');
  await write(back ?? studentPath(tenantId, affiliationId), () =>
    api(`/v1/promotions/${promotionId}/decision`, {
      method: 'POST',
      token: t,
      tenantId,
      body: {
        decision,
        ...(decision === 'reject' ? { reason: field(form, 'reason') } : {}),
        expected_version: Number(field(form, 'version')),
      },
    }),
  );
}

/** E01-03: a master issuer signs an approved graduation as a verifiable credential (idempotent). */
export async function issueCredential(form: FormData): Promise<void> {
  const t = await token();
  const { tenantId, affiliationId } = ids(form);
  const promotionId = field(form, 'promotion_id');
  if (!UUID.test(promotionId))
    redirect(`${studentPath(tenantId, affiliationId)}&r=error:Invalid%20body`);
  await write(studentPath(tenantId, affiliationId), () =>
    api(`/v1/promotions/${promotionId}/credential`, { method: 'POST', token: t, tenantId }),
  );
}

/** US05: the academy confirms a sparring entry the student shared, as it is now. */
export async function validateSparring(form: FormData): Promise<void> {
  const t = await token();
  const { tenantId, affiliationId } = ids(form);
  const entryId = field(form, 'entry_id');
  if (!UUID.test(entryId))
    redirect(`${studentPath(tenantId, affiliationId)}&r=error:Invalid%20body`);
  await write(studentPath(tenantId, affiliationId), () =>
    api(`/v1/journal/${entryId}/validation`, {
      method: 'POST',
      token: t,
      tenantId,
      body: { expected_version: Number(field(form, 'version')) },
    }),
  );
}

/** E01-02 (D02-05): testimony, verification or certification of a shared prior-history claim. */
export async function attestClaim(form: FormData): Promise<void> {
  const t = await token();
  const { tenantId, affiliationId } = ids(form);
  const claimId = field(form, 'claim_id');
  const kind = field(form, 'kind');
  if (!UUID.test(claimId) || !['testimony', 'verification', 'certification'].includes(kind))
    redirect(`${studentPath(tenantId, affiliationId)}&r=error:Invalid%20body`);
  const note = field(form, 'note').trim();
  await write(studentPath(tenantId, affiliationId), () =>
    api(`/v1/history-claims/${claimId}/attestations`, {
      method: 'POST',
      token: t,
      tenantId,
      body: {
        kind,
        expected_version: Number(field(form, 'version')),
        ...(note ? { note: note.slice(0, 500) } : {}),
      },
    }),
  );
}
