import { formatDateTime, t, type Locale, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../lib/api';
import { requestLocale } from '../../lib/locale';
import { sessionToken } from '../../lib/session';
import { CheckInForm, type Who } from './checkin-form';

export const dynamic = 'force-dynamic';

interface MyAttendance {
  attendance_id: string;
  identity_id: string;
  managed: boolean;
  academy_name: string;
  session_title: string;
  starts_at: string;
  status: string;
  method: string;
}

const label = (lang: Locale, prefix: string, code: string) =>
  t(lang, `${prefix}.${code}` as MessageKey);

/** Opened from the class QR (#c=…). Also the attendance passport (SPORT-10, PARENT-08). */
export default async function Attendance() {
  const lang = await requestLocale();
  const token = await sessionToken();
  let who: Who[] = [];
  let history: MyAttendance[] = [];
  let names = new Map<string, string>();
  let signedIn = Boolean(token);
  if (token) {
    try {
      const [affiliations, mine] = await Promise.all([
        api<{
          items: {
            identity_id: string;
            identity_display_name: string;
            managed: boolean;
            status: string;
          }[];
        }>('/v1/me/affiliations', { token }).then((r) => r.items),
        api<{ items: MyAttendance[] }>('/v1/me/attendance', { token }).then((r) => r.items),
      ]);
      names = new Map(affiliations.map((a) => [a.identity_id, a.identity_display_name]));
      const minors = new Map(
        affiliations
          .filter((a) => a.managed && a.status === 'approved')
          .map((a) => [a.identity_id, a.identity_display_name]),
      );
      const self = affiliations.some((a) => !a.managed && a.status === 'approved');
      who = [
        ...(self ? [{ value: '', label: t(lang, 'checkin.self') }] : []),
        ...[...minors].map(([value, name]) => ({ value, label: name })),
      ];
      history = mine;
    } catch (e) {
      // An expired session behaves like no session: the form offers to sign in again.
      if (!(e instanceof ApiError && e.status === 401)) throw e;
      signedIn = false;
    }
  }
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <CheckInForm lang={lang} signedIn={signedIn} who={who} />
      {signedIn ? (
        <section aria-label={t(lang, 'checkin.history')}>
          <h2>{t(lang, 'checkin.history')}</h2>
          {history.length === 0 ? <p>{t(lang, 'checkin.historyEmpty')}</p> : null}
          <ul>
            {history.map((a) => (
              <li key={a.attendance_id}>
                {formatDateTime(new Date(a.starts_at), lang)} · {a.session_title} · {a.academy_name}
                {a.managed ? ` · ${names.get(a.identity_id) ?? ''}` : null} ·{' '}
                {label(lang, 'att', a.status)} · {label(lang, 'method', a.method)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
