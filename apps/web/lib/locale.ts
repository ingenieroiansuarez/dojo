import { headers } from 'next/headers';
import { negotiateLocale, type Locale } from '@mas/design';

export async function requestLocale(): Promise<Locale> {
  return negotiateLocale((await headers()).get('accept-language'));
}
