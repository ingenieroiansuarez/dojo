'use server';

import { randomUUID } from 'node:crypto';
import { api, ApiError, apiUpload } from '../../lib/api';
import { field, token, UUID, write } from '../../lib/form';
import { evidenceUpload, parseClaim } from '../../lib/prior-history';

const BACK = '/historial-previo';
const NONE = '00000000-0000-4000-8000-000000000000';
/** The form carries a fresh id per render, so a resubmit replays instead of duplicating. */
const idOf = (form: FormData, name: string) => {
  const v = field(form, name);
  return UUID.test(v) ? v : randomUUID();
};
const claimId = (form: FormData) => {
  const v = field(form, 'claim_id');
  return UUID.test(v) ? v : NONE;
};

export async function createClaim(form: FormData): Promise<void> {
  const t = await token(BACK);
  const kind = field(form, 'kind') === 'training' ? 'training' : 'rank';
  const identityId = field(form, 'identity_id');
  await write(BACK, BACK, async () => {
    await api('/v1/me/history-claims', {
      method: 'POST',
      token: t,
      body: {
        claim_id: idOf(form, 'claim_id'),
        ...(UUID.test(identityId) ? { identity_id: identityId } : {}),
        kind,
        ...parseClaim(form, kind),
      },
    });
  });
}

export async function deleteClaim(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api(`/v1/me/history-claims/${claimId(form)}`, { method: 'DELETE', token: t });
  });
}

export async function shareClaim(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api(`/v1/me/history-claims/${claimId(form)}/shares`, {
      method: 'POST',
      token: t,
      body: { affiliation_id: field(form, 'affiliation_id') },
    });
  });
}

export async function unshareClaim(form: FormData): Promise<void> {
  const t = await token(BACK);
  const affiliationId = field(form, 'affiliation_id');
  await write(BACK, BACK, async () => {
    await api(
      `/v1/me/history-claims/${claimId(form)}/shares/${UUID.test(affiliationId) ? affiliationId : NONE}`,
      { method: 'DELETE', token: t },
    );
  });
}

/** A link (https only); the platform never opens it. */
export async function addLink(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api(`/v1/me/history-claims/${claimId(form)}/evidence`, {
      method: 'POST',
      token: t,
      body: {
        evidence_id: idOf(form, 'evidence_id'),
        url: field(form, 'url').trim(),
        label: field(form, 'label').trim() || null,
      },
    });
  });
}

/** A certificate photo or PDF; the API checks its real type and strips photo metadata. */
export async function addDocument(form: FormData): Promise<void> {
  const t = await token(BACK);
  const file = form.get('file');
  const label = field(form, 'label').trim().slice(0, 120);
  await write(BACK, BACK, async () => {
    if (!(file instanceof File)) throw new ApiError(422, 'Invalid document');
    const ok = evidenceUpload(file);
    if ('error' in ok)
      throw new ApiError(
        ok.error === 'type' ? 415 : 422,
        ok.error === 'type'
          ? 'Unsupported media type'
          : ok.error === 'size'
            ? 'Document too large'
            : 'Invalid document',
      );
    const q = label ? `?label=${encodeURIComponent(label)}` : '';
    await apiUpload(
      `/v1/me/history-claims/${claimId(form)}/evidence/${idOf(form, 'evidence_id')}${q}`,
      { token: t, contentType: ok.contentType, bytes: await file.arrayBuffer() },
    );
  });
}

export async function removeEvidence(form: FormData): Promise<void> {
  const t = await token(BACK);
  const evidenceId = field(form, 'evidence_id');
  await write(BACK, BACK, async () => {
    if (!UUID.test(evidenceId)) throw new ApiError(404, 'Evidence not found');
    await api(`/v1/me/history-claims/${claimId(form)}/evidence/${evidenceId}`, {
      method: 'DELETE',
      token: t,
    });
  });
}
