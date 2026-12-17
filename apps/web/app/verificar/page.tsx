import { t } from '@mas/design';
import { api } from '../../lib/api';
import type { IssuerKeys } from '../../lib/credentials';
import { requestLocale } from '../../lib/locale';
import { Verifier } from './verifier';

export const dynamic = 'force-dynamic';

/**
 * E01-03 (D02-14): public verifier, no session needed. The issuer key history and anchor
 * registries are fetched here on the server; the credential itself is checked in the browser and
 * never leaves the device. The anchor root is read by the browser from the registry's public RPC
 * (E01-04), so only the random batch id goes out, never the credential.
 */
export default async function VerifyPage() {
  const lang = await requestLocale();
  // Key service unreachable: the verifier answers UNKNOWN, never VERIFIED.
  const keys = await api<IssuerKeys>('/v1/credential-issuer/keys').catch(() => null);
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <h1>{t(lang, 'verify.title')}</h1>
      <p>{t(lang, 'verify.intro')}</p>
      {keys === null ? <p role="alert">{t(lang, 'verify.keysDown')}</p> : null}
      <Verifier lang={lang} keys={keys?.keys ?? null} registries={keys?.anchorRegistries ?? null} />
      <p>{t(lang, 'verify.offline')}</p>
    </main>
  );
}
