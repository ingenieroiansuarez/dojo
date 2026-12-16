import { randomUUID } from 'node:crypto';
import { notFound, redirect } from 'next/navigation';
import { formatDate, t, type MessageKey } from '@mas/design';
import { Outcome } from '../../../../components/evaluation-parts';
import { api, ApiError } from '../../../../lib/api';
import { DIMENSIONS, type Evaluation } from '../../../../lib/evaluations';
import { requestLocale } from '../../../../lib/locale';
import {
  rankLabel,
  rankOptions,
  type RankScheme,
  type StudentProgress,
} from '../../../../lib/progress';
import { sessionToken } from '../../../../lib/session';
import { DecisionForms } from '../components';
import {
  attestClaim,
  closeGoal,
  createGoal,
  issueCredential,
  proposePromotion,
  validateSparring,
} from '../actions';
import { CompetitionView } from '../../../diario/competition';
import { MediaList } from '../../../diario/media';
import type { JournalEntry } from '../../../../lib/journal';
import { attestationsOffered, type HistoryClaim } from '../../../../lib/prior-history';
import { ClaimView } from '../../../historial-previo/claim-view';
import { positionCatalog } from '../../../../lib/techniques';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const k = (key: string) => key as MessageKey;

/** D03-18 / D01-06 / D03-08: one student's rank, private indicators, graduations and goals. */
export default async function StudentDetail({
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
  if (!token) redirect('/entrar?next=/academia/alumnos');
  const lang = await requestLocale();
  const result = typeof q.r === 'string' ? q.r : null;
  let p: StudentProgress;
  let approved: Evaluation[];
  let schemes: RankScheme[];
  let roles: string[];
  let journal: JournalEntry[];
  let prior: HistoryClaim[];
  try {
    [p, approved, schemes, roles, journal, prior] = await Promise.all([
      api<StudentProgress>(`/v1/students/${id}/progress`, { token, tenantId }),
      api<{ items: Evaluation[] }>(`/v1/evaluations?affiliation_id=${id}`, {
        token,
        tenantId,
      }).then((r) => r.items.filter((e) => e.kind === 'official' && e.status === 'approved')),
      api<{ items: RankScheme[] }>('/v1/rank-schemes', { token }).then((r) => r.items),
      api<{ items: { tenant_id: string; roles: string[] }[] }>('/v1/me/contexts', { token }).then(
        (r) => r.items.find((c) => c.tenant_id === tenantId)?.roles ?? [],
      ),
      api<{ items: JournalEntry[] }>(`/v1/students/${id}/journal`, { token, tenantId }).then(
        (r) => r.items,
      ),
      api<{ items: HistoryClaim[] }>(`/v1/students/${id}/history-claims`, {
        token,
        tenantId,
      }).then((r) => r.items),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/alumnos');
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) notFound();
    throw e;
  }
  const isMaster = roles.includes('master_issuer');
  const positionName = new Map(positionCatalog(lang).map((x) => [x.id, x.name]));
  const pending = p.promotions.find((x) => x.status === 'proposed');
  const hidden = (
    <>
      <input type="hidden" name="tenant_id" value={tenantId} />
      <input type="hidden" name="affiliation_id" value={id} />
    </>
  );
  const ind = p.indicators;
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/alumnos">{t(lang, 'prog.back')}</a>
      </p>
      <h1>
        {p.display_name} · {p.academy_name}
      </h1>
      <Outcome lang={lang} result={result} />

      <section aria-label={t(lang, 'prog.rank')}>
        <h2>{t(lang, 'prog.rank')}</h2>
        <p>
          {p.current_rank ? rankLabel(lang, p.current_rank) : t(lang, 'prog.noRank')}
          {p.current_rank?.since
            ? ` · ${t(lang, 'prog.since', { date: formatDate(new Date(p.current_rank.since), lang) })}`
            : null}
        </p>
      </section>

      <section aria-label={t(lang, 'prog.indicators')}>
        <h2>{t(lang, 'prog.indicators')}</h2>
        <p>{t(lang, 'prog.indicatorsNote')}</p>
        <ul>
          <li>{t(lang, 'prog.attendanceSince', { count: ind.attendance_since_rank })}</li>
          {ind.days_at_rank !== null ? (
            <li>{t(lang, 'prog.daysAtRank', { count: ind.days_at_rank })}</li>
          ) : null}
          <li>{t(lang, 'prog.approvedEvaluations', { count: ind.approved_evaluations })}</li>
          {ind.last_recommendation ? (
            <li>
              {t(lang, 'prog.lastRecommendation', {
                value: t(lang, k(`rec.${ind.last_recommendation}`)),
              })}
            </li>
          ) : null}
          {ind.last_dimension_percent
            ? DIMENSIONS.filter((d) => ind.last_dimension_percent![d] !== null).map((d) => (
                <li key={d}>
                  {t(lang, 'prog.percent', {
                    dimension: t(lang, k(`dim.${d}`)),
                    value: ind.last_dimension_percent![d]!,
                  })}
                </li>
              ))
            : null}
        </ul>
        <p>
          <a href="/academia/evaluaciones">{t(lang, 'prog.seeEvaluations')}</a>
        </p>
      </section>

      <section aria-label={t(lang, 'prog.promotions')}>
        <h2>{t(lang, 'prog.promotions')}</h2>
        {p.promotions.length === 0 ? <p>{t(lang, 'prog.noPromotions')}</p> : null}
        <ul>
          {p.promotions.map((x) => (
            <li key={x.promotion_id}>
              {rankLabel(lang, x)} · {t(lang, k(`prog.promStatus.${x.status}`))}
              {x.from ? ` · ${t(lang, 'prog.from', { rank: rankLabel(lang, x.from) })}` : null}
              {x.reject_reason ? ` · ${t(lang, k(`prog.reason.${x.reject_reason}`))}` : null}
              {x.status === 'proposed' && isMaster ? (
                <DecisionForms
                  lang={lang}
                  tenantId={tenantId}
                  id={id}
                  promotion={x}
                  back="student"
                />
              ) : null}
              {x.status === 'approved' && x.credential_id ? <> · {t(lang, 'cred.issued')}</> : null}
              {x.status === 'approved' && !x.credential_id && isMaster ? (
                <form action={issueCredential}>
                  {hidden}
                  <input type="hidden" name="promotion_id" value={x.promotion_id} />
                  <button type="submit">{t(lang, 'cred.issue')}</button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
        {pending && !isMaster ? <p>{t(lang, 'prog.notMaster')}</p> : null}
        {!pending && approved.length === 0 ? <p>{t(lang, 'prog.noApproved')}</p> : null}
        {!pending && approved.length > 0 ? (
          <form action={proposePromotion} className="mas-form">
            <h3>{t(lang, 'prog.propose')}</h3>
            <p>{t(lang, 'prog.proposeNote')}</p>
            {hidden}
            <input type="hidden" name="idempotency_key" value={randomUUID()} />
            <label>
              {t(lang, 'prog.basedOnEvaluation')}
              <select name="evaluation_id" defaultValue={approved[0]!.evaluation_id}>
                {approved.map((e) => (
                  <option key={e.evaluation_id} value={e.evaluation_id}>
                    {e.rubric_title} · {formatDate(new Date(e.created_at), lang)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t(lang, 'prog.newRank')}
              <select name="rank">
                {rankOptions(lang, schemes, p.is_minor, p.current_rank).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit">{t(lang, 'prog.proposeSubmit')}</button>
          </form>
        ) : null}
      </section>

      <section aria-label={t(lang, 'prog.goals')}>
        <h2>{t(lang, 'prog.goals')}</h2>
        {p.goals.length === 0 ? <p>{t(lang, 'prog.noGoals')}</p> : null}
        <ul>
          {p.goals.map((g) => (
            <li key={g.goal_id}>
              {g.title} · {t(lang, k(`prog.goalStatus.${g.status}`))}
              {g.target_date
                ? ` · ${t(lang, 'prog.goalTarget.line', { date: g.target_date })}`
                : null}
              {g.status === 'open'
                ? (['achieved', 'dropped'] as const).map((s) => (
                    <form key={s} action={closeGoal} style={{ display: 'inline' }}>
                      {hidden}
                      <input type="hidden" name="goal_id" value={g.goal_id} />
                      <input type="hidden" name="version" value={g.version} />
                      <input type="hidden" name="status" value={s} />{' '}
                      <button type="submit">
                        {t(lang, s === 'achieved' ? 'prog.goalAchieved' : 'prog.goalDrop')}
                      </button>
                    </form>
                  ))
                : null}
            </li>
          ))}
        </ul>
        <form action={createGoal} className="mas-form">
          {hidden}
          <input type="hidden" name="idempotency_key" value={randomUUID()} />
          <label>
            {t(lang, 'prog.goalTitle')}
            <input name="title" required maxLength={120} />
          </label>
          <label>
            {t(lang, 'prog.goalTarget')}
            <input type="date" name="target_date" />
          </label>
          <button type="submit">{t(lang, 'prog.goalAdd')}</button>
        </form>
      </section>
      <section aria-label={t(lang, 'jour.sharedTitle')}>
        <h2>{t(lang, 'jour.sharedTitle')}</h2>
        <p>{t(lang, 'jour.sharedNote')}</p>
        {journal.length === 0 ? <p>{t(lang, 'jour.noneShared')}</p> : null}
        <ul>
          {journal.map((e) => (
            <li key={e.entry_id}>
              <strong>{t(lang, k(`jour.kind.${e.kind}`))}</strong> ·{' '}
              {formatDate(new Date(`${e.occurred_on}T12:00:00Z`), lang)} ·{' '}
              {t(lang, k(`jour.modality.${e.modality}`))} ·{' '}
              {e.provenance === 'validated' ? t(lang, 'jour.validatedHere') : t(lang, 'jour.self')}
              {e.title ? ` · ${e.title}` : null}
              {e.competition ? <CompetitionView lang={lang} result={e.competition} /> : null}
              {e.notes ? <p>{e.notes}</p> : null}
              {e.rounds.length > 0 ? (
                <ol>
                  {e.rounds.map((r) => (
                    <li key={r.round_no}>
                      {t(lang, 'jour.roundLine', { minutes: r.minutes })}
                      {r.result ? ` · ${t(lang, k(`jour.result.${r.result}`))}` : null}
                      {r.positions.length > 0
                        ? ` · ${r.positions.map((x) => positionName.get(x) ?? x).join(', ')}`
                        : null}
                    </li>
                  ))}
                </ol>
              ) : null}
              <MediaList lang={lang} media={e.media} tenantId={tenantId} />
              {e.kind !== 'diary' && e.provenance === 'self' ? (
                <form action={validateSparring}>
                  <input type="hidden" name="tenant_id" value={tenantId} />
                  <input type="hidden" name="affiliation_id" value={id} />
                  <input type="hidden" name="entry_id" value={e.entry_id} />
                  <input type="hidden" name="version" value={e.version} />
                  <button type="submit">
                    {t(lang, e.kind === 'competition' ? 'comp.verify' : 'jour.validate')}
                  </button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
      <section aria-label={t(lang, 'prior.sharedTitle')}>
        <h2>{t(lang, 'prior.sharedTitle')}</h2>
        <p>{t(lang, 'prior.sharedNote')}</p>
        {prior.length === 0 ? <p>{t(lang, 'prior.noneShared')}</p> : null}
        <ul>
          {prior.map((c) => (
            <li key={c.claim_id}>
              <ClaimView lang={lang} claim={c} tenantId={tenantId} />
              {attestationsOffered(roles, c).map((kind) => (
                <form key={kind} action={attestClaim} className="mas-inline">
                  <input type="hidden" name="tenant_id" value={tenantId} />
                  <input type="hidden" name="affiliation_id" value={id} />
                  <input type="hidden" name="claim_id" value={c.claim_id} />
                  <input type="hidden" name="version" value={c.version} />
                  <input type="hidden" name="kind" value={kind} />
                  <label>
                    {t(lang, 'prior.note')} <input name="note" maxLength={500} />
                  </label>
                  <button type="submit">{t(lang, k(`prior.do.${kind}`))}</button>
                </form>
              ))}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
