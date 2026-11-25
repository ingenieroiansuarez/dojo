import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { formatDate, t, type Locale, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../lib/api';
import {
  MAX_MEDIA,
  MEDIA_ACCEPT,
  MODALITIES,
  RESULTS,
  ROUND_ROWS,
  type JournalEntry,
} from '../../lib/journal';
import { requestLocale } from '../../lib/locale';
import { sessionToken } from '../../lib/session';
import { positionCatalog, techniqueTitles } from '../../lib/techniques';
import {
  addMedia,
  createEntry,
  deleteEntry,
  removeMedia,
  shareEntry,
  unshareEntry,
} from './actions';
import { CompetitionView } from './competition';
import { MediaList } from './media';

export const dynamic = 'force-dynamic';
const k = (key: string) => key as MessageKey;

interface MyAffiliation {
  affiliation_id: string;
  identity_id: string;
  identity_display_name: string;
  academy_name: string;
  managed: boolean;
  status: string;
}

const day = (iso: string, lang: Locale) => formatDate(new Date(`${iso}T12:00:00Z`), lang);

/** D03-05 / D03-06 / D03-07 / D03-16: private diary and sparring log, shared per academy. */
export default async function JournalPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/diario');
  const lang = await requestLocale();
  const q = await searchParams;
  const result = typeof q.r === 'string' ? q.r : null;
  let entries: JournalEntry[];
  let affiliations: MyAffiliation[];
  try {
    [entries, affiliations] = await Promise.all([
      api<{ items: JournalEntry[] }>('/v1/me/journal', { token }).then((r) => r.items),
      api<{ items: MyAffiliation[] }>('/v1/me/affiliations', { token }).then((r) =>
        r.items.filter((a) => a.status === 'approved'),
      ),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/diario');
    throw e;
  }
  const positions = positionCatalog(lang);
  const positionName = new Map(positions.map((p) => [p.id, p.name]));
  const minors = [
    ...new Map(
      affiliations.filter((a) => a.managed).map((a) => [a.identity_id, a.identity_display_name]),
    ),
  ];
  const names = new Map(affiliations.map((a) => [a.identity_id, a.identity_display_name]));
  const today = new Date().toISOString().slice(0, 10);
  const forWhom =
    minors.length > 0 ? (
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
    ) : null;
  const common = (
    <>
      {forWhom}
      <label>
        {t(lang, 'jour.date')}
        <input type="date" name="occurred_on" required defaultValue={today} max={today} />
      </label>
      <label>
        {t(lang, 'jour.modality')}
        <select name="modality" defaultValue="gi">
          {MODALITIES.map((m) => (
            <option key={m} value={m}>
              {t(lang, k(`jour.modality.${m}`))}
            </option>
          ))}
        </select>
      </label>
    </>
  );

  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/empezar">{t(lang, 'prog.home')}</a> ·{' '}
        <a href="/progreso">{t(lang, 'prog.mine')}</a> ·{' '}
        <a href="/historial">{t(lang, 'hist.title')}</a>
      </p>
      <h1>{t(lang, 'jour.title')}</h1>
      <p>{t(lang, 'jour.intro')}</p>
      <p>{t(lang, 'jour.mediaNote')}</p>
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}

      <section aria-label={t(lang, 'jour.entries')}>
        <h2>{t(lang, 'jour.entries')}</h2>
        {entries.length === 0 ? <p>{t(lang, 'jour.empty')}</p> : null}
        <ul>
          {entries.map((e) => {
            const mine = affiliations.filter((a) => a.identity_id === e.identity_id);
            const sharedIds = new Set(e.shares.map((s) => s.affiliation_id));
            return (
              <li key={e.entry_id}>
                <p>
                  <strong>{t(lang, k(`jour.kind.${e.kind}`))}</strong> · {day(e.occurred_on, lang)}{' '}
                  · {t(lang, k(`jour.modality.${e.modality}`))}
                  {names.get(e.identity_id) && minors.some(([id]) => id === e.identity_id)
                    ? ` · ${t(lang, 'prog.managed', { name: names.get(e.identity_id)! })}`
                    : null}{' '}
                  ·{' '}
                  {e.provenance === 'validated'
                    ? t(lang, 'jour.validated', { academies: e.validated_by.join(', ') })
                    : t(lang, 'jour.self')}
                </p>
                {e.competition ? <CompetitionView lang={lang} result={e.competition} /> : null}
                {e.title ? <p>{e.title}</p> : null}
                {e.notes ? <p>{e.notes}</p> : null}
                {e.tags.length > 0 ? <p>#{e.tags.join(' #')}</p> : null}
                {e.technique_refs.length > 0 ? (
                  <p>{techniqueTitles(lang, e.technique_refs).join(', ')}</p>
                ) : null}
                {e.rounds.length > 0 ? (
                  <ol>
                    {e.rounds.map((r) => (
                      <li key={r.round_no}>
                        {t(lang, 'jour.roundLine', { minutes: r.minutes })}
                        {r.partner_label ? ` · ${r.partner_label}` : null}
                        {r.result ? ` · ${t(lang, k(`jour.result.${r.result}`))}` : null}
                        {r.positions.length > 0
                          ? ` · ${r.positions.map((p) => positionName.get(p) ?? p).join(', ')}`
                          : null}
                      </li>
                    ))}
                  </ol>
                ) : null}
                <MediaList lang={lang} media={e.media} remove={removeMedia} />
                {e.media.length < MAX_MEDIA ? (
                  <form action={addMedia} className="mas-inline">
                    <input type="hidden" name="entry_id" value={e.entry_id} />
                    <input type="hidden" name="media_id" value={randomUUID()} />
                    <label>
                      {t(lang, 'jour.mediaAdd')}{' '}
                      <input type="file" name="file" accept={MEDIA_ACCEPT} required />
                    </label>
                    <button type="submit">{t(lang, 'jour.mediaUpload')}</button>
                  </form>
                ) : null}
                <p>
                  {e.shares.length === 0
                    ? t(lang, 'jour.private')
                    : t(lang, 'jour.sharedWith', {
                        academies: e.shares.map((s) => s.academy_name).join(', '),
                      })}
                </p>
                {mine.map((a) =>
                  sharedIds.has(a.affiliation_id) ? (
                    <form
                      key={a.affiliation_id}
                      action={unshareEntry}
                      style={{ display: 'inline' }}
                    >
                      <input type="hidden" name="entry_id" value={e.entry_id} />
                      <input type="hidden" name="affiliation_id" value={a.affiliation_id} />
                      <button type="submit">
                        {t(lang, 'jour.unshare', { academy: a.academy_name })}
                      </button>{' '}
                    </form>
                  ) : (
                    <form key={a.affiliation_id} action={shareEntry} style={{ display: 'inline' }}>
                      <input type="hidden" name="entry_id" value={e.entry_id} />
                      <input type="hidden" name="affiliation_id" value={a.affiliation_id} />
                      <button type="submit">
                        {t(lang, 'jour.share', { academy: a.academy_name })}
                      </button>{' '}
                    </form>
                  ),
                )}
                <form action={deleteEntry} style={{ display: 'inline' }}>
                  <input type="hidden" name="entry_id" value={e.entry_id} />
                  <button type="submit">{t(lang, 'jour.delete')}</button>
                </form>
              </li>
            );
          })}
        </ul>
      </section>

      <form action={createEntry} className="mas-form">
        <h2>{t(lang, 'jour.newDiary')}</h2>
        <input type="hidden" name="entry_id" value={randomUUID()} />
        <input type="hidden" name="kind" value="diary" />
        {common}
        <label>
          {t(lang, 'jour.entryTitle')}
          <input name="title" maxLength={120} />
        </label>
        <label>
          {t(lang, 'jour.notes')}
          <textarea name="notes" maxLength={4000} rows={4} />
        </label>
        <label>
          {t(lang, 'jour.tags')}
          <input name="tags" maxLength={320} placeholder={t(lang, 'jour.tagsHint')} />
        </label>
        <button type="submit">{t(lang, 'jour.save')}</button>
      </form>

      <form action={createEntry} className="mas-form">
        <h2>{t(lang, 'jour.newSparring')}</h2>
        <p>{t(lang, 'jour.sparringNote')}</p>
        <input type="hidden" name="entry_id" value={randomUUID()} />
        <input type="hidden" name="kind" value="sparring" />
        {common}
        {Array.from({ length: ROUND_ROWS }, (_, i) => i + 1).map((i) => (
          <fieldset key={i}>
            <legend>{t(lang, 'jour.round', { n: i })}</legend>
            <label>
              {t(lang, 'jour.minutes')}
              <input
                type="number"
                name={`minutes_${i}`}
                min={1}
                max={30}
                required={i === 1}
                defaultValue={i === 1 ? 5 : undefined}
              />
            </label>
            <label>
              {t(lang, 'jour.partner')}
              <input name={`partner_${i}`} maxLength={60} />
            </label>
            <label>
              {t(lang, 'jour.result')}
              <select name={`result_${i}`} defaultValue="">
                <option value="">{t(lang, 'jour.result.none')}</option>
                {RESULTS.map((r) => (
                  <option key={r} value={r}>
                    {t(lang, k(`jour.result.${r}`))}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t(lang, 'jour.positions')}
              <select name={`positions_${i}`} multiple size={4}>
                {positions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
        ))}
        <label>
          {t(lang, 'jour.notes')}
          <textarea name="notes" maxLength={4000} rows={3} />
        </label>
        <label>
          {t(lang, 'jour.tags')}
          <input name="tags" maxLength={320} placeholder={t(lang, 'jour.tagsHint')} />
        </label>
        <button type="submit">{t(lang, 'jour.save')}</button>
      </form>

      <form action={createEntry} className="mas-form">
        <h2>{t(lang, 'comp.new')}</h2>
        <p>{t(lang, 'comp.note')}</p>
        <input type="hidden" name="entry_id" value={randomUUID()} />
        <input type="hidden" name="kind" value="competition" />
        {common}
        <label>
          {t(lang, 'comp.event')}
          <input name="event_name" required maxLength={120} />
        </label>
        <label>
          {t(lang, 'comp.organizer')}
          <input name="organizer" maxLength={120} />
        </label>
        <label>
          {t(lang, 'comp.division')}
          <input name="division" maxLength={120} placeholder={t(lang, 'comp.divisionHint')} />
        </label>
        <label>
          {t(lang, 'comp.placement')}
          <input type="number" name="placement" min={1} max={999} />
        </label>
        <label>
          {t(lang, 'comp.won')}
          <input type="number" name="matches_won" min={0} max={30} defaultValue={0} />
        </label>
        <label>
          {t(lang, 'comp.lost')}
          <input type="number" name="matches_lost" min={0} max={30} defaultValue={0} />
        </label>
        <label>
          {t(lang, 'comp.evidence')}
          <input
            type="url"
            name="evidence_url"
            maxLength={500}
            pattern="https://.*"
            placeholder="https://"
          />
        </label>
        <label>
          {t(lang, 'jour.notes')}
          <textarea name="notes" maxLength={4000} rows={3} />
        </label>
        <button type="submit">{t(lang, 'jour.save')}</button>
      </form>
    </main>
  );
}
