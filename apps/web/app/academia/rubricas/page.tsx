import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { t, type MessageKey } from '@mas/design';
import { Outcome } from '../../../components/evaluation-parts';
import { api, ApiError } from '../../../lib/api';
import { academyOptions, PLANNERS } from '../../../lib/curricula';
import { EVALUATORS, type Rubric } from '../../../lib/evaluations';
import { requestLocale } from '../../../lib/locale';
import { sessionToken } from '../../../lib/session';
import { createRubric } from './actions';

export const dynamic = 'force-dynamic';

export default async function Rubrics({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/rubricas');
  const lang = await requestLocale();
  const q = await searchParams;
  let tenants: {
    id: string;
    name: string;
    items: Rubric[];
    academies: { value: string; label: string }[];
  }[];
  try {
    const contexts = (
      await api<{ items: { tenant_id: string; tenant_name: string; roles: string[] }[] }>(
        '/v1/me/contexts',
        { token },
      )
    ).items.filter((c) => c.roles.some((r) => EVALUATORS.includes(r)));
    tenants = await Promise.all(
      contexts.map(async (c) => {
        const [items, branches] = await Promise.all([
          api<{ items: Rubric[] }>('/v1/rubrics', { token, tenantId: c.tenant_id }).then(
            (r) => r.items,
          ),
          // Branches are listed to owners and instructors; a master issuer evaluates only.
          c.roles.some((r) => PLANNERS.includes(r))
            ? api<{ items: { academy_id: string; academy_name: string }[] }>('/v1/branches', {
                token,
                tenantId: c.tenant_id,
              }).then((r) => r.items)
            : Promise.resolve([]),
        ]);
        return {
          id: c.tenant_id,
          name: c.tenant_name,
          items,
          academies: academyOptions(c.tenant_id, branches),
        };
      }),
    );
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/rubricas');
    throw e;
  }
  const academies = tenants.flatMap((x) => x.academies);
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/evaluaciones">{t(lang, 'start.evaluations')}</a> ·{' '}
        <a href="/academia/curriculos">{t(lang, 'start.curricula')}</a>
      </p>
      <h1>{t(lang, 'rub.title')}</h1>
      <p>{t(lang, 'rub.intro')}</p>
      <Outcome lang={lang} result={typeof q.r === 'string' ? q.r : null} />
      {tenants.length === 0 ? <p>{t(lang, 'invite.noStaff')}</p> : null}
      {tenants.map((x) => (
        <section key={x.id} aria-label={x.name}>
          <h2>{x.name}</h2>
          {x.items.length === 0 ? <p>{t(lang, 'rub.none')}</p> : null}
          <ul>
            {x.items.map((r) => (
              <li key={r.rubric_id}>
                <a href={`/academia/rubricas/${r.rubric_id}?t=${x.id}`}>{r.title}</a> ·{' '}
                {t(lang, `rub.status.${r.status}` as MessageKey)} · v{r.version} ·{' '}
                {t(lang, 'rub.criteria', { count: r.criterion_count })} ·{' '}
                {t(lang, 'rub.scale', { max: r.scale_max })} · {r.academy_name}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {academies.length > 0 ? (
        <section aria-label={t(lang, 'rub.create')}>
          <h2>{t(lang, 'rub.create')}</h2>
          <form action={createRubric} className="mas-form">
            <input type="hidden" name="idempotency_key" value={randomUUID()} />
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
              <input name="title" required maxLength={120} />
            </label>
            <label>
              {t(lang, 'curr.description')}
              <textarea name="description" maxLength={1000} rows={3} />
            </label>
            <label>
              {t(lang, 'rub.scaleMax')}
              <input name="scale_max" type="number" min={2} max={10} defaultValue={5} required />
            </label>
            <button type="submit">{t(lang, 'rub.submitCreate')}</button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
