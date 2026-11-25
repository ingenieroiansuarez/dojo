import { redirect } from 'next/navigation';
import { t } from '@mas/design';
import { api, ApiError } from '../../../lib/api';
import { requestLocale } from '../../../lib/locale';
import { TEACHING } from '../../../lib/progress';
import { sessionToken } from '../../../lib/session';

export const dynamic = 'force-dynamic';

interface Student {
  affiliation_id: string;
  display_name: string;
  status: string;
  is_minor: boolean;
}

/** E02-02: roster of the tenants where the account teaches, each student linking to progress. */
export default async function Students() {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/alumnos');
  const lang = await requestLocale();
  let tenants: { id: string; name: string; students: Student[] }[];
  try {
    const contexts = (
      await api<{ items: { tenant_id: string; tenant_name: string; roles: string[] }[] }>(
        '/v1/me/contexts',
        { token },
      )
    ).items.filter((c) => c.roles.some((r) => TEACHING.includes(r)));
    tenants = await Promise.all(
      contexts.map(async (c) => ({
        id: c.tenant_id,
        name: c.tenant_name,
        students: (
          await api<{ items: Student[] }>('/v1/students', { token, tenantId: c.tenant_id })
        ).items.filter((s) => s.status === 'approved'),
      })),
    );
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/alumnos');
    throw e;
  }
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/evaluaciones">{t(lang, 'start.evaluations')}</a> ·{' '}
        <a href="/academia/graduaciones">{t(lang, 'prog.pending')}</a> ·{' '}
        <a href="/academia/clases">{t(lang, 'classes.title')}</a>
      </p>
      <h1>{t(lang, 'prog.students')}</h1>
      <p>{t(lang, 'prog.studentsIntro')}</p>
      {tenants.length === 0 ? <p>{t(lang, 'invite.noStaff')}</p> : null}
      {tenants.map((x) => (
        <section key={x.id} aria-label={x.name}>
          <h2>{x.name}</h2>
          {x.students.length === 0 ? <p>{t(lang, 'prog.noStudents')}</p> : null}
          <ul>
            {x.students.map((s) => (
              <li key={s.affiliation_id}>
                <a href={`/academia/alumnos/${s.affiliation_id}?t=${x.id}`}>{s.display_name}</a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
