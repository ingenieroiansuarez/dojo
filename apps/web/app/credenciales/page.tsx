import { redirect } from 'next/navigation';
import { formatDate, t, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../lib/api';
import type { Credential } from '../../lib/credentials';
import { requestLocale } from '../../lib/locale';
import { rankLabel } from '../../lib/progress';
import { sessionToken } from '../../lib/session';

export const dynamic = 'force-dynamic';

const k = (key: string) => key as MessageKey;

/**
 * E01-03 (D02-14, D08-07): the holder's verifiable credentials, and their verified guardian's view
 * of a minor's. Each one downloads as a bundle that verifies without MAS.
 */
export default async function CredentialsPage() {
  const token = await sessionToken();
  if (!token) redirect('/entrar?next=/credenciales');
  const lang = await requestLocale();
  let items: Credential[];
  try {
    items = (await api<{ items: Credential[] }>('/v1/me/credentials', { token })).items;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/credenciales');
    throw e;
  }
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <h1>{t(lang, 'cred.title')}</h1>
      <p>{t(lang, 'cred.intro')}</p>
      <p>{t(lang, 'cred.demoNote')}</p>
      {items.length === 0 ? <p>{t(lang, 'cred.empty')}</p> : null}
      <ul>
        {items.map((c) => (
          <li key={c.credential_id}>
            <p>
              <strong>{rankLabel(lang, c)}</strong> · {c.academy_name} ·{' '}
              {t(lang, 'cred.issuedOn', { date: formatDate(new Date(c.issued_at), lang) })}
            </p>
            <p>
              {t(lang, 'cred.anchor.label')}: {t(lang, k(`cred.anchor.${c.anchor_status}`))}
            </p>
            <p>
              <a href={`/credenciales/${c.credential_id}/descargar`} download>
                {t(lang, 'cred.download')}
              </a>
            </p>
            <details>
              <summary>{t(lang, 'cred.technical')}</summary>
              <dl>
                <dt>{t(lang, 'cred.format')}</dt>
                <dd>W3C VC 2.0 · Data Integrity eddsa-jcs-2022</dd>
                <dt>{t(lang, 'cred.key')}</dt>
                <dd>
                  <code>{c.verification_method}</code>
                </dd>
                <dt>{t(lang, 'cred.digest')}</dt>
                <dd>
                  <code>{c.digest}</code>
                </dd>
              </dl>
            </details>
          </li>
        ))}
      </ul>
      <p>
        <a href="/verificar">{t(lang, 'cred.verifyLink')}</a>
      </p>
    </main>
  );
}
