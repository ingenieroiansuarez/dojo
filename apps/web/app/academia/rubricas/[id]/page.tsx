import { randomUUID } from 'node:crypto';
import { notFound, redirect } from 'next/navigation';
import { t, type MessageKey } from '@mas/design';
import { Outcome } from '../../../../components/evaluation-parts';
import { TechniquePicker } from '../../../../components/technique-picker';
import { api, ApiError } from '../../../../lib/api';
import { academyOptions, PLANNERS } from '../../../../lib/curricula';
import { DIMENSIONS, EVALUATORS, type RubricDetail } from '../../../../lib/evaluations';
import { UUID } from '../../../../lib/form';
import { requestLocale } from '../../../../lib/locale';
import { sessionToken } from '../../../../lib/session';
import { techniqueCatalog } from '../../../../lib/techniques';
import { addCriterion, createRubric, removeCriterion, transitionRubric } from '../actions';

export const dynamic = 'force-dynamic';

export default async function RubricPage({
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
  if (!token) redirect('/entrar?next=/academia/rubricas');
  const lang = await requestLocale();
  let r: RubricDetail;
  let roles: string[];
  try {
    [r, roles] = await Promise.all([
      api<RubricDetail>(`/v1/rubrics/${id}`, { token, tenantId }),
      api<{ items: { tenant_id: string; roles: string[] }[] }>('/v1/me/contexts', { token }).then(
        (x) => x.items.find((c) => c.tenant_id === tenantId)?.roles ?? [],
      ),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/rubricas');
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) notFound();
    throw e;
  }
  const evaluator = roles.some((x) => EVALUATORS.includes(x));
  const editable = evaluator && r.status === 'draft';
  // Only a published rubric can be copied (the API rejects drafts and archived ones).
  const academies =
    r.status === 'published' && roles.some((x) => PLANNERS.includes(x))
      ? academyOptions(
          tenantId,
          (
            await api<{ items: { academy_id: string; academy_name: string }[] }>('/v1/branches', {
              token,
              tenantId,
            })
          ).items,
        )
      : [];
  const catalog = techniqueCatalog(lang);
  const hidden = (
    <>
      <input type="hidden" name="tenant_id" value={tenantId} />
      <input type="hidden" name="rubric_id" value={r.rubric_id} />
    </>
  );
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/rubricas">{t(lang, 'rub.back')}</a>
      </p>
      <h1>{r.title}</h1>
      <p>
        {t(lang, `rub.status.${r.status}` as MessageKey)} · {r.academy_name} · v{r.version} ·{' '}
        {t(lang, 'rub.scale', { max: r.scale_max })}
        {r.based_on ? ` · ${t(lang, 'curr.basedOnLabel')}` : null}
      </p>
      {r.description ? <p>{r.description}</p> : null}
      <Outcome lang={lang} result={typeof q.r === 'string' ? q.r : null} />

      <h2>{t(lang, 'rub.criteriaTitle')}</h2>
      {r.criteria.length === 0 ? <p>{t(lang, 'rub.criteriaEmpty')}</p> : null}
      <ol>
        {r.criteria.map((c) => (
          <li key={c.criterion_id} value={c.position}>
            <strong>{c.title}</strong> · {t(lang, `dim.${c.dimension}` as MessageKey)}
            {c.description ? <p>{c.description}</p> : null}
            {c.technique_refs.length > 0 ? (
              <ul>
                {c.technique_refs.map((ref) => (
                  <li key={ref}>{catalog.get(ref)?.title ?? ref}</li>
                ))}
              </ul>
            ) : null}
            {editable ? (
              <form action={removeCriterion} className="mas-inline">
                {hidden}
                <input type="hidden" name="criterion_id" value={c.criterion_id} />
                <button type="submit">{t(lang, 'curr.remove')}</button>
              </form>
            ) : null}
          </li>
        ))}
      </ol>

      {editable ? (
        <section aria-label={t(lang, 'rub.addCriterion')}>
          <h2>{t(lang, 'rub.addCriterion')}</h2>
          <form action={addCriterion} className="mas-form">
            {hidden}
            <input type="hidden" name="idempotency_key" value={randomUUID()} />
            <label>
              {t(lang, 'rub.dimension')}
              <select name="dimension" defaultValue="execution">
                {DIMENSIONS.map((d) => (
                  <option key={d} value={d}>
                    {t(lang, `dim.${d}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t(lang, 'rub.criterionTitle')}
              <input name="title" required maxLength={120} />
            </label>
            <label>
              {t(lang, 'rub.criterionDescription')}
              <textarea name="description" maxLength={500} rows={2} />
            </label>
            <TechniquePicker lang={lang} catalog={[...catalog.values()]} legend="rub.techniques" />
            <button type="submit">{t(lang, 'rub.addSubmit')}</button>
          </form>
        </section>
      ) : null}

      {evaluator && r.status !== 'archived' ? (
        <section aria-label={t(lang, r.status === 'draft' ? 'rub.publish' : 'rub.archive')}>
          <form action={transitionRubric} className="mas-form">
            {hidden}
            <input type="hidden" name="version" value={r.version} />
            <input type="hidden" name="to" value={r.status === 'draft' ? 'publish' : 'archive'} />
            <p>{t(lang, r.status === 'draft' ? 'rub.publishHelp' : 'rub.archiveHelp')}</p>
            <button type="submit" disabled={r.status === 'draft' && r.criteria.length === 0}>
              {t(lang, r.status === 'draft' ? 'rub.publish' : 'rub.archive')}
            </button>
          </form>
        </section>
      ) : null}

      {academies.length > 0 ? (
        <section aria-label={t(lang, 'rub.copy')}>
          <h2>{t(lang, 'rub.copy')}</h2>
          <form action={createRubric} className="mas-form">
            <input type="hidden" name="idempotency_key" value={randomUUID()} />
            <input type="hidden" name="based_on" value={r.rubric_id} />
            <label>
              {t(lang, 'curr.academy')}
              <select name="target" defaultValue={academies[0]!.value}>
                {academies.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t(lang, 'curr.name')}
              <input
                name="title"
                required
                maxLength={120}
                defaultValue={t(lang, 'curr.copyTitle', { title: r.title }).slice(0, 120)}
              />
            </label>
            <button type="submit">{t(lang, 'rub.submitCreate')}</button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
