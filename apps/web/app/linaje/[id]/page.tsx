import { notFound, redirect } from 'next/navigation';
import { t } from '@mas/design';
import { api, ApiError } from '../../../lib/api';
import { UUID } from '../../../lib/form';
import { lineageLevels, type LineageGraph, type LineageLevel } from '../../../lib/lineage';
import { requestLocale } from '../../../lib/locale';
import { sessionToken } from '../../../lib/session';
import { EdgeView, PersonLink } from '../edge-view';

export const dynamic = 'force-dynamic';

/**
 * Explore the confirmed lineage around one visible profile (D02-07): teachers up to four levels,
 * students down to two. Unconfirmed statements never show here.
 */
export default async function LineageGraphPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const token = await sessionToken();
  if (!token) redirect(`/entrar?next=/linaje/${id}`);
  const lang = await requestLocale();
  let graph: LineageGraph | null = null;
  try {
    graph = await api<LineageGraph>(`/v1/lineage/${id}?up=4&down=2`, { token });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect(`/entrar?next=/linaje/${id}`);
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
  const header = (
    <>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/linaje">{t(lang, 'lin.back')}</a>
      </p>
    </>
  );
  if (!graph)
    return (
      <main className="mas-root mas-page" lang={lang}>
        {header}
        <h1>{t(lang, 'lin.title')}</h1>
        <p role="alert">{t(lang, 'lin.notFound')}</p>
      </main>
    );
  const { up, down } = lineageLevels(graph.root.identity_id, graph.edges);
  const levels = (list: LineageLevel[]) =>
    list.map((level) => (
      <li key={level.depth}>
        <h3>{t(lang, 'lin.level', { n: level.depth })}</h3>
        <ul>
          {level.people.map(({ person, edges }) => (
            <li key={person.identity_id}>
              <PersonLink lang={lang} person={person} />
              <ul>
                {edges.map((e) => (
                  <li key={e.edge_id}>
                    <EdgeView lang={lang} edge={e} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </li>
    ));

  return (
    <main className="mas-root mas-page" lang={lang}>
      {header}
      <h1>
        {t(lang, 'lin.title')}: {graph.root.display_name ?? t(lang, 'lin.hidden')}
      </h1>
      <p>{t(lang, 'lin.rules')}</p>
      <section aria-label={t(lang, 'lin.teachers')}>
        <h2>{t(lang, 'lin.teachers')}</h2>
        {up.length === 0 ? <p>{t(lang, 'lin.noneUp')}</p> : <ol>{levels(up)}</ol>}
      </section>
      <section aria-label={t(lang, 'lin.students')}>
        <h2>{t(lang, 'lin.students')}</h2>
        {down.length === 0 ? <p>{t(lang, 'lin.noneDown')}</p> : <ol>{levels(down)}</ol>}
      </section>
    </main>
  );
}
