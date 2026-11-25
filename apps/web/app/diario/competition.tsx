import { t, type Locale } from '@mas/design';
import { safeEvidenceUrl, type CompetitionResult } from '../../lib/journal';

/** D03-11: one competition result, as the subject typed it. The link is never fetched. */
export function CompetitionView({ lang, result }: { lang: Locale; result: CompetitionResult }) {
  const url = safeEvidenceUrl(result.evidence_url);
  const parts = [
    result.placement ? t(lang, 'comp.placeLine', { n: result.placement }) : t(lang, 'comp.noPlace'),
    t(lang, 'comp.matchesLine', { won: result.matches_won, lost: result.matches_lost }),
    result.division,
    result.organizer,
  ].filter(Boolean);
  return (
    <>
      <p>
        <strong>{result.event_name}</strong> · {parts.join(' · ')}
      </p>
      {url ? (
        <p>
          <a href={url} rel="noopener noreferrer nofollow" target="_blank">
            {t(lang, 'comp.evidenceLink')}
          </a>
        </p>
      ) : null}
    </>
  );
}
