import { formatDate, t, type Locale, type MessageKey } from '@mas/design';
import { safeEvidenceUrl } from '../../lib/journal';
import type { HistoryClaim } from '../../lib/prior-history';
import { rankLabel } from '../../lib/progress';

const k = (key: string) => key as MessageKey;
const day = (iso: string, lang: Locale) => formatDate(new Date(`${iso}T12:00:00Z`), lang);

/**
 * One prior-history claim: what it says, its trust level and what backs it. `tenantId` fetches
 * documents as that academy's staff. `remove` adds a remove button per piece of evidence.
 */
export function ClaimView({
  lang,
  claim: c,
  tenantId,
  remove,
}: {
  lang: Locale;
  claim: HistoryClaim;
  tenantId?: string;
  remove?: (form: FormData) => Promise<void>;
}) {
  const what =
    c.kind === 'rank' && c.rank
      ? `${rankLabel(lang, c.rank)} · ${day(c.awarded_on!, lang)}`
      : t(lang, 'prior.period', {
          from: day(c.started_on!, lang),
          to: c.ended_on ? day(c.ended_on, lang) : t(lang, 'prior.ongoing'),
        });
  const where = [c.academy_label, c.master_label, c.country_code].filter(Boolean).join(' · ');
  return (
    <>
      <p>
        <strong>{t(lang, k(`prior.kind.${c.kind}`))}</strong> · {what}{' '}
        <span className={`mas-trust mas-trust-${c.trust_level}`}>
          {t(lang, k(`prior.trust.${c.trust_level}`))}
        </span>
      </p>
      {where ? <p>{where}</p> : null}
      {c.notes ? <p>{c.notes}</p> : null}
      {c.evidence.length > 0 ? (
        <ul aria-label={t(lang, 'prior.evidence')}>
          {c.evidence.map((e, i) => {
            const url = safeEvidenceUrl(e.url);
            const name = e.label ?? t(lang, 'prior.evidenceN', { n: i + 1 });
            return (
              <li key={e.evidence_id}>
                {e.kind === 'link' && url ? (
                  <a href={url} rel="noopener noreferrer nofollow" target="_blank">
                    {name} ({t(lang, 'prior.external')})
                  </a>
                ) : e.kind === 'document' ? (
                  <a
                    href={`/evidencia/${c.claim_id}/${e.evidence_id}${tenantId ? `?t=${tenantId}` : ''}`}
                  >
                    {name} ({e.content_type === 'application/pdf' ? 'PDF' : t(lang, 'prior.photo')})
                  </a>
                ) : (
                  name
                )}
                {remove ? (
                  <form action={remove} className="mas-inline">
                    <input type="hidden" name="claim_id" value={c.claim_id} />
                    <input type="hidden" name="evidence_id" value={e.evidence_id} />
                    <button type="submit">{t(lang, 'prior.evidenceRemove')}</button>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {c.attestations.length > 0 ? (
        <ul aria-label={t(lang, 'prior.attestations')}>
          {c.attestations.map((a, i) => (
            <li key={i}>
              {t(lang, k(`prior.att.${a.kind}`))} · {a.academy_name} ·{' '}
              {formatDate(new Date(a.attested_at), lang)}
              {a.current ? null : ` · ${t(lang, 'prior.stale')}`}
              {a.note ? ` · ${a.note}` : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
