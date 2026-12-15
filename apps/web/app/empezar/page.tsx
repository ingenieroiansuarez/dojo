import { redirect } from 'next/navigation';
import { t, type Locale, type MessageKey } from '@mas/design';
import { logout, saveDiscipline } from '../actions';
import { api, ApiError } from '../../lib/api';
import { requestLocale } from '../../lib/locale';
import { nextSteps, type Affiliation, type Context, type Step } from '../../lib/onboarding';
import { sessionToken } from '../../lib/session';
import { GuardianClaim } from './guardian-claim';

export const dynamic = 'force-dynamic';

const EXPERIENCE = ['none', 'lt_1y', 'y1_3', 'y3_5', 'gt_5y'] as const;

interface Profile {
  identity_id: string;
  identity_display_name: string;
  managed: boolean;
  disciplines: { discipline_code: string; experience: string }[];
}

const label = (lang: Locale, prefix: string, code: string) =>
  t(lang, `${prefix}.${code}` as MessageKey);

function StepView({ lang, step }: { lang: Locale; step: Step }) {
  switch (step.kind) {
    case 'invite':
      return (
        <p>
          {t(lang, 'start.invite', { tenants: step.tenants.join(', ') })}{' '}
          <a href="/academia/invitaciones">{t(lang, 'start.inviteCta')}</a> ·{' '}
          <a href="/academia/clases">{t(lang, 'start.classes')}</a> ·{' '}
          <a href="/academia/curriculos">{t(lang, 'start.curricula')}</a> ·{' '}
          <a href="/academia/rubricas">{t(lang, 'start.rubrics')}</a> ·{' '}
          <a href="/academia/evaluaciones">{t(lang, 'start.evaluations')}</a> ·{' '}
          <a href="/academia/alumnos">{t(lang, 'prog.students')}</a>
        </p>
      );
    case 'join':
      return <p>{t(lang, 'start.join')}</p>;
    case 'pending':
      return <p>{t(lang, 'start.pending', { academies: step.academies.join(', ') })}</p>;
    case 'member':
      return (
        <p>
          {t(lang, 'start.member', { academies: step.academies.join(', ') })}{' '}
          {step.primary ? t(lang, 'start.primary', { academy: step.primary }) : null}{' '}
          <a href="/asistencia">{t(lang, 'start.attendance')}</a> ·{' '}
          <a href="/mis-evaluaciones">{t(lang, 'start.myEvaluations')}</a> ·{' '}
          <a href="/progreso">{t(lang, 'prog.mine')}</a> ·{' '}
          <a href="/diario">{t(lang, 'jour.title')}</a> ·{' '}
          <a href="/historial">{t(lang, 'hist.title')}</a> ·{' '}
          <a href="/historial-previo">{t(lang, 'prior.title')}</a> ·{' '}
          <a href="/linaje">{t(lang, 'lin.title')}</a> ·{' '}
          <a href="/credenciales">{t(lang, 'cred.title')}</a>
        </p>
      );
    case 'guardian':
      return (
        <p>
          {t(lang, 'start.guardian', { minors: step.minors.join(', ') })}{' '}
          <a href="/acudiente">{t(lang, 'guard.panel')}</a> ·{' '}
          <a href="/asistencia">{t(lang, 'start.attendance')}</a> ·{' '}
          <a href="/mis-evaluaciones">{t(lang, 'start.myEvaluations')}</a> ·{' '}
          <a href="/progreso">{t(lang, 'prog.mine')}</a> ·{' '}
          <a href="/diario">{t(lang, 'jour.title')}</a> ·{' '}
          <a href="/historial">{t(lang, 'hist.title')}</a> ·{' '}
          <a href="/historial-previo">{t(lang, 'prior.title')}</a> ·{' '}
          <a href="/credenciales">{t(lang, 'cred.title')}</a>
        </p>
      );
    case 'claim':
      return <GuardianClaim lang={lang} />;
  }
}

export default async function Start({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/empezar');
  const lang = await requestLocale();
  const q = await searchParams;
  let contexts: Context[], affiliations: Affiliation[], profiles: Profile[], catalog: string[];
  try {
    [contexts, affiliations, profiles, catalog] = await Promise.all([
      api<{ items: Context[] }>('/v1/me/contexts', { token }).then((r) => r.items),
      api<{ items: Affiliation[] }>('/v1/me/affiliations', { token }).then((r) => r.items),
      api<{ items: Profile[] }>('/v1/me/disciplines', { token }).then((r) => r.items),
      api<{ items: { code: string }[] }>('/v1/disciplines', { token }).then((r) =>
        r.items.map((d) => d.code),
      ),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/empezar');
    throw e;
  }
  const steps = nextSteps(contexts, affiliations);

  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <h1>{t(lang, 'start.title')}</h1>
      {steps.map((s) => (
        <StepView key={s.kind} lang={lang} step={s} />
      ))}

      <h2>{t(lang, 'profile.title')}</h2>
      <p>{t(lang, 'profile.note')}</p>
      {q.error ? <p role="alert">{t(lang, 'error.generic', { reason: 'profile' })}</p> : null}
      {profiles.length === 0 ? <p>{t(lang, 'profile.noIdentity')}</p> : null}
      {profiles.map((p) => (
        <section
          key={p.identity_id}
          aria-label={t(lang, 'profile.for', { name: p.identity_display_name })}
        >
          {p.managed ? <h3>{t(lang, 'profile.for', { name: p.identity_display_name })}</h3> : null}
          {p.disciplines.length === 0 ? <p>{t(lang, 'profile.empty')}</p> : null}
          <ul>
            {p.disciplines.map((d) => (
              <li key={d.discipline_code}>
                <form action={saveDiscipline} className="mas-inline">
                  <input type="hidden" name="identity_id" value={p.identity_id} />
                  <input type="hidden" name="discipline" value={d.discipline_code} />
                  {label(lang, 'discipline', d.discipline_code)}: {label(lang, 'exp', d.experience)}{' '}
                  <button type="submit" name="intent" value="remove">
                    {t(lang, 'profile.remove')}
                  </button>
                </form>
              </li>
            ))}
          </ul>
          <form action={saveDiscipline} className="mas-form">
            <input type="hidden" name="identity_id" value={p.identity_id} />
            <label>
              {t(lang, 'profile.discipline')}
              <select name="discipline" defaultValue={catalog[0]}>
                {catalog.map((c) => (
                  <option key={c} value={c}>
                    {label(lang, 'discipline', c)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t(lang, 'profile.experience')}
              <select name="experience" defaultValue={p.disciplines[0]?.experience ?? 'none'}>
                {EXPERIENCE.map((x) => (
                  <option key={x} value={x}>
                    {label(lang, 'exp', x)}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit">{t(lang, 'profile.save')}</button>
          </form>
        </section>
      ))}

      <form action={logout}>
        <button type="submit">{t(lang, 'auth.logout')}</button>
      </form>
    </main>
  );
}
