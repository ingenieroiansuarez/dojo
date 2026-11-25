import { t } from '@mas/design';
import { requestLocale } from '../../lib/locale';
import { sessionToken } from '../../lib/session';
import { JoinRequest } from './join-request';

export const dynamic = 'force-dynamic';

export default async function Join() {
  const lang = await requestLocale();
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <JoinRequest lang={lang} signedIn={Boolean(await sessionToken())} />
    </main>
  );
}
