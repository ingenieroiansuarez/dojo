import { randomUUID } from 'node:crypto';
import { notFound, redirect } from 'next/navigation';
import { t, type Locale, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../../../lib/api';
import { academyOptions, PLANNERS, type CurriculumDetail } from '../../../../lib/curricula';
import { requestLocale } from '../../../../lib/locale';
import { sessionToken } from '../../../../lib/session';
import { techniqueCatalog, type TechniqueOption } from '../../../../lib/techniques';
import { addUnit, createCurriculum, removeUnit, transitionCurriculum } from '../actions';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function TechniquePicker({ lang, catalog }: { lang: Locale; catalog: TechniqueOption[] }) {
  const families = [...new Set(catalog.map((x) => x.family))];
  return (
    <fieldset>
      <legend>{t(lang, 'curr.techniques')}</legend>
      <p>{t(lang, 'curr.techniquesHelp')}</p>
      {families.map((f) => (
        <details key={f}>
          <summary>{t(lang, `family.${f}` as MessageKey)}</summary>
          {catalog
            .filter((x) => x.family === f)
            .map((x) => (
              <label key={x.id} className="mas-check">
                <input type="checkbox" name="technique_refs" value={x.id} /> {x.title}
              </label>
            ))}
        </details>
      ))}
    </fieldset>
  );
}

export default async function CurriculumPage({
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
  if (!token) redirect('/entrar?next=/academia/curriculos');
  const lang = await requestLocale();
  let c: CurriculumDetail;
  let roles: string[];
  try {
    [c, roles] = await Promise.all([
      api<CurriculumDetail>(`/v1/curricula/${id}`, { token, tenantId }),
      api<{ items: { tenant_id: string; roles: string[] }[] }>('/v1/me/contexts', { token }).then(
        (r) => r.items.find((x) => x.tenant_id === tenantId)?.roles ?? [],
      ),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/curriculos');
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) notFound();
    throw e;
  }
  const planner = roles.some((r) => PLANNERS.includes(r));
  const own = c.scope === 'academy';
  const editable = planner && own && c.status === 'draft';
  const academies =
    planner && c.status === 'published'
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
  const result = typeof q.r === 'string' ? q.r : null;
  const hidden = (
    <>
      <input type="hidden" name="tenant_id" value={tenantId} />
      <input type="hidden" name="curriculum_id" value={c.curriculum_id} />
    </>
  );
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/curriculos">{t(lang, 'curr.back')}</a>
      </p>
      <h1>{c.title}</h1>
      <p>
        {t(lang, `curr.status.${c.status}` as MessageKey)} ·{' '}
        {own ? c.academy_name : t(lang, 'curr.universal')} · v{c.version}
        {c.based_on ? ` · ${t(lang, 'curr.basedOnLabel')}` : null}
      </p>
      {c.description ? <p>{c.description}</p> : null}
      {c.is_synthetic ? <p>{t(lang, 'curr.universalNote')}</p> : null}
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}

      <h2>{t(lang, 'curr.unitsTitle')}</h2>
      {c.units.length === 0 ? <p>{t(lang, 'curr.unitsEmpty')}</p> : null}
      <ol>
        {c.units.map((u) => (
          <li key={u.unit_id} value={u.position}>
            <strong>{u.title}</strong>
            {u.objectives ? <p>{u.objectives}</p> : null}
            {u.technique_refs.length > 0 ? (
              <ul>
                {u.technique_refs.map((ref) => (
                  <li key={ref}>{catalog.get(ref)?.title ?? ref}</li>
                ))}
              </ul>
            ) : null}
            {editable ? (
              <form action={removeUnit} className="mas-inline">
                {hidden}
                <input type="hidden" name="unit_id" value={u.unit_id} />
                <button type="submit">{t(lang, 'curr.remove')}</button>
              </form>
            ) : null}
          </li>
        ))}
      </ol>

      {editable ? (
        <section aria-label={t(lang, 'curr.addUnit')}>
          <h2>{t(lang, 'curr.addUnit')}</h2>
          <form action={addUnit} className="mas-form">
            {hidden}
            <input type="hidden" name="idempotency_key" value={randomUUID()} />
            <label>
              {t(lang, 'curr.unitTitle')}
              <input name="title" required maxLength={120} />
            </label>
            <label>
              {t(lang, 'curr.objectives')}
              <textarea name="objectives" maxLength={1000} rows={3} />
            </label>
            <TechniquePicker lang={lang} catalog={[...catalog.values()]} />
            <button type="submit">{t(lang, 'curr.unitSubmit')}</button>
          </form>
        </section>
      ) : null}

      {planner && own && c.status !== 'archived' ? (
        <section aria-label={t(lang, c.status === 'draft' ? 'curr.publish' : 'curr.archive')}>
          <form action={transitionCurriculum} className="mas-form">
            {hidden}
            <input type="hidden" name="version" value={c.version} />
            <input type="hidden" name="to" value={c.status === 'draft' ? 'publish' : 'archive'} />
            <p>{t(lang, c.status === 'draft' ? 'curr.publishHelp' : 'curr.archiveHelp')}</p>
            <button type="submit" disabled={c.status === 'draft' && c.units.length === 0}>
              {t(lang, c.status === 'draft' ? 'curr.publish' : 'curr.archive')}
            </button>
          </form>
        </section>
      ) : null}

      {academies.length > 0 ? (
        <section aria-label={t(lang, 'curr.copy')}>
          <h2>{t(lang, 'curr.copy')}</h2>
          <form action={createCurriculum} className="mas-form">
            <input type="hidden" name="idempotency_key" value={randomUUID()} />
            <input type="hidden" name="based_on" value={c.curriculum_id} />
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
                defaultValue={t(lang, 'curr.copyTitle', { title: c.title }).slice(0, 120)}
              />
            </label>
            <button type="submit">{t(lang, 'curr.submit')}</button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
