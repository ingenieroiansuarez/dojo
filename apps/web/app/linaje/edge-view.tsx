import { formatDate, t, type Locale, type MessageKey } from '@mas/design';
import { safeEvidenceUrl } from '../../lib/journal';
import type { LineageEdge, LineagePerson } from '../../lib/lineage';

const k = (key: string) => key as MessageKey;
const day = (iso: string, lang: Locale) => formatDate(new Date(`${iso}T12:00:00Z`), lang);

/** A person's name, linked to their lineage; a hidden profile shows as such. */
export function PersonLink({ lang, person }: { lang: Locale; person: LineagePerson }) {
  return person.display_name ? (
    <a href={`/linaje/${person.identity_id}`}>{person.display_name}</a>
  ) : (
    <em>{t(lang, 'lin.hidden')}</em>
  );
}

/**
 * One lineage statement: who taught whom, how, how far it is backed and its sources. `myIdentity`
 * marks the sources the viewer added; `remove` adds a remove button to those.
 */
export function EdgeView({
  lang,
  edge: e,
  myIdentity,
  remove,
}: {
  lang: Locale;
  edge: LineageEdge;
  myIdentity?: string;
  remove?: (form: FormData) => Promise<void>;
}) {
  const detail =
    e.relation === 'promoted_by'
      ? [
          e.rank ? t(lang, k(`belt.${e.rank.level_code}`)) : null,
          e.promoted_on ? day(e.promoted_on, lang) : null,
        ]
      : [
          e.started_on
            ? t(lang, 'prior.period', {
                from: day(e.started_on, lang),
                to: e.ended_on ? day(e.ended_on, lang) : t(lang, 'prior.ongoing'),
              })
            : null,
        ];
  return (
    <>
      <p>
        <PersonLink lang={lang} person={e.teacher} /> →{' '}
        <PersonLink lang={lang} person={e.student} /> · {t(lang, k(`lin.relation.${e.relation}`))}
        {detail.filter(Boolean).map((d) => ` · ${d}`)}{' '}
        <span className={`mas-trust mas-trust-${e.trust}`}>
          {e.status === 'confirmed'
            ? t(lang, k(`lin.trust.${e.trust}`))
            : t(lang, k(`lin.status.${e.status}`))}
        </span>
      </p>
      {e.sources.length > 0 ? (
        <ul aria-label={t(lang, 'lin.sources')}>
          {e.sources.map((s) => {
            const url = s.kind === 'link' ? safeEvidenceUrl(s.url) : null;
            const mine = myIdentity !== undefined && s.added_by_identity === myIdentity;
            return (
              <li key={s.source_id}>
                {url ? (
                  <a href={url} rel="noopener noreferrer nofollow" target="_blank">
                    {s.label ?? url} ({t(lang, 'prior.external')})
                  </a>
                ) : (
                  <>
                    {s.label ? <strong>{s.label}: </strong> : null}
                    {s.citation}
                  </>
                )}
                {mine ? ` · ${t(lang, 'lin.addedByYou')}` : null}
                {mine && remove ? (
                  <form action={remove} className="mas-inline">
                    <input type="hidden" name="edge_id" value={e.edge_id} />
                    <input type="hidden" name="source_id" value={s.source_id} />
                    <button type="submit">{t(lang, 'lin.removeSource')}</button>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}
