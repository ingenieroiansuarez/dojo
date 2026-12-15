'use server';

import { randomUUID } from 'node:crypto';
import { api } from '../../lib/api';
import { field, token, UUID, write } from '../../lib/form';
import { parseProposal, parseSource } from '../../lib/lineage';

const BACK = '/linaje';
const NONE = '00000000-0000-4000-8000-000000000000';
/** The form carries a fresh id per render, so a resubmit replays instead of duplicating. */
const idOf = (form: FormData, name: string) => {
  const v = field(form, name);
  return UUID.test(v) ? v : randomUUID();
};
const edgeId = (form: FormData) => {
  const v = field(form, 'edge_id');
  return UUID.test(v) ? v : NONE;
};
const version = (form: FormData) => Number.parseInt(field(form, 'version'), 10) || 0;

export async function saveProfile(form: FormData): Promise<void> {
  const t = await token(BACK);
  const expected = version(form);
  await write(BACK, BACK, async () => {
    await api('/v1/me/lineage/profile', {
      method: 'PUT',
      token: t,
      body: {
        display_name: field(form, 'display_name').trim(),
        visible: field(form, 'visible') === 'on',
        ...(expected > 0 ? { expected_version: expected } : {}),
      },
    });
  });
}

export async function proposeEdge(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api('/v1/me/lineage/edges', {
      method: 'POST',
      token: t,
      body: { edge_id: idOf(form, 'edge_id'), ...parseProposal(form) },
    });
  });
}

async function transition(form: FormData, action: 'confirm' | 'reject' | 'withdraw') {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api(`/v1/me/lineage/edges/${edgeId(form)}/${action}`, {
      method: 'POST',
      token: t,
      body: { expected_version: version(form) },
    });
  });
}

export async function confirmEdge(form: FormData): Promise<void> {
  await transition(form, 'confirm');
}

export async function rejectEdge(form: FormData): Promise<void> {
  await transition(form, 'reject');
}

export async function withdrawEdge(form: FormData): Promise<void> {
  await transition(form, 'withdraw');
}

export async function addSource(form: FormData): Promise<void> {
  const t = await token(BACK);
  await write(BACK, BACK, async () => {
    await api(`/v1/me/lineage/edges/${edgeId(form)}/sources`, {
      method: 'POST',
      token: t,
      body: { source_id: idOf(form, 'source_id'), ...parseSource(form) },
    });
  });
}

export async function removeSource(form: FormData): Promise<void> {
  const t = await token(BACK);
  const sourceId = field(form, 'source_id');
  await write(BACK, BACK, async () => {
    await api(
      `/v1/me/lineage/edges/${edgeId(form)}/sources/${UUID.test(sourceId) ? sourceId : NONE}`,
      { method: 'DELETE', token: t },
    );
  });
}
