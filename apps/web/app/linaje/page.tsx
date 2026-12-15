import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { t, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../lib/api';
import { actionsFor, MAX_SOURCES, type LineagePerson, type MyLineage } from '../../lib/lineage';
import { requestLocale } from '../../lib/locale';
import type { RankScheme } from '../../lib/progress';
import { sessionToken } from '../../lib/session';
import {
  addSource,
  confirmEdge,
  proposeEdge,
  rejectEdge,
  removeSource,
  saveProfile,
  withdrawEdge,
} from './actions';
import { EdgeView } from './edge-view';

export const dynamic = 'force-dynamic';

const k = (key: string) => key as MessageKey;
const ACTIONS = { confirm: confirmEdge, reject: rejectEdge, withdraw: withdrawEdge } as const;

/**
 * E01-02 part 2 (D02-07): the person's own lineage. Opt-in profile, statements waiting for an
 * answer, confirmed ones with their sources, and proposing a new one with someone found by name.
 */
export default async function LineagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/linaje');
  const lang = await requestLocale();
  const q = await searchParams;
  const result = typeof q.r === 'string' ? q.r : null;
  const term = typeof q.q === 'string' ? q.q.trim().slice(0, 60) : '';
  let mine: MyLineage;
  let schemes: RankScheme[];
  let matches: LineagePerson[] | null = null;
  try {
    [mine, schemes] = await Promise.all([
      api<MyLineage>('/v1/me/lineage', { token }),
      api<{ items: RankScheme[] }>('/v1/rank-schemes', { token }).then((r) => r.items),
    ]);
    if (term.length >= 2)
      matches = (
        await api<{ items: LineagePerson[] }>(
          `/v1/lineage/profiles?q=${encodeURIComponent(term)}`,
          { token },
        )
      ).items.filter((p) => p.identity_id !== mine.identity_id);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/linaje');
    if (e instanceof ApiError && e.status === 403) {
      // No martial identity (e.g. a guardian or an owner without one): nothing to publish.
      return (
        <main className="mas-root mas-page" lang={lang}>
          <p role="note">{t(lang, 'app.demoBanner')}</p>
          <h1>{t(lang, 'lin.title')}</h1>
          <p>{t(lang, 'lin.intro')}</p>
          <p role="alert">{t(lang, 'error.generic', { reason: e.title })}</p>
        </main>
      );
    }
    throw e;
  }
  const { profile, edges } = mine;
  const today = new Date().toISOString().slice(0, 10);
  const answer = edges.filter((e) => actionsFor(e).includes('confirm'));
  const live = edges.filter(
    (e) => (e.status === 'pending' || e.status === 'confirmed') && !answer.includes(e),
  );
  const closed = edges.filter((e) => e.status === 'rejected' || e.status === 'withdrawn');
  const belts = schemes
    .filter((s) => s.audience === 'adult')
    .flatMap((s) =>
      s.levels.map((l) => ({
        value: `${s.scheme_code}|${l.level_code}`,
        label: `${t(lang, k(`belt.${l.level_code}`))} (${t(lang, k(`rank.${s.scheme_code}`))})`,
      })),
    );
  const buttons = (e: (typeof edges)[number]) =>
    actionsFor(e).map((a) => (
      <form key={a} action={ACTIONS[a]} className="mas-inline">
        <input type="hidden" name="edge_id" value={e.edge_id} />
        <input type="hidden" name="version" value={e.version} />
        <button type="submit">{t(lang, k(`lin.${a}`))}</button>
      </form>
    ));

  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/empezar">{t(lang, 'prog.home')}</a> ·{' '}
        <a href="/historial-previo">{t(lang, 'prior.title')}</a>
        {profile ? (
          <>
            {' '}
            · <a href={`/linaje/${mine.identity_id}`}>{t(lang, 'lin.explore')}</a>
          </>
        ) : null}
      </p>
      <h1>{t(lang, 'lin.title')}</h1>
      <p>{t(lang, 'lin.intro')}</p>
      <p>{t(lang, 'lin.rules')}</p>
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}

      <form action={saveProfile} className="mas-form">
        <h2>{t(lang, 'lin.profile')}</h2>
        {profile ? null : <p>{t(lang, 'lin.noProfile')}</p>}
        <input type="hidden" name="version" value={profile?.version ?? 0} />
        <label>
          {t(lang, 'lin.name')}
          <input
            name="display_name"
            required
            minLength={2}
            maxLength={120}
            defaultValue={profile?.display_name ?? ''}
          />
        </label>
        <label>
          <input type="checkbox" name="visible" defaultChecked={profile?.visible ?? true} />{' '}
          {t(lang, 'lin.visible')}
        </label>
        {profile ? <p>{t(lang, 'lin.hiddenNote')}</p> : null}
        <button type="submit">{t(lang, profile ? 'lin.save' : 'lin.publish')}</button>
      </form>

      {answer.length > 0 ? (
        <section aria-label={t(lang, 'lin.inbox')}>
          <h2>{t(lang, 'lin.inbox')}</h2>
          <ul>
            {answer.map((e) => (
              <li key={e.edge_id}>
                <EdgeView lang={lang} edge={e} myIdentity={mine.identity_id} />
                {buttons(e)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label={t(lang, 'lin.mine')}>
        <h2>{t(lang, 'lin.mine')}</h2>
        {live.length === 0 ? <p>{t(lang, 'lin.empty')}</p> : null}
        <ul>
          {live.map((e) => (
            <li key={e.edge_id}>
              <EdgeView lang={lang} edge={e} myIdentity={mine.identity_id} remove={removeSource} />
              {e.status === 'pending' ? <p>{t(lang, 'lin.waiting')}</p> : null}
              {buttons(e)}
              {e.sources.length < MAX_SOURCES ? (
                <>
                  <form action={addSource} className="mas-inline">
                    <input type="hidden" name="edge_id" value={e.edge_id} />
                    <input type="hidden" name="source_id" value={randomUUID()} />
                    <input type="hidden" name="kind" value="link" />
                    <label>
                      {t(lang, 'lin.addLink')}{' '}
                      <input
                        type="url"
                        name="url"
                        required
                        maxLength={500}
                        pattern="https://.*"
                        placeholder="https://"
                      />
                    </label>{' '}
                    <label>
                      {t(lang, 'lin.label')} <input name="label" maxLength={120} />
                    </label>{' '}
                    <button type="submit">{t(lang, 'lin.add')}</button>
                  </form>
                  <form action={addSource} className="mas-inline">
                    <input type="hidden" name="edge_id" value={e.edge_id} />
                    <input type="hidden" name="source_id" value={randomUUID()} />
                    <input type="hidden" name="kind" value="citation" />
                    <label>
                      {t(lang, 'lin.addCitation')}{' '}
                      <input name="citation" required minLength={3} maxLength={300} />
                    </label>{' '}
                    <button type="submit">{t(lang, 'lin.add')}</button>
                  </form>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {profile?.visible ? (
        <section aria-label={t(lang, 'lin.propose')}>
          <h2>{t(lang, 'lin.propose')}</h2>
          <form method="get" action="/linaje" className="mas-inline">
            <label>
              {t(lang, 'lin.search')}{' '}
              <input name="q" minLength={2} maxLength={60} defaultValue={term} required />
            </label>{' '}
            <button type="submit">{t(lang, 'lin.searchBtn')}</button>
          </form>
          {matches && matches.length === 0 ? <p>{t(lang, 'lin.noMatches')}</p> : null}
          {matches && matches.length > 0 ? (
            <form action={proposeEdge} className="mas-form">
              <input type="hidden" name="edge_id" value={randomUUID()} />
              <label>
                {t(lang, 'lin.person')}
                <select name="counterpart_identity_id" required>
                  {matches.map((p) => (
                    <option key={p.identity_id} value={p.identity_id}>
                      {p.display_name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t(lang, 'lin.mySide')}
                <select name="my_side" defaultValue="student">
                  <option value="student">{t(lang, 'lin.side.student')}</option>
                  <option value="teacher">{t(lang, 'lin.side.teacher')}</option>
                </select>
              </label>
              <label>
                {t(lang, 'lin.relation')}
                <select name="relation" defaultValue="trained_under">
                  <option value="trained_under">{t(lang, 'lin.relation.trained_under')}</option>
                  <option value="promoted_by">{t(lang, 'lin.relation.promoted_by')}</option>
                </select>
              </label>
              <fieldset>
                <legend>{t(lang, 'lin.relation.trained_under')}</legend>
                <label>
                  {t(lang, 'lin.startedOn')}
                  <input type="date" name="started_on" max={today} min="1900-01-01" />
                </label>
                <label>
                  {t(lang, 'lin.endedOn')}
                  <input type="date" name="ended_on" max={today} min="1900-01-01" />
                </label>
              </fieldset>
              <fieldset>
                <legend>{t(lang, 'lin.relation.promoted_by')}</legend>
                <label>
                  {t(lang, 'lin.rank')}
                  <select name="rank" defaultValue="">
                    <option value="">—</option>
                    {belts.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t(lang, 'lin.promotedOn')}
                  <input type="date" name="promoted_on" max={today} min="1900-01-01" />
                </label>
              </fieldset>
              <button type="submit">{t(lang, 'lin.send')}</button>
            </form>
          ) : null}
        </section>
      ) : null}

      {closed.length > 0 ? (
        <section aria-label={t(lang, 'lin.closed')}>
          <h2>{t(lang, 'lin.closed')}</h2>
          <ul>
            {closed.map((e) => (
              <li key={e.edge_id}>
                <EdgeView lang={lang} edge={e} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
