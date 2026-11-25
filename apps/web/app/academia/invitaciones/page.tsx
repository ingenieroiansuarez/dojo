import { redirect } from 'next/navigation';
import { t } from '@mas/design';
import { logout } from '../../actions';
import { api, ApiError } from '../../../lib/api';
import { requestLocale } from '../../../lib/locale';
import { sessionToken } from '../../../lib/session';
import { InviteForm, type InviteTarget } from './invite-form';

const STAFF = ['owner', 'instructor', 'reception'];

export const dynamic = 'force-dynamic';

export default async function Invitations() {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/academia/invitaciones');
  const lang = await requestLocale();
  let targets: InviteTarget[];
  try {
    const contexts = await api<{
      items: { tenant_id: string; tenant_name: string; roles: string[] }[];
    }>('/v1/me/contexts', { token });
    const staff = contexts.items.filter((c) => c.roles.some((r) => STAFF.includes(r)));
    targets = (
      await Promise.all(
        staff.map(async (c) =>
          (
            await api<{ items: { academy_id: string; name: string }[] }>('/v1/academies', {
              token,
              tenantId: c.tenant_id,
            })
          ).items.map((a) => ({
            value: `${c.tenant_id}:${a.academy_id}`,
            label: `${a.name} · ${c.tenant_name}`,
          })),
        ),
      )
    ).flat();
  } catch (e) {
    // An expired session goes back to sign-in; anything else is shown.
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/invitaciones');
    throw e;
  }
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <h1>{t(lang, 'invite.title')}</h1>
      {targets.length === 0 ? (
        <p>{t(lang, 'invite.noStaff')}</p>
      ) : (
        <InviteForm lang={lang} targets={targets} />
      )}
      <form action={logout}>
        <button type="submit">{t(lang, 'auth.logout')}</button>
      </form>
    </main>
  );
}
