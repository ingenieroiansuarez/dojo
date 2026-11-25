'use client';

import { useActionState, useEffect, useState } from 'react';
import { t, type Locale } from '@mas/design';
import { checkIn, type CheckInState } from '../academia/clases/actions';
import { CHECKIN_PATH, codeFromHash, isCheckinCode } from '../../lib/checkin';

// Keeps the code across a sign-in round trip (the fragment is lost on redirect). Tab-scoped; the
// code itself expires within a minute.
const KEY = 'mas.checkin';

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
    return isCheckinCode(v) ? v : null;
  } catch {
    return null;
  }
};

export interface Who {
  value: string;
  label: string;
}

export function CheckInForm({
  lang,
  signedIn,
  who,
}: {
  lang: Locale;
  signedIn: boolean;
  who: Who[];
}) {
  const [code, setCode] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const read = (initial: boolean) => {
      const fromHash = codeFromHash(window.location.hash);
      if (fromHash) store(fromHash);
      if (fromHash || initial) setCode(fromHash ?? kept());
      if (window.location.hash) history.replaceState(null, '', CHECKIN_PATH);
    };
    read(true);
    const onHash = () => read(false);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (code === undefined) return null;
  return (
    <>
      <h1>{t(lang, 'checkin.title')}</h1>
      {code === null ? (
        <p>{t(lang, 'checkin.invalid')}</p>
      ) : !signedIn ? (
        <p>
          <a href={`/entrar?next=${CHECKIN_PATH}`}>{t(lang, 'checkin.signIn')}</a>
        </p>
      ) : (
        <Submit key={code} lang={lang} code={code} who={who} />
      )}
    </>
  );
}

function Submit({ lang, code, who }: { lang: Locale; code: string; who: Who[] }) {
  const [state, action, pending] = useActionState<CheckInState, FormData>(checkIn, {
    status: 'idle',
  });
  useEffect(() => {
    if (state.status === 'done') store(null);
  }, [state.status]);
  if (state.status === 'done')
    return (
      <p role="status">
        {t(lang, 'checkin.done', { session: state.session, academy: state.academy })}
      </p>
    );
  return (
    <form action={action} className="mas-form">
      <input type="hidden" name="code" value={code} />
      {who.length === 1 && who[0]!.value ? (
        <input type="hidden" name="identity_id" value={who[0]!.value} />
      ) : null}
      {who.length > 1 ? (
        <label>
          {t(lang, 'checkin.who')}
          <select name="identity_id" defaultValue={who[0]!.value}>
            {who.map((w) => (
              <option key={w.value} value={w.value}>
                {w.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <button type="submit" disabled={pending}>
        {t(lang, 'checkin.submit')}
      </button>
      {state.status === 'error' ? (
        <p role="alert">
          {state.reason === 'Check-in code not valid'
            ? t(lang, 'checkin.expired')
            : t(lang, 'error.generic', { reason: state.reason })}
        </p>
      ) : null}
    </form>
  );
}
