import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Guards the design tokens the web shell consumes (13_UX_UI/tokens.json) against accidental edits
// that would break WCAG AA contrast for body text (target in flows_wireframes.md).
const tokens = JSON.parse(readFileSync(new URL('../../../13_UX_UI/tokens.json', import.meta.url)));
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

for (const mode of ['dark', 'light']) {
  test(`${mode} text and muted text meet AA (4.5:1) on bg and surface`, () => {
    const c = tokens.color[mode];
    for (const fg of [c.text, c.muted])
      for (const bg of [c.bg, c.surface]) assert.ok(contrast(fg, bg) >= 4.5, `${fg} on ${bg}`);
  });
}
