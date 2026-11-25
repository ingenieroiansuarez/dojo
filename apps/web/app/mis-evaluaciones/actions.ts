'use server';

import { redirect } from 'next/navigation';
import { api } from '../../lib/api';
import { formScores } from '../../lib/evaluations';
import { field, token, UUID, uuids, write } from '../../lib/form';

const PAGE = '/mis-evaluaciones';

/** Self-assessment, for the account's own identity or a minor it is the verified guardian of. */
export async function selfAssess(form: FormData): Promise<void> {
  const rubricId = field(form, 'rubric_id');
  const identityId = field(form, 'identity_id');
  if (!UUID.test(rubricId) || (identityId && !UUID.test(identityId)))
    redirect(`${PAGE}?r=error:Invalid%20body`);
  const t = await token(PAGE);
  await write(PAGE, PAGE, async () => {
    await api('/v1/me/self-assessments', {
      method: 'POST',
      token: t,
      body: {
        rubric_id: rubricId,
        ...(identityId ? { identity_id: identityId } : {}),
        scores: formScores(form, uuids(form, 'criterion_ids')),
        comment: field(form, 'comment') || null,
        shared_with_academy: field(form, 'shared_with_academy') === 'on',
      },
    });
  });
}

export async function shareSelfAssessment(form: FormData): Promise<void> {
  const id = field(form, 'evaluation_id');
  if (!UUID.test(id)) redirect(PAGE);
  const t = await token(PAGE);
  await write(PAGE, PAGE, async () => {
    await api(`/v1/me/self-assessments/${id}/share`, {
      method: 'PUT',
      token: t,
      body: { shared: field(form, 'shared') === 'true' },
    });
  });
}
