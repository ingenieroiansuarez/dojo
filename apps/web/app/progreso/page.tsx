import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { formatDate, t, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../lib/api';
import { requestLocale } from '../../lib/locale';
import { rankLabel, type MyProgress } from '../../lib/progress';
import { sessionToken } from '../../lib/session';
import { closePersonalGoal, createPersonalGoal } from './actions';

export const dynamic = 'force-dynamic';
const k = (key: string) => key as MessageKey;

interface MyAffiliation {
  affiliation_id: string;
  identity_id: string;
  identity_display_name: string;
  managed: boolean;
  status: string;
}

/** D01-06 / D03-08: the student's (or guardian's) own view of rank, graduations and goals. */
export default async function MyProgressPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/progreso');
  const lang = await requestLocale();
  const q = await searchParams;
  const result = typeof q.r === 'string' ? q.r : null;
  let p: MyProgress;
  let affiliations: MyAffiliation[];
  try {
    [p, affiliations] = await Promise.all([
      api<MyProgress>('/v1/me/progress', { token }),
      api<{ items: MyAffiliation[] }>('/v1/me/affiliations', { token }).then((r) =>
        r.items.filter((a) => a.status === 'approved'),
      ),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/progreso');
    throw e;
  }
  const minors = [
    ...new Map(
      affiliations.filter((a) => a.managed).map((a) => [a.identity_id, a.identity_display_name]),
    ),
  ];
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/empezar">{t(lang, 'prog.home')}</a>
      </p>
      <h1>{t(lang, 'prog.mine')}</h1>
      <p>{t(lang, 'prog.mineIntro')}</p>
      <p>
        <a href="/mis-evaluaciones">{t(lang, 'start.myEvaluations')}</a> ·{' '}
        <a href="/diario">{t(lang, 'jour.title')}</a> ·{' '}
        <a href="/historial">{t(lang, 'hist.title')}</a>
      </p>
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}

      <section aria-label={t(lang, 'prog.rank')}>
        <h2>{t(lang, 'prog.rank')}</h2>
        {p.ranks.length === 0 ? <p>{t(lang, 'prog.noRank')}</p> : null}
        <ul>
          {p.ranks.map((r) => (
            <li key={`${r.identity_id}-${r.scheme_code}`}>
              {r.managed ? `${t(lang, 'prog.managed', { name: r.display_name })}: ` : null}
              {rankLabel(lang, r)}
              {r.since
                ? ` · ${t(lang, 'prog.since', { date: formatDate(new Date(r.since), lang) })}`
                : null}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={t(lang, 'prog.promotions')}>
        <h2>{t(lang, 'prog.promotions')}</h2>
        {p.promotions.length === 0 ? <p>{t(lang, 'prog.noPromotions')}</p> : null}
        <ul>
          {p.promotions.map((x) => (
            <li key={x.promotion_id}>
              {x.display_name} · {rankLabel(lang, x)} · {x.academy_name}
              {x.decided_at ? ` · ${formatDate(new Date(x.decided_at), lang)}` : null}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={t(lang, 'prog.goals')}>
        <h2>{t(lang, 'prog.goals')}</h2>
        {p.goals.length === 0 ? <p>{t(lang, 'prog.noGoals')}</p> : null}
        <ul>
          {p.goals.map((g) => (
            <li key={g.goal_id}>
              {g.title} · {t(lang, k(`prog.goalStatus.${g.status}`))}
              {g.target_date
                ? ` · ${t(lang, 'prog.goalTarget.line', { date: g.target_date })}`
                : null}
              {g.status === 'open' && g.source === 'personal'
                ? (['achieved', 'dropped'] as const).map((s) => (
                    <form key={s} action={closePersonalGoal} style={{ display: 'inline' }}>
                      <input type="hidden" name="goal_id" value={g.goal_id} />
                      <input type="hidden" name="version" value={g.version} />
                      <input type="hidden" name="status" value={s} />{' '}
                      <button type="submit">
                        {t(lang, s === 'achieved' ? 'prog.goalAchieved' : 'prog.goalDrop')}
                      </button>
                    </form>
                  ))
                : null}
            </li>
          ))}
        </ul>
        <form action={createPersonalGoal} className="mas-form">
          <h3>{t(lang, 'prog.personalGoal')}</h3>
          <p>{t(lang, 'prog.personalNote')}</p>
          <input type="hidden" name="goal_id" value={randomUUID()} />
          {minors.length > 0 ? (
            <label>
              {t(lang, 'prog.for')}
              <select name="identity_id" defaultValue="">
                <option value="">{t(lang, 'prog.me')}</option>
                {minors.map(([id, name]) => (
                  <option key={id} value={id}>
                    {t(lang, 'prog.managed', { name })}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label>
            {t(lang, 'prog.goalTitle')}
            <input name="title" required maxLength={120} />
          </label>
          <label>
            {t(lang, 'prog.goalTarget')}
            <input type="date" name="target_date" />
          </label>
          <button type="submit">{t(lang, 'prog.goalAdd')}</button>
        </form>
      </section>
    </main>
  );
}
