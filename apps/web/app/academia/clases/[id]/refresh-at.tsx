'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Re-renders the page when check-in opens, so a room screen prepared in advance switches to the
 * rotating QR by itself. Checks again every minute in case the device clock or a sleeping tab
 * delays the timer.
 */
export function RefreshAt({ at }: { at: string }) {
  const router = useRouter();
  useEffect(() => {
    const target = Date.parse(at);
    if (Number.isNaN(target)) return;
    const tick = () => {
      if (Date.now() >= target) router.refresh();
    };
    const once = setTimeout(tick, Math.min(Math.max(target - Date.now(), 0) + 1000, 2 ** 31 - 1));
    const every = setInterval(tick, 60_000);
    return () => {
      clearTimeout(once);
      clearInterval(every);
    };
  }, [at, router]);
  return null;
}
