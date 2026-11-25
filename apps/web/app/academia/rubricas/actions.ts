'use server';

import { redirect } from 'next/navigation';
import { api, ApiError } from '../../../lib/api';
import { field, formKey, techniqueRefs, token, UUID, write } from '../../../lib/form';

const LIST = '/academia/rubricas';
const detailPath = (tenantId: string, id: string) => `${LIST}/${id}?t=${tenantId}`;

/** New draft (or a copy when based_on is set); target = tenant|academy offered by the page. */
export async function createRubric(form: FormData): Promise<void> {
  const [tenantId = '', academyId = ''] = field(form, 'target').split('|');
  const basedOn = field(form, 'based_on');
  if (!UUID.test(tenantId) || !UUID.test(academyId) || (basedOn && !UUID.test(basedOn)))
    redirect(`${LIST}?r=error:Invalid%20body`);
  const t = await token(LIST);
  const scale = field(form, 'scale_max');
  await write(LIST, LIST, async () => {
    const r = await api<{ rubric_id: string }>('/v1/rubrics', {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: {
        academy_id: academyId,
        title: field(form, 'title'),
        description: field(form, 'description') || null,
        based_on: basedOn || null,
        // A copy keeps the source scale unless the form sends one.
        ...(scale ? { scale_max: Number(scale) } : {}),
      },
    });
    return detailPath(tenantId, r.rubric_id);
  });
}

function ids(form: FormData): { tenantId: string; id: string } {
  const tenantId = field(form, 'tenant_id');
  const id = field(form, 'rubric_id');
  if (!UUID.test(tenantId) || !UUID.test(id)) redirect(LIST);
  return { tenantId, id };
}

export async function addCriterion(form: FormData): Promise<void> {
  const { tenantId, id } = ids(form);
  const t = await token(LIST);
  await write(LIST, detailPath(tenantId, id), async () => {
    await api(`/v1/rubrics/${id}/criteria`, {
      method: 'POST',
      token: t,
      tenantId,
      idempotencyKey: formKey(form),
      body: {
        dimension: field(form, 'dimension'),
        title: field(form, 'title'),
        description: field(form, 'description') || null,
        technique_refs: techniqueRefs(form),
      },
    });
  });
}

export async function removeCriterion(form: FormData): Promise<void> {
  const { tenantId, id } = ids(form);
  const criterionId = field(form, 'criterion_id');
  const t = await token(LIST);
  await write(LIST, detailPath(tenantId, id), async () => {
    if (!UUID.test(criterionId)) throw new ApiError(422, 'Invalid body');
    await api(`/v1/rubrics/${id}/criteria/${criterionId}`, {
      method: 'DELETE',
      token: t,
      tenantId,
    });
  });
}

export async function transitionRubric(form: FormData): Promise<void> {
  const { tenantId, id } = ids(form);
  const to = field(form, 'to') === 'archive' ? 'archive' : 'publish';
  const t = await token(LIST);
  await write(LIST, detailPath(tenantId, id), async () => {
    await api(`/v1/rubrics/${id}/${to}`, {
      method: 'POST',
      token: t,
      tenantId,
      body: { expected_version: Number(field(form, 'version')) },
    });
  });
}
