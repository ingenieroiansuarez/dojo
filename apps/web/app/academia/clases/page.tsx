import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { formatDateTime, t } from '@mas/design';
import { api, ApiError } from '../../../lib/api';
import { checkinPhase } from '../../../lib/checkin';
import { requestLocale } from '../../../lib/locale';
import { sessionToken } from '../../../lib/session';
import { CreateClassForm, type BranchOption } from './create-form';

export const dynamic = 'force-dynamic';

const STAFF = ['owner', 'instructor', 'reception'];
const PLANNERS = ['owner', 'instructor'];

export interface SessionSummary {
  session_id: string;
  academy_name: string;
  branch_name: string;
  timezone: string;
  modality: 'gi' | 'nogi';
  title: string;
  starts_at: string;
  ends_at: string;
  checkin_opens_at: string;
  capacity: number;
  seats_taken: number;
  status: string;
  academy_id: string;
  plan: {
    curriculum_id: string;
    curriculum_title: string;
    unit_id: string;
    unit_position: number;
    unit_title: string;
    objectives: string | null;
    technique_refs: string[];
  } | null;
}

export default async function Classes() {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/clases');
  const lang = await requestLocale();
  let tenants: { id: string; name: string; plan: boolean; sessions: SessionSummary[] }[];
  let branches: BranchOption[];
  try {
    const contexts = (
      await api<{ items: { tenant_id: string; tenant_name: string; roles: string[] }[] }>(
        '/v1/me/contexts',
        { token },
      )
    ).items.filter((c) => c.roles.some((r) => STAFF.includes(r)));
    tenants = await Promise.all(
      contexts.map(async (c) => ({
        id: c.tenant_id,
        name: c.tenant_name,
        plan: c.roles.some((r) => PLANNERS.includes(r)),
        sessions: (
          await api<{ items: SessionSummary[] }>('/v1/sessions', { token, tenantId: c.tenant_id })
        ).items,
      })),
    );
    branches = (
      await Promise.all(
        tenants
          .filter((x) => x.plan)
          .map(async (x) =>
            (
              await api<{
                items: {
                  branch_id: string;
                  academy_name: string;
                  name: string;
                  timezone: string;
                }[];
              }>('/v1/branches', { token, tenantId: x.id })
            ).items.map((b) => ({
              value: `${x.id}|${b.branch_id}|${b.timezone}`,
              label: `${b.academy_name} · ${b.name} (${b.timezone})`,
            })),
          ),
      )
    ).flat();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/clases');
    throw e;
  }
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <h1>{t(lang, 'classes.title')}</h1>
      {tenants.length === 0 ? <p>{t(lang, 'invite.noStaff')}</p> : null}
      {tenants.map((x) => (
        <section key={x.id} aria-label={x.name}>
          <h2>{x.name}</h2>
          {x.sessions.length === 0 ? <p>{t(lang, 'classes.none')}</p> : null}
          <ul>
            {x.sessions.map((s) => (
              <li key={s.session_id}>
                <a href={`/academia/clases/${s.session_id}?t=${x.id}`}>
                  {s.title} ·{' '}
                  {t(lang, s.modality === 'nogi' ? 'jour.modality.nogi' : 'jour.modality.gi')} ·{' '}
                  {formatDateTime(new Date(s.starts_at), lang, s.timezone)}
                </a>{' '}
                · {s.academy_name} · {s.branch_name} ·{' '}
                {t(lang, 'classes.seats', { taken: s.seats_taken, capacity: s.capacity })}
                {checkinPhase(s) === 'open' ? <strong> · {t(lang, 'classes.open')}</strong> : null}
                {s.status === 'cancelled' ? ` · ${t(lang, 'classes.cancelled')}` : null}
                {s.plan ? ` · ${s.plan.unit_title}` : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {branches.length > 0 ? (
        <section aria-label={t(lang, 'classes.create')}>
          <h2>{t(lang, 'classes.create')}</h2>
          <CreateClassForm lang={lang} branches={branches} idempotencyKey={randomUUID()} />
        </section>
      ) : null}
      <p>
        <a href="/academia/curriculos">{t(lang, 'classes.curricula')}</a> ·{' '}
        <a href="/empezar">{t(lang, 'start.title')}</a>
      </p>
    </main>
  );
}
