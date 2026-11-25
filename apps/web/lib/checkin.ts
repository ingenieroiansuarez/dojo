/**
 * Class check-in (E02-01). The rotating code travels in the URL fragment, like invitations, so it
 * never reaches server logs or Referer headers. Codes are 32 random bytes in base64url.
 */
export const CHECKIN_PATH = '/asistencia';

const CODE = /^[A-Za-z0-9_-]{43}$/;

export function isCheckinCode(value: string): boolean {
  return CODE.test(value);
}

export function checkinUrl(origin: string, code: string): string {
  if (!isCheckinCode(code)) throw new Error('not a check-in code');
  const url = new URL(CHECKIN_PATH, origin);
  url.hash = `c=${code}`;
  return url.toString();
}

export function codeFromHash(hash: string): string | null {
  const m = /^#?c=([A-Za-z0-9_-]+)$/.exec(hash);
  return m && isCheckinCode(m[1]!) ? m[1]! : null;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Offset (ms) of a time zone at a given instant: local wall time minus UTC. */
function offsetAt(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(instant))
      .map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return wall - Math.floor(instant / 1000) * 1000;
}

/**
 * A `datetime-local` value typed by staff is the wall time of the branch, not of the browser or
 * the server. Converts it to an instant. Returns null for malformed input or unknown zones.
 */
export function zonedToUtc(local: string, timeZone: string): Date | null {
  const m = LOCAL.exec(local);
  if (!m) return null;
  const guess = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  try {
    let t = guess - offsetAt(guess, timeZone);
    // Second pass settles instants next to a daylight-saving change.
    t = guess - offsetAt(t, timeZone);
    return new Date(t);
  } catch {
    return null;
  }
}

/** Where a session stands for check-in, from the times the API returns. */
export function checkinPhase(
  s: { checkin_opens_at: string; ends_at: string; status: string },
  now = Date.now(),
): 'cancelled' | 'not_yet' | 'open' | 'ended' {
  if (s.status !== 'scheduled') return 'cancelled';
  if (now < Date.parse(s.checkin_opens_at)) return 'not_yet';
  if (now < Date.parse(s.ends_at)) return 'open';
  return 'ended';
}
