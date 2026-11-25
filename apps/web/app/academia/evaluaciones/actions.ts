'use server';

import { redirect } from 'next/navigation';
import { api, ApiError } from '../../../lib/api';
import { formScores } from '../../../lib/evaluations';
import { field, formKey, token, UUID, uuids, write } from '../../../lib/form';

const LIST = '/academia/evaluaciones';
const detailPath = (tenantId: string, id: string) => `${LIST}/${id}?t=${tenantId}`;
const orNull = (v: string) => v || null;

/** Official evaluation: one score per criterion of the chosen published rubric. */
export async function submitEvaluation(form: FormData): Promise<void> {
  const tenantId = field(form, 'tenant_id');
  const rubricId = field(form, 'rubric_id');
  const affiliationId = field(form, 'affiliation_id');
  if (![tenantId, rubricId, affiliationId].every((v) => UUID.test(v)))
    redirect(`${LIST}?r=error:Invalid%20body`);
  const back = `${LIST}?t=${tenantId}&rubric=${rubricId}&student=${affiliationId}`;
  const t = await token(LIST);
  await write(LIST, back, async () => {
    const e = await api<{ evaluation_id: string }>('/v1/evaluations', {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: {
        affiliation_id: affiliationId,
        rubric_id: rubricId,
        scores: formScores(form, uuids(form, 'criterion_ids')),
        comment: orNull(field(form, 'comment')),
        evidence: orNull(field(form, 'evidence')),
        recommendation: orNull(field(form, 'recommendation')),
        indicators: orNull(field(form, 'indicators')),
      },
    });
    return detailPath(tenantId, e.evaluation_id);
  });
}

function ids(form: FormData): { tenantId: string; id: string } {
  const tenantId = field(form, 'tenant_id');
  const id = field(form, 'evaluation_id');
  if (!UUID.test(tenantId) || !UUID.test(id)) redirect(LIST);
  return { tenantId, id };
}

export async function decideEvaluation(form: FormData): Promise<void> {
  const { tenantId, id } = ids(form);
  // The pressed button names the decision; nothing is approved by default.
  const decision = field(form, 'decision');
  const t = await token(LIST);
  await write(LIST, detailPath(tenantId, id), async () => {
    if (decision !== 'approve' && decision !== 'return') throw new ApiError(422, 'Invalid body');
    await api(`/v1/evaluations/${id}/decision`, {
      method: 'POST',
      token: t,
      tenantId,
      body: {
        decision,
        note: orNull(field(form, 'note')),
        expected_version: Number(field(form, 'version')),
      },
    });
  });
}

export async function savePrivate(form: FormData): Promise<void> {
  const { tenantId, id } = ids(form);
  const t = await token(LIST);
  await write(LIST, detailPath(tenantId, id), async () => {
    await api(`/v1/evaluations/${id}/private`, {
      method: 'PUT',
      token: t,
      tenantId,
      body: {
        recommendation: orNull(field(form, 'recommendation')),
        indicators: orNull(field(form, 'indicators')),
      },
    });
  });
}
