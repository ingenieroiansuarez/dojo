import { TOKENS, type Palette, type Scheme } from './tokens';

/** D07-05: light, dark, automatic (follows the device) and an optional per-academy theme. */
export type ThemeMode = 'light' | 'dark' | 'system';
export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

/** An academy may brand its accent per scheme. Only colours are configurable, never layout. */
export type AcademyTheme = { accent?: Partial<Record<Scheme, string>> };

const HEX = /^#[0-9A-Fa-f]{6}$/;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG 2.x contrast ratio between two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** Accent is used for text and focus rings, so it must reach AA for text (4.5:1). */
export const MIN_ACCENT_CONTRAST = 4.5;

export function isThemeMode(v: unknown): v is ThemeMode {
  return typeof v === 'string' && (THEME_MODES as readonly string[]).includes(v);
}

export type ResolvedTheme = {
  scheme: Scheme;
  palette: Palette;
  /** True when the academy accent was ignored because it failed contrast or was malformed. */
  academyAccentRejected: boolean;
};

export function resolveTheme(opts: {
  mode: ThemeMode;
  system?: Scheme | null;
  academy?: AcademyTheme;
}): ResolvedTheme {
  const scheme: Scheme = opts.mode === 'system' ? (opts.system ?? 'dark') : opts.mode;
  const base = TOKENS.color[scheme];
  const palette: Palette = { ...base };
  const candidate = opts.academy?.accent?.[scheme];
  let academyAccentRejected = false;
  if (candidate !== undefined) {
    const ok =
      HEX.test(candidate) &&
      contrast(candidate, base.bg) >= MIN_ACCENT_CONTRAST &&
      contrast(candidate, base.surface) >= MIN_ACCENT_CONTRAST;
    if (ok) palette.accent = candidate;
    else academyAccentRejected = true;
  }
  return { scheme, palette, academyAccentRejected };
}

/** CSS custom properties for a palette, e.g. for a web root element. */
export function cssVariables(palette: Palette): Record<string, string> {
  return Object.fromEntries(Object.entries(palette).map(([k, v]) => [`--mas-${k}`, v]));
}
