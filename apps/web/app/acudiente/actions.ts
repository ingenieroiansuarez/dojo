'use server';

import { api } from '../../lib/api';
import { field, token, UUID, write } from '../../lib/form';

const BACK = '/acudiente';
const NONE = '00000000-0000-4000-8000-000000000000';
const id = (form: FormData, name: string) => {
  const v = field(form, name);
  return UUID.test(v) ? v : NONE;
};

/** Withdraws the minor's participation consent with one academy (it stops seeing shared data). */
export async function revokeConsent(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api(`/v1/consents/${id(form, 'consent_id')}/revoke`, { method: 'POST', token: t });
  });
}

/** Gives a new consent on the document version the guardian was shown. */
export async function grantConsent(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api('/v1/consents', {
      method: 'POST',
      token: t,
      body: { affiliation_id: id(form, 'affiliation_id'), document_id: id(form, 'document_id') },
    });
  });
}
