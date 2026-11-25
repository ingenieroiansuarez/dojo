import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { formatDateTime, t, type Locale, type MessageKey } from '@mas/design';
import { evStatus, Outcome, ScoreInputs } from '../../../components/evaluation-parts';
import { api, ApiError } from '../../../lib/api';
import { PLANNERS } from '../../../lib/curricula';
import {
  EVALUATORS,
  RECOMMENDATIONS,
  type Evaluation,
  type Rubric,
  type RubricDetail,
} from '../../../lib/evaluations';
import { UUID } from '../../../lib/form';
import { requestLocale } from '../../../lib/locale';
import { sessionToken } from '../../../lib/session';
import { submitEvaluation } from './actions';

export const dynamic = 'force-dynamic';

interface Student {
  affiliation_id: string;
  display_name: string;
  status: string;
}

interface TenantView {
  id: string;
  name: string;
  items: Evaluation[];
  rubrics: Rubric[];
  students: Student[];
}

const param = (q: Record<string, string | string[] | undefined>, k: string) => {
  const v = q[k];
  return typeof v === 'string' && UUID.test(v) ? v : null;
};

function EvaluationItem({ lang, e, tenantId }: { lang: Locale; e: Evaluation; tenantId: string }) {
  return (
    <li>
      <a href={`/academia/evaluaciones/${e.evaluation_id}?t=${tenantId}`}>
        {e.display_name} · {e.rubric_title}
      </a>{' '}
      · {evStatus(lang, e.status)}
      {e.kind === 'self' ? ` · ${t(lang, 'ev.selfShared')}` : null} ·{' '}
      {formatDateTime(new Date(e.created_at), lang)}
    </li>
  );
}

export default async function Evaluations({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/evaluaciones');
  const lang = await requestLocale();
  const q = await searchParams;
  const chosen = {
    tenant: param(q, 't'),
    rubric: param(q, 'rubric'),
    student: param(q, 'student'),
  };
  let tenants: TenantView[];
  let scoring: { tenantId: string; rubric: RubricDetail; student: Student } | null = null;
  try {
    const contexts = (
      await api<{ items: { tenant_id: string; tenant_name: string; roles: string[] }[] }>(
        '/v1/me/contexts',
        { token },
      )
    ).items.filter((c) => c.roles.some((r) => EVALUATORS.includes(r)));
    tenants = await Promise.all(
      contexts.map(async (c) => {
        const opts = { token, tenantId: c.tenant_id };
        // The roster is listed to owners and instructors; a master issuer reviews and decides.
        const [items, rubrics, students] = await Promise.all([
          api<{ items: Evaluation[] }>('/v1/evaluations', opts).then((r) => r.items),
          api<{ items: Rubric[] }>('/v1/rubrics', opts).then((r) =>
            r.items.filter((x) => x.status === 'published'),
          ),
          c.roles.some((r) => PLANNERS.includes(r))
            ? api<{ items: Student[] }>('/v1/students', opts).then((r) =>
                r.items.filter((s) => s.status === 'approved'),
              )
            : Promise.resolve([]),
        ]);
        return { id: c.tenant_id, name: c.tenant_name, items, rubrics, students };
      }),
    );
    const target = tenants.find((x) => x.id === chosen.tenant);
    const student = target?.students.find((s) => s.affiliation_id === chosen.student);
    if (target && student && target.rubrics.some((r) => r.rubric_id === chosen.rubric)) {
      const rubric = await api<RubricDetail>(`/v1/rubrics/${chosen.rubric}`, {
        token,
        tenantId: target.id,
      });
      scoring = { tenantId: target.id, rubric, student };
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/evaluaciones');
    throw e;
  }
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/rubricas">{t(lang, 'start.rubrics')}</a> ·{' '}
        <a href="/academia/clases">{t(lang, 'classes.title')}</a>
      </p>
      <h1>{t(lang, 'ev.title')}</h1>
      <p>{t(lang, 'ev.intro')}</p>
      <Outcome lang={lang} result={typeof q.r === 'string' ? q.r : null} />
      {tenants.length === 0 ? <p>{t(lang, 'invite.noStaff')}</p> : null}

      {scoring ? (
        <section aria-label={t(lang, 'ev.new')}>
          <h2>
            {t(lang, 'ev.new')} · {scoring.student.display_name} · {scoring.rubric.title}
          </h2>
          <form action={submitEvaluation} className="mas-form">
            <input type="hidden" name="idempotency_key" value={randomUUID()} />
            <input type="hidden" name="tenant_id" value={scoring.tenantId} />
            <input type="hidden" name="rubric_id" value={scoring.rubric.rubric_id} />
            <input type="hidden" name="affiliation_id" value={scoring.student.affiliation_id} />
            <ScoreInputs
              lang={lang}
              criteria={scoring.rubric.criteria}
              scaleMax={scoring.rubric.scale_max}
            />
            <label>
              {t(lang, 'ev.comment')}
              <textarea name="comment" maxLength={2000} rows={3} />
            </label>
            <label>
              {t(lang, 'ev.evidence')}
              <textarea name="evidence" maxLength={2000} rows={3} />
            </label>
            <fieldset>
              <legend>{t(lang, 'ev.privateTitle')}</legend>
              <p>{t(lang, 'ev.privateHelp')}</p>
              <label>
                {t(lang, 'ev.recommendation')}
                <select name="recommendation" defaultValue="">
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
                <textarea name="indicators" maxLength={2000} rows={3} />
              </label>
            </fieldset>
            <button type="submit">{t(lang, 'ev.submit')}</button>
          </form>
        </section>
      ) : null}

      {tenants.map((x) => {
        const pending = x.items.filter((e) => e.status === 'submitted');
        const rest = x.items.filter((e) => e.status !== 'submitted');
        return (
          <section key={x.id} aria-label={x.name}>
            <h2>{x.name}</h2>
            {x.items.length === 0 ? <p>{t(lang, 'ev.none')}</p> : null}
            <ul>
              {[...pending, ...rest].map((e) => (
                <EvaluationItem key={e.evaluation_id} lang={lang} e={e} tenantId={x.id} />
              ))}
            </ul>
            {x.students.length > 0 && !scoring ? (
              x.rubrics.length === 0 ? (
                <p>
                  {t(lang, 'ev.noRubric')} <a href="/academia/rubricas">{t(lang, 'rub.title')}</a>
                </p>
              ) : (
                <form method="get" className="mas-form" aria-label={t(lang, 'ev.new')}>
                  <h3>{t(lang, 'ev.new')}</h3>
                  <input type="hidden" name="t" value={x.id} />
                  <label>
                    {t(lang, 'ev.student')}
                    <select name="student" required>
                      {x.students.map((s) => (
                        <option key={s.affiliation_id} value={s.affiliation_id}>
                          {s.display_name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t(lang, 'ev.rubric')}
                    <select name="rubric" required>
                      {x.rubrics.map((r) => (
                        <option key={r.rubric_id} value={r.rubric_id}>
                          {r.title} · {r.academy_name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="submit">{t(lang, 'ev.choose')}</button>
                </form>
              )
            ) : null}
          </section>
        );
      })}
    </main>
  );
}
