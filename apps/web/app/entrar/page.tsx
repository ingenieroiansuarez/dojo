import { t } from '@mas/design';
import { login } from '../actions';
import { safeNext } from '../../lib/join-link';
import { requestLocale } from '../../lib/locale';

// Synthetic personas seeded by the API (apps/api/src/demo/demo-data.json). The API validates them.
const PERSONAS = [
  'demo-owner',
  'demo-instructor',
  'demo-other',
  'demo-master',
  'demo-student',
  'demo-student-b',
  'demo-guardian',
  'demo-applicant',
] as const;

type Search = Record<string, string | string[] | undefined>;

export default async function SignIn({ searchParams }: { searchParams: Promise<Search> }) {
  const q = await searchParams;
  const lang = await requestLocale();
  const next = safeNext(Array.isArray(q.next) ? q.next[0] : q.next, '/empezar');
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <h1>{t(lang, 'auth.title')}</h1>
      <p>{t(lang, 'auth.note')}</p>
      {q.error ? <p role="alert">{t(lang, 'error.generic', { reason: 'login' })}</p> : null}
      <form action={login} className="mas-form">
        <input type="hidden" name="next" value={next} />
        <label>
          {t(lang, 'auth.persona')}
          <select name="persona" defaultValue="demo-owner">
            {PERSONAS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">{t(lang, 'auth.submit')}</button>
      </form>
    </main>
  );
}
