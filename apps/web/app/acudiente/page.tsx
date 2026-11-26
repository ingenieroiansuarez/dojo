import { redirect } from 'next/navigation';
import { formatDate, t, type Locale, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../lib/api';
import { consentAction, type GuardianMinor } from '../../lib/guardian';
import { requestLocale } from '../../lib/locale';
import { rankLabel } from '../../lib/progress';
import { sessionToken } from '../../lib/session';
import { grantConsent, revokeConsent } from './actions';

export const dynamic = 'force-dynamic';
const k = (key: string) => key as MessageKey;
const SCOPE = 'minor_tenant_participation';

interface ConsentDocument {
  document_id: string;
  version: number;
  title: string;
  body: string;
}

const day = (iso: string, lang: Locale) => formatDate(new Date(`${iso}T12:00:00Z`), lang);

/**
 * D03-14 (limited) / US12: the guardian's panel. One card per minor with academies and consent,
 * rank, classes, goals and competition results, and links to the detailed pages for that minor.
 * Nothing here is public; supervised messaging comes with the messaging module.
 */
export default async function GuardianPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/acudiente');
  const lang = await requestLocale();
  const q = await searchParams;
  const result = typeof q.r === 'string' ? q.r : null;
  let minors: GuardianMinor[];
  let doc: ConsentDocument | null = null;
  try {
    minors = (await api<{ minors: GuardianMinor[] }>('/v1/me/guardian', { token })).minors;
    if (minors.some((m) => m.academies.some((a) => consentAction(a) === 'grant')))
      doc = await api<ConsentDocument>(`/v1/consent-documents/current?scope=${SCOPE}`, {
        token,
      }).catch(() => null);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/acudiente');
    throw e;
  }

  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/empezar">{t(lang, 'prog.home')}</a>
      </p>
      <h1>{t(lang, 'guard.title')}</h1>
      <p>{t(lang, 'guard.intro')}</p>
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}
      {minors.length === 0 ? <p>{t(lang, 'guard.none')}</p> : null}

      {minors.map((m) => (
        <section key={m.identity_id} aria-label={m.display_name}>
          <h2>{m.display_name}</h2>
          <p>
            <a href={`/historial?identity_id=${m.identity_id}`}>{t(lang, 'hist.title')}</a> ·{' '}
            <a href="/diario">{t(lang, 'jour.title')}</a> ·{' '}
            <a href="/progreso">{t(lang, 'prog.mine')}</a> ·{' '}
            <a href="/asistencia">{t(lang, 'start.attendance')}</a>
          </p>

          <h3>{t(lang, 'guard.rank')}</h3>
          {m.ranks.length === 0 ? <p>{t(lang, 'prog.noRank')}</p> : null}
          <ul>
            {m.ranks.map((r) => (
              <li key={r.discipline_code}>
                {rankLabel(lang, r)}
                {r.since
                  ? ` · ${t(lang, 'prog.since', { date: formatDate(new Date(r.since), lang) })}`
                  : null}
              </li>
            ))}
          </ul>

          <h3>{t(lang, 'guard.activity')}</h3>
          <ul>
            <li>
              {t(lang, 'guard.classes30', { n: m.classes_30d })}
              {m.last_class_on
                ? ` · ${t(lang, 'guard.lastClass', { date: day(m.last_class_on, lang) })}`
                : null}
            </li>
            <li>{t(lang, 'guard.goals', { open: m.open_goals, achieved: m.achieved_goals })}</li>
            <li>
              {t(lang, 'guard.competitions', {
                n: m.competitions,
                verified: m.verified_competitions,
              })}
            </li>
            <li>{t(lang, 'guard.shared', { n: m.shared_entries })}</li>
          </ul>

          <h3>{t(lang, 'guard.academies')}</h3>
          <ul>
            {m.academies.map((a) => {
              const action = consentAction(a);
              return (
                <li key={a.affiliation_id}>
                  <strong>{a.academy_name}</strong> · {t(lang, k(`guard.af.${a.status}`))} ·{' '}
                  {t(lang, k(`guard.consent.${a.consent.status}`))}
                  {a.consent.effective && a.consent.expires_at
                    ? ` · ${t(lang, 'guard.until', {
                        date: formatDate(new Date(a.consent.expires_at), lang),
                      })}`
                    : null}
                  {action === 'revoke' ? (
                    <form action={revokeConsent}>
                      <input type="hidden" name="consent_id" value={a.consent.consent_id!} />
                      <p>{t(lang, 'guard.revokeNote', { academy: a.academy_name })}</p>
                      <button type="submit">{t(lang, 'guard.revoke')}</button>
                    </form>
                  ) : null}
                  {action === 'grant' && doc ? (
                    <form action={grantConsent}>
                      <input type="hidden" name="affiliation_id" value={a.affiliation_id} />
                      <input type="hidden" name="document_id" value={doc.document_id} />
                      <details>
                        <summary>
                          {doc.title} (v{doc.version})
                        </summary>
                        <p>{doc.body}</p>
                      </details>
                      <button type="submit">{t(lang, 'guard.grant')}</button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <h2>{t(lang, 'guard.safetyTitle')}</h2>
      <p>{t(lang, 'guard.safety')}</p>
    </main>
  );
}
