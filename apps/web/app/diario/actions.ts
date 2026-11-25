'use server';

import { randomUUID } from 'node:crypto';
import { api, ApiError, apiUpload } from '../../lib/api';
import { field, token, UUID, write } from '../../lib/form';
import { mediaUpload, parseCompetition, parseRounds, parseTags } from '../../lib/journal';

const BACK = '/diario';
const TECHNIQUE = /^T[0-9]{3,4}$/;
/** The form carries a fresh id per render, so a resubmit replays instead of duplicating. */
const clientId = (form: FormData) => {
  const v = field(form, 'entry_id');
  return UUID.test(v) ? v : randomUUID();
};

export async function createEntry(form: FormData): Promise<void> {
  const t = await token(BACK);
  const raw = field(form, 'kind');
  const kind = raw === 'sparring' || raw === 'competition' ? raw : 'diary';
  const identityId = field(form, 'identity_id');
  await write(BACK, BACK, async () => {
    await api('/v1/me/journal', {
      method: 'POST',
      token: t,
      body: {
        entry_id: clientId(form),
        ...(UUID.test(identityId) ? { identity_id: identityId } : {}),
        kind,
        modality: field(form, 'modality'),
        occurred_on: field(form, 'occurred_on'),
        title: field(form, 'title') || null,
        notes: field(form, 'notes') || null,
        tags: parseTags(field(form, 'tags')),
        technique_refs: form
          .getAll('technique_refs')
          .map(String)
          .filter((x) => TECHNIQUE.test(x)),
        ...(kind === 'sparring' ? { rounds: parseRounds(form) } : {}),
        ...(kind === 'competition' ? { competition: parseCompetition(form) } : {}),
      },
    });
  });
}

function entryId(form: FormData): string {
  const id = field(form, 'entry_id');
  return UUID.test(id) ? id : '00000000-0000-4000-8000-000000000000';
}

export async function shareEntry(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api(`/v1/me/journal/${entryId(form)}/shares`, {
      method: 'POST',
      token: t,
      body: { affiliation_id: field(form, 'affiliation_id') },
    });
  });
}

export async function unshareEntry(form: FormData): Promise<void> {
  const t = await token(BACK);
  const affiliationId = field(form, 'affiliation_id');
  await write(BACK, BACK, async () => {
    await api(
      `/v1/me/journal/${entryId(form)}/shares/${UUID.test(affiliationId) ? affiliationId : '00000000-0000-4000-8000-000000000000'}`,
      { method: 'DELETE', token: t },
    );
  });
}

export async function deleteEntry(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api(`/v1/me/journal/${entryId(form)}`, { method: 'DELETE', token: t });
  });
}

/** D03-07: attaches a photo, voice note or short video; the API checks its real type. */
export async function addMedia(form: FormData): Promise<void> {
  const t = await token(BACK);
  const file = form.get('file');
  const mediaId = field(form, 'media_id');
  await write(BACK, BACK, async () => {
    if (!(file instanceof File)) throw new ApiError(422, 'Invalid media');
    const ok = mediaUpload(file);
    if ('error' in ok)
      throw new ApiError(
        ok.error === 'type' ? 415 : 422,
        ok.error === 'type'
          ? 'Unsupported media type'
          : ok.error === 'size'
            ? 'Media too large'
            : 'Invalid media',
      );
    await apiUpload(
      `/v1/me/journal/${entryId(form)}/media/${UUID.test(mediaId) ? mediaId : randomUUID()}`,
      { token: t, contentType: ok.contentType, bytes: await file.arrayBuffer() },
    );
  });
}

export async function removeMedia(form: FormData): Promise<void> {
  const t = await token(BACK);
  const mediaId = field(form, 'media_id');
  await write(BACK, BACK, async () => {
    if (!UUID.test(mediaId)) throw new ApiError(404, 'Media not found');
    await api(`/v1/me/journal/${entryId(form)}/media/${mediaId}`, { method: 'DELETE', token: t });
  });
}
