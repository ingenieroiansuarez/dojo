'use client';

import { useActionState } from 'react';
import { formatDate, t, type Locale } from '@mas/design';
import { createInvitation, type InviteState } from '../../actions';

export interface InviteTarget {
  value: string;
  label: string;
}

export function InviteForm({ lang, targets }: { lang: Locale; targets: InviteTarget[] }) {
  const [state, action, pending] = useActionState<InviteState, FormData>(createInvitation, {
    status: 'idle',
  });
  return (
    <>
      <form action={action} className="mas-form">
        <label>
          {t(lang, 'invite.academy')}
          <select name="target" defaultValue={targets[0]!.value}>
            {targets.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t(lang, 'invite.maxUses')}
          <input name="max_uses" type="number" min={1} max={500} defaultValue={1} required />
        </label>
        <label>
          {t(lang, 'invite.hours')}
          <input
            name="expires_in_hours"
            type="number"
            min={1}
            max={720}
            defaultValue={168}
            required
          />
        </label>
        <button type="submit" disabled={pending}>
          {t(lang, 'invite.submit')}
        </button>
      </form>
      {state.status === 'error' ? (
        <p role="alert">{t(lang, 'error.generic', { reason: state.reason })}</p>
      ) : null}
      {state.status === 'created' ? (
        <section aria-live="polite" className="mas-invite">
          <p>{t(lang, 'invite.ready')}</p>
          <div
            role="img"
            aria-label={t(lang, 'invite.qrLabel')}
            className="mas-qr"
            // SVG produced on the server by lib/qr.ts from our own URL, not user HTML.
            dangerouslySetInnerHTML={{ __html: state.svg }}
          />
          <label>
            {t(lang, 'invite.link')}
            <input readOnly value={state.url} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <p>{t(lang, 'invite.expires', { date: formatDate(new Date(state.expiresAt), lang) })}</p>
        </section>
      ) : null}
    </>
  );
}
