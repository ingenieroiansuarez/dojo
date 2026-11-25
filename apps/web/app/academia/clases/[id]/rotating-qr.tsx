'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { t, type Locale } from '@mas/design';
import { rotateCode, type CodeState } from '../actions';

/**
 * The screen in the room. Asks for a fresh code every refresh_after_seconds and refreshes the
 * attendance list with it, so staff see students arrive. Stops when the tab is hidden: no code is
 * issued for a screen nobody is looking at.
 */
export function RotatingQr({
  lang,
  tenantId,
  sessionId,
}: {
  lang: Locale;
  tenantId: string;
  sessionId: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<CodeState | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const tick = async () => {
      if (document.visibilityState !== 'visible') {
        timer = setTimeout(tick, 2000);
        return;
      }
      const next = await rotateCode(tenantId, sessionId);
      if (stopped) return;
      setState(next);
      router.refresh();
      // On error (check-in just closed, session expired) back off instead of hammering the API.
      timer = setTimeout(tick, next.status === 'ok' ? next.refreshAfter * 1000 : 15_000);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [tenantId, sessionId, router]);

  if (!state) return null;
  if (state.status === 'error')
    return <p role="alert">{t(lang, 'error.generic', { reason: state.reason })}</p>;
  return (
    <section className="mas-invite">
      <p>{t(lang, 'session.qrHelp')}</p>
      <div
        role="img"
        aria-label={t(lang, 'session.qrLabel')}
        className="mas-qr"
        // SVG produced on the server by lib/qr.ts from our own URL, not user HTML.
        dangerouslySetInnerHTML={{ __html: state.svg }}
      />
    </section>
  );
}
