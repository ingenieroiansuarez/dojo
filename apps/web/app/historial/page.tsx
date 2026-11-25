import { redirect } from 'next/navigation';
import { formatDate, t, type Locale, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../lib/api';
import {
  METRIC_ROWS,
  PERIODS,
  periodOf,
  type HistoryItem,
  type MyMetrics,
} from '../../lib/history';
import { RESULTS } from '../../lib/journal';
import { requestLocale } from '../../lib/locale';
import { rankLabel } from '../../lib/progress';
import { sessionToken } from '../../lib/session';
import { positionCatalog } from '../../lib/techniques';

export const dynamic = 'force-dynamic';
const k = (key: string) => key as MessageKey;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface MyAffiliation {
  identity_id: string;
  identity_display_name: string;
  managed: boolean;
  status: string;
}

const day = (iso: string, lang: Locale) => formatDate(new Date(`${iso}T12:00:00Z`), lang);

function line(lang: Locale, i: HistoryItem): string {
  const parts = [t(lang, k(`hist.kind.${i.kind}`))];
  if (i.kind === 'promotion' && i.rank) parts.push(rankLabel(lang, i.rank));
  if (i.title) parts.push(i.title);
  if (i.modality) parts.push(t(lang, k(`jour.modality.${i.modality}`)));
  if (i.rounds) parts.push(t(lang, 'hist.rounds', { n: i.rounds }));
  if (i.placement) parts.push(t(lang, 'comp.placeLine', { n: i.placement }));
  if (i.provenance)
    parts.push(t(lang, i.provenance === 'validated' ? 'hist.validated' : 'jour.self'));
  if (i.academy_name) parts.push(i.academy_name);
  return parts.join(' · ');
}

/** D03-16 / D01-08: one timeline and Gi/No-Gi metrics of the holder (or a minor they guard). */
export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/historial');
  const lang = await requestLocale();
  const q = await searchParams;
  const days = periodOf(q.days);
  const who = typeof q.identity_id === 'string' && UUID.test(q.identity_id) ? q.identity_id : null;
  let affiliations: MyAffiliation[];
  try {
    affiliations = (await api<{ items: MyAffiliation[] }>('/v1/me/affiliations', { token })).items;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/historial');
    throw e;
  }
  const minors = [
    ...new Map(
      affiliations
        .filter((a) => a.managed && a.status === 'approved')
        .map((a) => [a.identity_id, a.identity_display_name]),
    ),
  ];
  const own = affiliations.some((a) => !a.managed);
  const subject = who ?? (own || minors.length === 0 ? null : minors[0]![0]);
  const query = new URLSearchParams();
  if (subject) query.set('identity_id', subject);
  const mq = new URLSearchParams(query);
  if (days) mq.set('days', String(days));
  let history: HistoryItem[] | null = null;
  let metrics: MyMetrics | null = null;
  try {
    [history, metrics] = await Promise.all([
      api<{ items: HistoryItem[] }>(`/v1/me/history?${query}`, { token }).then((r) => r.items),
      api<MyMetrics>(`/v1/me/metrics?${mq}`, { token }),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/historial');
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
  const positionName = new Map(positionCatalog(lang).map((p) => [p.id, p.name]));
  const href = (over: { identity_id?: string | null; days?: number | null }) => {
    const p = new URLSearchParams();
    const id = over.identity_id === undefined ? subject : over.identity_id;
    const d = over.days === undefined ? days : over.days;
    if (id) p.set('identity_id', id);
    if (d) p.set('days', String(d));
    const s = p.toString();
    return s ? `/historial?${s}` : '/historial';
  };

  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/empezar">{t(lang, 'prog.home')}</a> ·{' '}
        <a href="/progreso">{t(lang, 'prog.mine')}</a> ·{' '}
        <a href="/diario">{t(lang, 'jour.title')}</a>
      </p>
      <h1>{t(lang, 'hist.title')}</h1>
      <p>{t(lang, 'hist.intro')}</p>
      {minors.length > 0 ? (
        <nav aria-label={t(lang, 'prog.for')}>
          {own ? (
            <>
              {subject === null ? (
                <strong>{t(lang, 'prog.me')}</strong>
              ) : (
                <a href={href({ identity_id: null })}>{t(lang, 'prog.me')}</a>
              )}{' '}
              ·{' '}
            </>
          ) : null}
          {minors.map(([id, name], n) => (
            <span key={id}>
              {n > 0 ? ' · ' : null}
              {subject === id ? (
                <strong>{t(lang, 'prog.managed', { name })}</strong>
              ) : (
                <a href={href({ identity_id: id })}>{t(lang, 'prog.managed', { name })}</a>
              )}
            </span>
          ))}
        </nav>
      ) : null}

      {!history || !metrics ? (
        <p>{t(lang, 'hist.none')}</p>
      ) : (
        <>
          <section aria-label={t(lang, 'hist.metrics')}>
            <h2>{t(lang, 'hist.metrics')}</h2>
            <nav aria-label={t(lang, 'hist.period')}>
              {[...PERIODS, null].map((d, n) => (
                <span key={d ?? 'all'}>
                  {n > 0 ? ' · ' : null}
                  {d === days ? (
                    <strong>{d ? t(lang, 'hist.days', { n: d }) : t(lang, 'hist.allTime')}</strong>
                  ) : (
                    <a href={href({ days: d })}>
                      {d ? t(lang, 'hist.days', { n: d }) : t(lang, 'hist.allTime')}
                    </a>
                  )}
                </span>
              ))}
            </nav>
            <table className="mas-table">
              <thead>
                <tr>
                  <th scope="col">{t(lang, 'jour.modality')}</th>
                  {metrics.modalities.map((m) => (
                    <th key={m.modality} scope="col">
                      {t(lang, k(`jour.modality.${m.modality}`))}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {METRIC_ROWS.map((row) => (
                  <tr key={row}>
                    <th scope="row">{t(lang, k(`hist.metric.${row}`))}</th>
                    {metrics!.modalities.map((m) => (
                      <td key={m.modality}>{m[row]}</td>
                    ))}
                  </tr>
                ))}
                {[...RESULTS, 'none' as const].map((r) => (
                  <tr key={r}>
                    <th scope="row">{t(lang, k(`jour.result.${r}`))}</th>
                    {metrics!.modalities.map((m) => (
                      <td key={m.modality}>{m.results[r]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p>{t(lang, 'hist.metricsNote')}</p>
            <h3>{t(lang, 'hist.positions')}</h3>
            {metrics.positions.length === 0 ? <p>{t(lang, 'hist.noPositions')}</p> : null}
            <ol>
              {metrics.positions.map((p) => (
                <li key={p.position}>
                  {positionName.get(p.position) ?? p.position} ·{' '}
                  {t(lang, 'hist.rounds', { n: p.rounds })}
                </li>
              ))}
            </ol>
          </section>

          <section aria-label={t(lang, 'hist.timeline')}>
            <h2>{t(lang, 'hist.timeline')}</h2>
            {history.length === 0 ? <p>{t(lang, 'hist.empty')}</p> : null}
            <ul>
              {history.map((i) => (
                <li key={`${i.kind}-${i.ref_id}`}>
                  <strong>{day(i.on, lang)}</strong> · {line(lang, i)}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
