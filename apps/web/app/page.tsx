import { headers } from 'next/headers';
import {
  DEMO_VIEWS,
  LOCALES,
  THEME_MODES,
  TOKENS,
  isLocale,
  isThemeMode,
  negotiateLocale,
  t,
  tabsFor,
  workspaceFor,
  type Locale,
  type MessageKey,
  type ThemeMode,
} from '@mas/design';

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function Home({ searchParams }: { searchParams: Promise<Search> }) {
  const q = await searchParams;
  const rawLang = one(q.lang);
  const lang: Locale = isLocale(rawLang)
    ? rawLang
    : negotiateLocale((await headers()).get('accept-language'));
  const rawTheme = one(q.theme);
  const theme: ThemeMode = isThemeMode(rawTheme) ? rawTheme : 'system';
  // Unknown view ids fall back to the owner preview; this never grants anything (API decides).
  const view = DEMO_VIEWS.find((v) => v.id === one(q.view)) ?? DEMO_VIEWS[0];
  const modules = workspaceFor(view.roles);
  const tabs = tabsFor({ isMinor: view.isMinor });
  const href = (patch: Record<string, string>) =>
    '?' + new URLSearchParams({ lang, theme, view: view.id, ...patch }).toString();
  const s = TOKENS.spacing;

  return (
    <div
      className="mas-root"
      lang={lang}
      data-theme={theme === 'system' ? undefined : theme}
      style={{ padding: s[5] }}
    >
      <p
        role="note"
        style={{
          borderLeft: '3px solid var(--mas-accent)',
          paddingLeft: s[2],
          color: 'var(--mas-muted)',
        }}
      >
        {t(lang, 'app.demoBanner')}
      </p>
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: s[3], alignItems: 'center' }}>
        <h1 style={{ fontSize: TOKENS.type.h1, margin: 0 }}>
          {t(lang, 'app.name')} · {t(lang, 'ws.title')}
        </h1>
        <nav
          aria-label={t(lang, 'ctx.role')}
          style={{ display: 'flex', flexWrap: 'wrap', gap: s[1] }}
        >
          {DEMO_VIEWS.map((v) => (
            <a
              key={v.id}
              className="mas-chip"
              href={href({ view: v.id })}
              aria-current={v.id === view.id}
            >
              {t(lang, `view.${v.id}` as MessageKey)}
            </a>
          ))}
        </nav>
        <nav aria-label={t(lang, 'ctx.language')} style={{ display: 'flex', gap: s[1] }}>
          {LOCALES.map((l) => (
            <a
              key={l}
              className="mas-chip"
              href={href({ lang: l })}
              hrefLang={l}
              aria-current={l === lang}
            >
              {t(lang, `locale.${l}` as MessageKey)}
            </a>
          ))}
        </nav>
        <nav aria-label={t(lang, 'ctx.theme')} style={{ display: 'flex', gap: s[1] }}>
          {THEME_MODES.map((m) => (
            <a key={m} className="mas-chip" href={href({ theme: m })} aria-current={m === theme}>
              {t(lang, `theme.${m}` as MessageKey)}
            </a>
          ))}
        </nav>
      </header>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: s[5], marginTop: s[5] }}>
        <nav
          aria-label={t(lang, 'ws.title')}
          style={{
            minWidth: 220,
            background: 'var(--mas-surface)',
            borderRadius: TOKENS.radius[2],
            padding: s[3],
          }}
        >
          {modules.length === 0 ? (
            <p style={{ color: 'var(--mas-muted)' }}>{t(lang, 'ws.empty')}</p>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {modules.map((m) => (
                <li
                  key={m}
                  style={{
                    minHeight: TOKENS.touchTargetMin,
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  {t(lang, `ws.${m}` as MessageKey)}
                </li>
              ))}
            </ul>
          )}
        </nav>
        <main style={{ flex: 1, minWidth: 260 }}>
          <h2 style={{ fontSize: TOKENS.type.h2 }}>{t(lang, 'tab.home')}</h2>
          <p>{t(lang, 'home.placeholder')}</p>
          <p style={{ color: 'var(--mas-muted)', fontSize: TOKENS.type.caption }}>
            {t(lang, 'app.permissionsNote')}
          </p>
          <ul
            aria-label="App"
            style={{ display: 'flex', flexWrap: 'wrap', gap: s[1], listStyle: 'none', padding: 0 }}
          >
            {tabs.map((tab) => (
              <li key={tab.key} className="mas-chip">
                {t(lang, tab.label)}
              </li>
            ))}
          </ul>
          {tabs.some((tab) => tab.restricted) && (
            <p role="status" style={{ color: 'var(--mas-info)' }}>
              {t(lang, 'community.restricted')}
            </p>
          )}
        </main>
      </div>
    </div>
  );
}
