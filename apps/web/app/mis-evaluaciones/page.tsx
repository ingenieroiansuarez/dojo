import { redirect } from 'next/navigation';
import { formatDateTime, t, type Locale } from '@mas/design';
import { evStatus, Outcome, ScoreInputs, ScoreList } from '../../components/evaluation-parts';
import { api, ApiError } from '../../lib/api';
import type { Evaluation, Rubric, RubricDetail } from '../../lib/evaluations';
import { UUID } from '../../lib/form';
import { requestLocale } from '../../lib/locale';
import { sessionToken } from '../../lib/session';
import { selfAssess, shareSelfAssessment } from './actions';

export const dynamic = 'force-dynamic';

interface Who {
  value: string;
  label: string;
}

function Item({ lang, e, who }: { lang: Locale; e: Evaluation; who: string | null }) {
  const self = e.kind === 'self';
  return (
    <li>
      <strong>{e.rubric_title}</strong> · {e.academy_name} · {evStatus(lang, e.status)}
      {who ? ` · ${who}` : null} · {formatDateTime(new Date(e.created_at), lang)}
      {self ? ` · ${t(lang, e.shared_with_academy ? 'mine.shared' : 'mine.private')}` : null}
      <ScoreList lang={lang} e={e} />
      {e.comment ? <p>{e.comment}</p> : null}
      {e.evidence ? <p>{e.evidence}</p> : null}
      {self ? (
        <form action={shareSelfAssessment} className="mas-inline">
          <input type="hidden" name="evaluation_id" value={e.evaluation_id} />
          <input type="hidden" name="shared" value={String(!e.shared_with_academy)} />
          <button type="submit">
            {t(lang, e.shared_with_academy ? 'mine.unshare' : 'mine.share')}
          </button>
        </form>
      ) : null}
    </li>
  );
}

/** The student's (or guardian's) view: approved official evaluations and self-assessments. */
export default async function MyEvaluations({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/mis-evaluaciones');
  const lang = await requestLocale();
  const q = await searchParams;
  const rubricParam = typeof q.rubric === 'string' && UUID.test(q.rubric) ? q.rubric : null;
  const whoParam = typeof q.who === 'string' ? q.who : '';
  let items: Evaluation[];
  let rubrics: Rubric[];
  let who: Who[];
  let names: Map<string, string>;
  let chosen: RubricDetail | null = null;
  try {
    const [affiliations, mine, available] = await Promise.all([
      api<{
        items: {
          identity_id: string;
          identity_display_name: string;
          managed: boolean;
          status: string;
        }[];
      }>('/v1/me/affiliations', { token }).then((r) => r.items),
      api<{ items: Evaluation[] }>('/v1/me/evaluations', { token }).then((r) => r.items),
      api<{ items: Rubric[] }>('/v1/me/rubrics', { token }).then((r) =>
        r.items.filter((x) => x.status === 'published'),
      ),
    ]);
    items = mine;
    rubrics = available;
    const approved = affiliations.filter((a) => a.status === 'approved');
    const minors = new Map(
      approved.filter((a) => a.managed).map((a) => [a.identity_id, a.identity_display_name]),
    );
    names = new Map(
      affiliations.filter((a) => a.managed).map((a) => [a.identity_id, a.identity_display_name]),
    );
    who = [
      ...(approved.some((a) => !a.managed) ? [{ value: '', label: t(lang, 'checkin.self') }] : []),
      ...[...minors].map(([value, label]) => ({ value, label })),
    ];
    if (rubricParam && rubrics.some((r) => r.rubric_id === rubricParam))
      chosen = await api<RubricDetail>(`/v1/me/rubrics/${rubricParam}`, { token });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/mis-evaluaciones');
    throw e;
  }
  const whoChosen = who.find((w) => w.value === whoParam) ?? who[0];
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/asistencia">{t(lang, 'start.attendance')}</a>
      </p>
      <h1>{t(lang, 'mine.title')}</h1>
      <Outcome lang={lang} result={typeof q.r === 'string' ? q.r : null} />
      {items.length === 0 ? <p>{t(lang, 'mine.none')}</p> : null}
      <ul>
        {items.map((e) => (
          <Item key={e.evaluation_id} lang={lang} e={e} who={names.get(e.identity_id) ?? null} />
        ))}
      </ul>

      {who.length > 0 ? (
        <section aria-label={t(lang, 'mine.selfTitle')}>
          <h2>{t(lang, 'mine.selfTitle')}</h2>
          <p>{t(lang, 'mine.selfHelp')}</p>
          {rubrics.length === 0 ? <p>{t(lang, 'mine.noRubrics')}</p> : null}
          {chosen && whoChosen ? (
            <form action={selfAssess} className="mas-form">
              <input type="hidden" name="rubric_id" value={chosen.rubric_id} />
              <input type="hidden" name="identity_id" value={whoChosen.value} />
              <p>
                {t(lang, 'mine.selfFor')} {whoChosen.label} · {chosen.title}
              </p>
              <ScoreInputs lang={lang} criteria={chosen.criteria} scaleMax={chosen.scale_max} />
              <label>
                {t(lang, 'ev.comment')}
                <textarea name="comment" maxLength={2000} rows={3} />
              </label>
              <label className="mas-check">
                <input type="checkbox" name="shared_with_academy" /> {t(lang, 'mine.share')}
              </label>
              <button type="submit">{t(lang, 'mine.selfSubmit')}</button>
            </form>
          ) : rubrics.length > 0 ? (
            <form method="get" className="mas-form">
              {who.length > 1 ? (
                <label>
                  {t(lang, 'mine.selfFor')}
                  <select name="who" defaultValue={whoChosen?.value}>
                    {who.map((w) => (
                      <option key={w.value} value={w.value}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label>
                {t(lang, 'ev.rubric')}
                <select name="rubric" required>
                  {rubrics.map((r) => (
                    <option key={r.rubric_id} value={r.rubric_id}>
                      {r.title} · {r.academy_name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit">{t(lang, 'ev.choose')}</button>
            </form>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}
