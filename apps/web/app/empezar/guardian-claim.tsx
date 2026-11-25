'use client';

import { useActionState } from 'react';
import { t, type Locale } from '@mas/design';
import { claimGuardianCode, type ClaimState } from '../actions';

export function GuardianClaim({ lang }: { lang: Locale }) {
  const [state, action, pending] = useActionState<ClaimState, FormData>(claimGuardianCode, {
    status: 'idle',
  });
  if (state.status === 'verified')
    return <p role="status">{t(lang, 'start.claimed', { minor: state.minorName })}</p>;
  return (
    <form action={action} className="mas-form">
      <p>{t(lang, 'start.claim')}</p>
      <label>
        {t(lang, 'start.claimCode')}
        <input name="code" autoComplete="off" spellCheck={false} required />
      </label>
      <button type="submit" disabled={pending}>
        {t(lang, 'start.claimSubmit')}
      </button>
      {state.status === 'error' ? (
        <p role="alert">{t(lang, 'error.generic', { reason: state.reason })}</p>
      ) : null}
    </form>
  );
}
