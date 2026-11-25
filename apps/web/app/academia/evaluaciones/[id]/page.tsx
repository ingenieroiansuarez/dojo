import { notFound, redirect } from 'next/navigation';
import { formatDateTime, t, type MessageKey } from '@mas/design';
import { evStatus, Outcome, ScoreList } from '../../../../components/evaluation-parts';
import { api, ApiError } from '../../../../lib/api';
import { DECIDERS, RECOMMENDATIONS, type StaffEvaluation } from '../../../../lib/evaluations';
import { UUID } from '../../../../lib/form';
import { requestLocale } from '../../../../lib/locale';
import { sessionToken } from '../../../../lib/session';
import { decideEvaluation, savePrivate } from '../actions';

export const dynamic = 'force-dynamic';

export default async function EvaluationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const q = await searchParams;
  const tenantId = typeof q.t === 'string' ? q.t : '';
  if (!UUID.test(id) || !UUID.test(tenantId)) notFound();
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/evaluaciones');
  const lang = await requestLocale();
  let e: StaffEvaluation;
  let roles: string[];
  try {
    [e, roles] = await Promise.all([
      api<StaffEvaluation>(`/v1/evaluations/${id}`, { token, tenantId }),
      api<{ items: { tenant_id: string; roles: string[] }[] }>('/v1/me/contexts', { token }).then(
        (x) => x.items.find((c) => c.tenant_id === tenantId)?.roles ?? [],
      ),
    ]);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401)
      redirect('/entrar?next=/academia/evaluaciones');
    if (err instanceof ApiError && (err.status === 404 || err.status === 403)) notFound();
    throw err;
  }
  const official = e.kind === 'official';
  const decider = roles.some((r) => DECIDERS.includes(r));
  const hidden = (
    <>
      <input type="hidden" name="tenant_id" value={tenantId} />
      <input type="hidden" name="evaluation_id" value={e.evaluation_id} />
    </>
  );
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/evaluaciones">{t(lang, 'ev.back')}</a>
      </p>
      <h1>
        {e.display_name} · {e.rubric_title}
      </h1>
      <p>
        {evStatus(lang, e.status)}
        {official ? null : ` · ${t(lang, 'ev.selfShared')}`} · {e.academy_name} · v
        {e.rubric_version} · {formatDateTime(new Date(e.created_at), lang)}
      </p>
      <Outcome lang={lang} result={typeof q.r === 'string' ? q.r : null} />
      <ScoreList lang={lang} e={e} />
      {e.comment ? (
        <p>
          <strong>{t(lang, 'ev.commentLabel')}:</strong> {e.comment}
        </p>
      ) : null}
      {e.evidence ? (
        <p>
          <strong>{t(lang, 'ev.evidenceLabel')}:</strong> {e.evidence}
        </p>
      ) : null}
      {e.decided_at ? (
        <p>
          {t(lang, 'ev.decision')}: {evStatus(lang, e.status)} ·{' '}
          {formatDateTime(new Date(e.decided_at), lang)}
          {e.decision_note ? ` · ${e.decision_note}` : null}
        </p>
      ) : null}

      {official && e.status === 'submitted' && e.by_me ? <p>{t(lang, 'ev.byYou')}</p> : null}
      {official && e.status === 'submitted' && !e.by_me && decider ? (
        <section aria-label={t(lang, 'ev.decision')}>
          <h2>{t(lang, 'ev.decision')}</h2>
          <form action={decideEvaluation} className="mas-form">
            {hidden}
            <input type="hidden" name="version" value={e.version} />
            <label>
              {t(lang, 'ev.note')}
              <textarea name="note" maxLength={1000} rows={2} />
            </label>
            <button type="submit" name="decision" value="approve">
              {t(lang, 'ev.approve')}
            </button>{' '}
            <button type="submit" name="decision" value="return">
              {t(lang, 'ev.return')}
            </button>
          </form>
        </section>
      ) : null}

      {official ? (
        <section aria-label={t(lang, 'ev.privateTitle')}>
          <h2>{t(lang, 'ev.privateTitle')}</h2>
          <p>{t(lang, 'ev.privateHelp')}</p>
          <form action={savePrivate} className="mas-form">
            {hidden}
            <label>
              {t(lang, 'ev.recommendation')}
              <select name="recommendation" defaultValue={e.private?.recommendation ?? ''}>
                <option value="">{t(lang, 'rec.none')}</option>
                {RECOMMENDATIONS.map((r) => (
                  <option key={r} value={r}>
                    {t(lang, `rec.${r}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t(lang, 'ev.indicators')}
              <textarea
                name="indicators"
                maxLength={2000}
                rows={3}
                defaultValue={e.private?.indicators ?? ''}
              />
            </label>
            <button type="submit">{t(lang, 'ev.savePrivate')}</button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
