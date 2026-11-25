import { redirect } from 'next/navigation';
import { formatDate, t } from '@mas/design';
import { api, ApiError } from '../../../lib/api';
import { requestLocale } from '../../../lib/locale';
import { rankLabel, TEACHING, type Promotion } from '../../../lib/progress';
import { sessionToken } from '../../../lib/session';
import { DecisionForms } from '../alumnos/components';

export const dynamic = 'force-dynamic';

/** D03-18: proposals waiting for a master issuer, per tenant where the account teaches. */
export default async function PendingGraduations({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/graduaciones');
  const lang = await requestLocale();
  const q = await searchParams;
  const result = typeof q.r === 'string' ? q.r : null;
  let tenants: { id: string; name: string; isMaster: boolean; items: Promotion[] }[];
  try {
    const contexts = (
      await api<{ items: { tenant_id: string; tenant_name: string; roles: string[] }[] }>(
        '/v1/me/contexts',
        { token },
      )
    ).items.filter((c) => c.roles.some((r) => TEACHING.includes(r)));
    tenants = await Promise.all(
      contexts.map(async (c) => ({
        id: c.tenant_id,
        name: c.tenant_name,
        isMaster: c.roles.includes('master_issuer'),
        items: (
          await api<{ items: Promotion[] }>('/v1/promotions?status=proposed', {
            token,
            tenantId: c.tenant_id,
          })
        ).items,
      })),
    );
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/graduaciones');
    throw e;
  }
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/alumnos">{t(lang, 'prog.students')}</a>
      </p>
      <h1>{t(lang, 'prog.pending')}</h1>
      <p>{t(lang, 'prog.pendingIntro')}</p>
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}
      {tenants.length === 0 ? <p>{t(lang, 'invite.noStaff')}</p> : null}
      {tenants.map((x) => (
        <section key={x.id} aria-label={x.name}>
          <h2>{x.name}</h2>
          {x.items.length === 0 ? <p>{t(lang, 'prog.noPending')}</p> : null}
          <ul>
            {x.items.map((p) => (
              <li key={p.promotion_id}>
                <a href={`/academia/alumnos/${p.affiliation_id}?t=${x.id}`}>{p.display_name}</a> ·{' '}
                {rankLabel(lang, p)}
                {p.from
                  ? ` · ${t(lang, 'prog.from', { rank: rankLabel(lang, p.from) })}`
                  : null} · {formatDate(new Date(p.proposed_at), lang)}
                {x.isMaster ? (
                  <DecisionForms
                    lang={lang}
                    tenantId={x.id}
                    id={p.affiliation_id}
                    promotion={p}
                    back="pending"
                  />
                ) : null}
              </li>
            ))}
          </ul>
          {!x.isMaster && x.items.length > 0 ? <p>{t(lang, 'prog.notMaster')}</p> : null}
        </section>
      ))}
    </main>
  );
}
