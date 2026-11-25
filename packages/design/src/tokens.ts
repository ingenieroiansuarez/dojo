/**
 * Design tokens. Canonical source: 13_UX_UI/tokens.json (a test keeps this copy identical).
 * Never use colour alone for rank or status (flows_wireframes.md): pair it with text.
 */
export const TOKENS = {
  color: {
    dark: {
      bg: '#111820',
      surface: '#202B36',
      text: '#F2F4F7',
      muted: '#B3C0CF',
      accent: '#C6A568',
      info: '#7FA7DC',
    },
    light: {
      bg: '#F4F3EF',
      surface: '#FFFFFF',
      text: '#18212A',
      muted: '#4B5866',
      accent: '#765522',
      info: '#27578C',
    },
  },
  spacing: [4, 8, 12, 16, 24, 32, 48],
  radius: [4, 8, 12, 20],
  type: { family: 'system', body: 16, caption: 13, h1: 28, h2: 22 },
  touchTargetMin: 44,
  motion: { reduceMotion: true },
  beltColors: {
    white: '#EEEEEE',
    blue: '#2859A7',
    purple: '#8043A3',
    brown: '#81543B',
    black: '#171717',
  },
} as const;

export type Scheme = keyof typeof TOKENS.color;
export type Palette = { -readonly [K in keyof (typeof TOKENS.color)['dark']]: string };
export type Belt = keyof typeof TOKENS.beltColors;
export const BELTS = Object.keys(TOKENS.beltColors) as Belt[];
