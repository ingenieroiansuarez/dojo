'use client';

import { useActionState, useEffect, useState } from 'react';
import { t, type Locale, type MessageKey } from '@mas/design';
import { redeemInvitation, type JoinState } from '../actions';
import { isInvitationToken, JOIN_PATH, tokenFromHash } from '../../lib/join-link';

// Keeps the secret across the sign-in round trip (the fragment is lost on redirect). Tab-scoped.
const KEY = 'mas.invitation';

const store = (value: string | null) => {
  try {
    if (value) sessionStorage.setItem(KEY, value);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the fragment alone still works.
  }
};

const kept = (): string | null => {
  try {
    const v = sessionStorage.getItem(KEY) ?? '';
    return isInvitationToken(v) ? v : null;
  } catch {
    return null;
  }
};

export function JoinRequest({ lang, signedIn }: { lang: Locale; signedIn: boolean }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    // Reads the fragment on load and on every same-tab fragment navigation (a new link pasted).
    const read = (initial: boolean) => {
      const fromHash = tokenFromHash(window.location.hash);
      if (fromHash) store(fromHash);
      if (fromHash || initial) setToken(fromHash ?? kept());
      // Drop the secret from the address bar and history.
      if (window.location.hash) history.replaceState(null, '', JOIN_PATH);
    };
    read(true);
    const onHash = () => read(false);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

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
      ) : (
        // Keyed by the secret: a different invitation starts with a fresh form and result.
        <JoinForm key={token} lang={lang} token={token} />
      )}
    </>
  );
}

const STATUS_KEYS: Record<string, MessageKey> = {
  approved: 'affiliation.approved',
  rejected: 'affiliation.rejected',
  inactive: 'affiliation.inactive',
  alumni: 'affiliation.alumni',
};

function JoinForm({ lang, token }: { lang: Locale; token: string }) {
  const [state, action, pending] = useActionState<JoinState, FormData>(redeemInvitation, {
    status: 'idle',
  });
  useEffect(() => {
    if (state.status === 'sent') store(null);
  }, [state.status]);

  if (state.status === 'sent') {
    const existing = STATUS_KEYS[state.affiliationStatus];
    return (
      <p role="status">
        {existing
          ? t(lang, 'join.existing', {
              academy: state.academyName,
              status: t(lang, existing),
            })
          : t(lang, 'join.sent', { academy: state.academyName })}
      </p>
    );
  }
  return (
    <form action={action}>
      <input type="hidden" name="token" value={token} />
      <button type="submit" disabled={pending}>
        {t(lang, 'join.submit')}
      </button>
      {state.status === 'error' ? (
        <p role="alert">{t(lang, 'error.generic', { reason: state.reason })}</p>
      ) : null}
    </form>
  );
}
