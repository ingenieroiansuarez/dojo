import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { t } from '@mas/design';
import { api, ApiError } from '../../lib/api';
import { requestLocale } from '../../lib/locale';
import { EVIDENCE_ACCEPT, MAX_EVIDENCE, type HistoryClaim } from '../../lib/prior-history';
import { rankOptions, type RankScheme } from '../../lib/progress';
import { sessionToken } from '../../lib/session';
import {
  addDocument,
  addLink,
  createClaim,
  deleteClaim,
  removeEvidence,
  shareClaim,
  unshareClaim,
} from './actions';
import { ClaimView } from './claim-view';

export const dynamic = 'force-dynamic';

interface MyAffiliation {
  affiliation_id: string;
  identity_id: string;
  identity_display_name: string;
  academy_name: string;
  managed: boolean;
  status: string;
}

/**
 * E01-02 (D01-07, D02-05): prior martial history, self-declared until evidence and academies back
 * it. Private until shared with one academy at a time; the trust level shows how far it is backed.
 */
export default async function PriorHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/historial-previo');
  const lang = await requestLocale();
  const q = await searchParams;
  const result = typeof q.r === 'string' ? q.r : null;
  let claims: HistoryClaim[];
  let affiliations: MyAffiliation[];
  let schemes: RankScheme[];
  try {
    [claims, affiliations, schemes] = await Promise.all([
      api<{ items: HistoryClaim[] }>('/v1/me/history-claims', { token }).then((r) => r.items),
      api<{ items: MyAffiliation[] }>('/v1/me/affiliations', { token }).then((r) =>
        r.items.filter((a) => a.status === 'approved'),
      ),
      api<{ items: RankScheme[] }>('/v1/rank-schemes', { token }).then((r) => r.items),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/historial-previo');
    throw e;
  }
  const minors = [
    ...new Map(
      affiliations.filter((a) => a.managed).map((a) => [a.identity_id, a.identity_display_name]),
    ),
  ];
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
  const where = (
    <>
      <label>
        {t(lang, 'prior.master')}
        <input name="master_label" maxLength={120} />
      </label>
      <label>
        {t(lang, 'prior.country')}
        <input name="country_code" maxLength={2} pattern="[A-Za-z]{2}" placeholder="CO" />
      </label>
      <label>
        {t(lang, 'jour.notes')}
        <textarea name="notes" maxLength={1000} rows={2} />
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
      <h1>{t(lang, 'prior.title')}</h1>
      <p>{t(lang, 'prior.intro')}</p>
      <p>{t(lang, 'prior.levels')}</p>
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}

      <section aria-label={t(lang, 'prior.claims')}>
        <h2>{t(lang, 'prior.claims')}</h2>
        {claims.length === 0 ? <p>{t(lang, 'prior.empty')}</p> : null}
        <ul>
          {claims.map((c) => {
            const mine = affiliations.filter((a) => a.identity_id === c.identity_id);
            const shared = new Set(c.shares.map((s) => s.affiliation_id));
            const minor = minors.find(([id]) => id === c.identity_id);
            return (
              <li key={c.claim_id}>
                {minor ? <p>{t(lang, 'prog.managed', { name: minor[1] })}</p> : null}
                <ClaimView lang={lang} claim={c} remove={removeEvidence} />
                {c.evidence.length < MAX_EVIDENCE ? (
                  <>
                    <form action={addLink} className="mas-inline">
                      <input type="hidden" name="claim_id" value={c.claim_id} />
                      <input type="hidden" name="evidence_id" value={randomUUID()} />
                      <label>
                        {t(lang, 'prior.link')}{' '}
                        <input
                          type="url"
                          name="url"
                          required
                          maxLength={500}
                          pattern="https://.*"
                          placeholder="https://"
                        />
                      </label>
                      <button type="submit">{t(lang, 'prior.linkAdd')}</button>
                    </form>
                    <form action={addDocument} className="mas-inline">
                      <input type="hidden" name="claim_id" value={c.claim_id} />
                      <input type="hidden" name="evidence_id" value={randomUUID()} />
                      <label>
                        {t(lang, 'prior.document')}{' '}
                        <input type="file" name="file" accept={EVIDENCE_ACCEPT} required />
                      </label>
                      <label>
                        {t(lang, 'prior.label')} <input name="label" maxLength={120} />
                      </label>
                      <button type="submit">{t(lang, 'prior.documentAdd')}</button>
                    </form>
                  </>
                ) : null}
                <p>
                  {c.shares.length === 0
                    ? t(lang, 'jour.private')
                    : t(lang, 'jour.sharedWith', {
                        academies: c.shares.map((s) => s.academy_name).join(', '),
                      })}
                </p>
                {mine.map((a) => (
                  <form
                    key={a.affiliation_id}
                    action={shared.has(a.affiliation_id) ? unshareClaim : shareClaim}
                    style={{ display: 'inline' }}
                  >
                    <input type="hidden" name="claim_id" value={c.claim_id} />
                    <input type="hidden" name="affiliation_id" value={a.affiliation_id} />
                    <button type="submit">
                      {t(lang, shared.has(a.affiliation_id) ? 'jour.unshare' : 'jour.share', {
                        academy: a.academy_name,
                      })}
                    </button>{' '}
                  </form>
                ))}
                <form action={deleteClaim} style={{ display: 'inline' }}>
                  <input type="hidden" name="claim_id" value={c.claim_id} />
                  <button type="submit">{t(lang, 'prior.delete')}</button>
                </form>
              </li>
            );
          })}
        </ul>
      </section>

      <form action={createClaim} className="mas-form">
        <h2>{t(lang, 'prior.newRank')}</h2>
        <input type="hidden" name="claim_id" value={randomUUID()} />
        <input type="hidden" name="kind" value="rank" />
        {forWhom}
        <label>
          {t(lang, 'prior.rank')}
          <select name="rank" required defaultValue="">
            <option value="" disabled>
              {t(lang, 'prior.rankPick')}
            </option>
            {rankOptions(lang, schemes, true).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t(lang, 'prior.awardedOn')}
          <input type="date" name="awarded_on" required max={today} min="1900-01-01" />
        </label>
        <label>
          {t(lang, 'prior.academy')}
          <input name="academy_label" maxLength={120} />
        </label>
        {where}
        <button type="submit">{t(lang, 'jour.save')}</button>
      </form>

      <form action={createClaim} className="mas-form">
        <h2>{t(lang, 'prior.newTraining')}</h2>
        <input type="hidden" name="claim_id" value={randomUUID()} />
        <input type="hidden" name="kind" value="training" />
        {forWhom}
        <label>
          {t(lang, 'prior.academy')}
          <input name="academy_label" required maxLength={120} />
        </label>
        <label>
          {t(lang, 'prior.startedOn')}
          <input type="date" name="started_on" required max={today} min="1900-01-01" />
        </label>
        <label>
          {t(lang, 'prior.endedOn')}
          <input type="date" name="ended_on" max={today} min="1900-01-01" />
        </label>
        {where}
        <button type="submit">{t(lang, 'jour.save')}</button>
      </form>
    </main>
  );
}
