import { t, type Locale } from '@mas/design';
import type { JournalMedia } from '../../lib/journal';

/** Photos, voice notes and videos of one entry. `tenantId` asks as that academy's staff. */
export function MediaList({
  lang,
  media,
  tenantId,
  remove,
}: {
  lang: Locale;
  media: JournalMedia[];
  tenantId?: string;
  remove?: (form: FormData) => Promise<void>;
}) {
  if (media.length === 0) return null;
  const src = (m: JournalMedia) =>
    `/medios/${m.entry_id}/${m.media_id}${tenantId ? `?t=${tenantId}` : ''}`;
  return (
    <ul className="mas-media" aria-label={t(lang, 'jour.media')}>
      {media.map((m, i) => (
        <li key={m.media_id}>
          {m.kind === 'photo' ? (
            <img src={src(m)} alt={t(lang, 'jour.mediaPhoto', { n: i + 1 })} loading="lazy" />
          ) : m.kind === 'voice' ? (
            <audio controls preload="none" src={src(m)}>
              {t(lang, 'jour.mediaVoice', { n: i + 1 })}
            </audio>
          ) : (
            <video controls preload="metadata" src={src(m)}>
              {t(lang, 'jour.mediaVideo', { n: i + 1 })}
            </video>
          )}
          {remove ? (
            <form action={remove}>
              <input type="hidden" name="entry_id" value={m.entry_id} />
              <input type="hidden" name="media_id" value={m.media_id} />
              <button type="submit">{t(lang, 'jour.mediaRemove')}</button>
            </form>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
