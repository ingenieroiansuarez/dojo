'use client';

import { useActionState, useEffect, useState } from 'react';
import { t, type Locale } from '@mas/design';
import { redeemInvitation, type JoinState } from '../actions';
import { isInvitationToken, JOIN_PATH, tokenFromHash } from '../../lib/join-link';

// Keeps the secret across the sign-in round trip (the fragment is lost on redirect). Tab-scoped.
const KEY = 'mas.invitation';

export function JoinRequest({ lang, signedIn }: { lang: Locale; signedIn: boolean }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [state, action, pending] = useActionState<JoinState, FormData>(redeemInvitation, {
    status: 'idle',
  });

  useEffect(() => {
    let found = tokenFromHash(window.location.hash);
    try {
      if (found) sessionStorage.setItem(KEY, found);
      else {
        const kept = sessionStorage.getItem(KEY) ?? '';
        found = isInvitationToken(kept) ? kept : null;
      }
    } catch {
      // Storage blocked: the fragment alone still works.
    }
    // Drop the secret from the address bar and history.
    if (window.location.hash) history.replaceState(null, '', JOIN_PATH);
    setToken(found);
  }, []);

  useEffect(() => {
    if (state.status === 'sent')
      try {
        sessionStorage.removeItem(KEY);
      } catch {
        /* ignore */
      }
  }, [state.status]);

  if (token === undefined) return null;
  return (
    <>
      <h1>{t(lang, 'join.title')}</h1>
      {token === null ? (
        <p role="alert">{t(lang, 'join.invalid')}</p>
      ) : !signedIn ? (
        <p>
          <a href={`/entrar?next=${JOIN_PATH}`}>{t(lang, 'join.signIn')}</a>
        </p>
      ) : state.status === 'sent' ? (
        <p role="status">{t(lang, 'join.sent', { academy: state.academyName })}</p>
      ) : (
        <form action={action}>
          <input type="hidden" name="token" value={token} />
          <button type="submit" disabled={pending}>
            {t(lang, 'join.submit')}
          </button>
          {state.status === 'error' ? (
            <p role="alert">{t(lang, 'error.generic', { reason: state.reason })}</p>
          ) : null}
        </form>
      )}
    </>
  );
}
