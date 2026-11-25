import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import {
  DEMO_VIEWS,
  negotiateLocale,
  resolveTheme,
  t as translate,
  type DemoViewId,
  type Locale,
  type MessageKey,
  type ResolvedTheme,
  type ThemeMode,
} from '@mas/design';

type Prefs = {
  locale: Locale;
  setLocale: (l: Locale) => void;
  mode: ThemeMode;
  setMode: (m: ThemeMode) => void;
  viewId: DemoViewId;
  setViewId: (v: DemoViewId) => void;
  view: (typeof DEMO_VIEWS)[number];
  theme: ResolvedTheme;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
};

const PrefsContext = createContext<Prefs | null>(null);

/** Device locale without extra native modules; the user can override it in Perfil. */
const deviceLocale = () => negotiateLocale([Intl.DateTimeFormat().resolvedOptions().locale]);

export function PrefsProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [locale, setLocale] = useState<Locale>(deviceLocale);
  const [mode, setMode] = useState<ThemeMode>('system');
  const [viewId, setViewId] = useState<DemoViewId>('student');
  const value = useMemo<Prefs>(() => {
    const view = DEMO_VIEWS.find((v) => v.id === viewId) ?? DEMO_VIEWS[0];
    return {
      locale,
      setLocale,
      mode,
      setMode,
      viewId,
      setViewId,
      view,
      theme: resolveTheme({
        mode,
        system: system === 'light' || system === 'dark' ? system : null,
      }),
      t: (key, params) => translate(locale, key, params),
    };
  }, [locale, mode, viewId, system]);
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): Prefs {
  const p = useContext(PrefsContext);
  if (!p) throw new Error('usePrefs must be used inside PrefsProvider');
  return p;
}
