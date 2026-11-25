'use client';

import { useActionState } from 'react';
import { t, type Locale } from '@mas/design';
import { createClass, type CreateClassState } from './actions';

export interface BranchOption {
  value: string;
  label: string;
}

export function CreateClassForm({
  lang,
  branches,
  idempotencyKey,
}: {
  lang: Locale;
  branches: BranchOption[];
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState<CreateClassState, FormData>(createClass, {
    status: 'idle',
  });
  return (
    <form action={action} className="mas-form">
      <input type="hidden" name="idempotency_key" value={idempotencyKey} />
      <label>
        {t(lang, 'classes.branch')}
        <select name="target" defaultValue={branches[0]!.value}>
          {branches.map((b) => (
            <option key={b.value} value={b.value}>
              {b.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t(lang, 'classes.name')}
        <input name="title" required maxLength={120} />
      </label>
      <label>
        {t(lang, 'jour.modality')}
        <select name="modality" defaultValue="gi">
          <option value="gi">{t(lang, 'jour.modality.gi')}</option>
          <option value="nogi">{t(lang, 'jour.modality.nogi')}</option>
        </select>
      </label>
      <label>
        {t(lang, 'classes.start')}
        <input name="starts_at" type="datetime-local" required />
      </label>
      <label>
        {t(lang, 'classes.duration')}
        <input
          name="duration"
          type="number"
          min={15}
          max={480}
          step={5}
          defaultValue={60}
          required
        />
      </label>
      <label>
        {t(lang, 'classes.capacity')}
        <input name="capacity" type="number" min={1} max={500} defaultValue={20} required />
      </label>
      <button type="submit" disabled={pending}>
        {t(lang, 'classes.submit')}
      </button>
      {state.status === 'error' ? (
        <p role="alert">{t(lang, 'error.generic', { reason: state.reason })}</p>
      ) : null}
    </form>
  );
}
