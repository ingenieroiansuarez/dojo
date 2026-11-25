import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { t, type Locale, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../../lib/api';
import { academyOptions, PLANNERS, STAFF, type CurriculumSummary } from '../../../lib/curricula';
import { requestLocale } from '../../../lib/locale';
import { sessionToken } from '../../../lib/session';
import { createCurriculum } from './actions';

export const dynamic = 'force-dynamic';

const status = (lang: Locale, s: string) => t(lang, `curr.status.${s}` as MessageKey);

function Item({ lang, c, tenantId }: { lang: Locale; c: CurriculumSummary; tenantId: string }) {
  return (
    <li>
      <a href={`/academia/curriculos/${c.curriculum_id}?t=${tenantId}`}>{c.title}</a> ·{' '}
      {status(lang, c.status)} · {t(lang, 'curr.units', { count: c.unit_count })}
      {c.academy_name ? ` · ${c.academy_name}` : null}
    </li>
  );
}

export default async function Curricula({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/curriculos');
  const lang = await requestLocale();
  const q = await searchParams;
  const result = typeof q.r === 'string' ? q.r : null;
  let tenants: {
    id: string;
    name: string;
    plan: boolean;
    items: CurriculumSummary[];
    academies: { value: string; label: string }[];
  }[];
  try {
    const contexts = (
      await api<{ items: { tenant_id: string; tenant_name: string; roles: string[] }[] }>(
        '/v1/me/contexts',
        { token },
      )
    ).items.filter((c) => c.roles.some((r) => STAFF.includes(r)));
    tenants = await Promise.all(
      contexts.map(async (c) => {
        const plan = c.roles.some((r) => PLANNERS.includes(r));
        const [items, branches] = await Promise.all([
          api<{ items: CurriculumSummary[] }>('/v1/curricula', {
            token,
            tenantId: c.tenant_id,
          }).then((r) => r.items),
          plan
            ? api<{ items: { academy_id: string; academy_name: string }[] }>('/v1/branches', {
                token,
                tenantId: c.tenant_id,
              }).then((r) => r.items)
            : Promise.resolve([]),
        ]);
        return {
          id: c.tenant_id,
          name: c.tenant_name,
          plan,
          items,
          academies: academyOptions(c.tenant_id, branches),
        };
      }),
    );
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/curriculos');
    throw e;
  }
  // Universal curricula are the same for every tenant: list them once.
  const first = tenants[0];
  const universal = first ? first.items.filter((c) => c.scope === 'universal') : [];
  const academies = tenants.flatMap((x) => x.academies);
  const sources = tenants.flatMap((x) =>
    x.items
      .filter((c) => c.status === 'published' && (c.scope === 'academy' || x === first))
      .map((c) => ({ value: c.curriculum_id, label: c.title })),
  );
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/clases">{t(lang, 'classes.title')}</a>
      </p>
      <h1>{t(lang, 'curr.title')}</h1>
      <p>{t(lang, 'curr.intro')}</p>
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}
      {tenants.length === 0 ? <p>{t(lang, 'invite.noStaff')}</p> : null}
      {first ? (
        <section aria-label={t(lang, 'curr.universal')}>
          <h2>{t(lang, 'curr.universal')}</h2>
          <p>{t(lang, 'curr.universalNote')}</p>
          {universal.length === 0 ? <p>{t(lang, 'curr.none')}</p> : null}
          <ul>
            {universal.map((c) => (
              <Item key={c.curriculum_id} lang={lang} c={c} tenantId={first.id} />
            ))}
          </ul>
        </section>
      ) : null}
      {tenants.map((x) => {
        const own = x.items.filter((c) => c.scope === 'academy');
        return (
          <section key={x.id} aria-label={x.name}>
            <h2>
              {t(lang, 'curr.own')} · {x.name}
            </h2>
            {own.length === 0 ? <p>{t(lang, 'curr.none')}</p> : null}
            <ul>
              {own.map((c) => (
                <Item key={c.curriculum_id} lang={lang} c={c} tenantId={x.id} />
              ))}
            </ul>
          </section>
        );
      })}
      {academies.length > 0 ? (
        <section aria-label={t(lang, 'curr.create')}>
          <h2>{t(lang, 'curr.create')}</h2>
          <form action={createCurriculum} className="mas-form">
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
              {t(lang, 'curr.basedOn')}
              <select name="based_on" defaultValue={sources[0]?.value ?? ''}>
                <option value="">{t(lang, 'curr.empty')}</option>
                {sources.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit">{t(lang, 'curr.submit')}</button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
