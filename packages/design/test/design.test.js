const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const d = require('../dist/index.js');

const canonical = JSON.parse(
  readFileSync(join(__dirname, '../../../13_UX_UI/tokens.json'), 'utf8'),
);

test('tokens are identical to the canonical 13_UX_UI/tokens.json', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(d.TOKENS)), canonical);
});

test('every scheme meets AA for text and muted text, and the accent works as text', () => {
  for (const scheme of ['light', 'dark']) {
    const c = d.TOKENS.color[scheme];
    for (const fg of [c.text, c.muted, c.accent])
      for (const bg of [c.bg, c.surface])
        assert.ok(d.contrast(fg, bg) >= 4.5, `${scheme}: ${fg} on ${bg}`);
  }
});

test('system mode follows the device and defaults to dark when unknown', () => {
  assert.equal(d.resolveTheme({ mode: 'system', system: 'light' }).scheme, 'light');
  assert.equal(d.resolveTheme({ mode: 'system', system: null }).scheme, 'dark');
  assert.equal(d.resolveTheme({ mode: 'light', system: 'dark' }).scheme, 'light');
});

test('an academy accent is applied only when it keeps AA contrast', () => {
  const ok = d.resolveTheme({ mode: 'light', academy: { accent: { light: '#1F4E79' } } });
  assert.equal(ok.palette.accent, '#1F4E79');
  assert.equal(ok.academyAccentRejected, false);
  for (const bad of ['#FFE066', 'red', 'url(x)', '#12345']) {
    const r = d.resolveTheme({ mode: 'light', academy: { accent: { light: bad } } });
    assert.equal(r.palette.accent, d.TOKENS.color.light.accent, bad);
    assert.equal(r.academyAccentRejected, true, bad);
  }
  // Tokens are never mutated by a resolution.
  assert.equal(d.TOKENS.color.light.accent, canonical.color.light.accent);
});

test('css variables expose the palette', () => {
  assert.equal(d.cssVariables(d.TOKENS.color.dark)['--mas-bg'], '#111820');
});

test('all locales have exactly the Spanish keys and the same placeholders', () => {
  const keys = Object.keys(d.CATALOGS.es).sort();
  const ph = (s) => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const l of d.LOCALES) {
    assert.deepEqual(Object.keys(d.CATALOGS[l]).sort(), keys, l);
    for (const k of keys) {
      assert.ok(d.CATALOGS[l][k].trim().length > 0, `${l}:${k} empty`);
      assert.deepEqual(ph(d.CATALOGS[l][k]), ph(d.CATALOGS.es[k]), `${l}:${k}`);
    }
  }
});

test('translation interpolates and leaves unknown placeholders visible', () => {
  assert.equal(d.t('pt', 'home.greeting', { name: 'Ana' }), 'Olá, Ana');
  assert.equal(d.t('en', 'home.greeting'), 'Hi, {name}');
  assert.equal(d.t('es', 'belt.stripes', { count: 2 }), '2 grados');
});

test('locale negotiation honours q-values, device lists and falls back to Spanish', () => {
  assert.equal(d.negotiateLocale('fr-FR,pt-BR;q=0.8,en;q=0.9'), 'en');
  assert.equal(d.negotiateLocale('pt-BR'), 'pt');
  assert.equal(d.negotiateLocale(['de-DE', 'en-GB']), 'en');
  assert.equal(d.negotiateLocale('en;q=0,fr'), 'es');
  assert.equal(d.negotiateLocale(undefined), 'es');
  assert.equal(d.negotiateLocale('<script>'), 'es');
});

test('money formats from integer minor units using the currency decimals', () => {
  const norm = (s) => s.replace(/\s/g, ' ');
  assert.equal(norm(d.formatMoney({ amount_minor: 12345, currency: 'USD' }, 'en')), '$123.45');
  assert.match(norm(d.formatMoney({ amount_minor: 1500000, currency: 'COP' }, 'es')), /15\.000,00/);
  assert.equal(norm(d.formatMoney({ amount_minor: 500, currency: 'JPY' }, 'en')), '¥500');
  // Display locale never changes how minor units are read (es-CO would otherwise drop cents).
  assert.match(norm(d.formatMoney({ amount_minor: 1500050, currency: 'COP' }, 'es')), /15\.000,50/);
  assert.equal(d.minorUnitDigits('COP'), 2);
  assert.equal(d.minorUnitDigits('KWD'), 3);
  assert.throws(() => d.minorUnitDigits('usd'), RangeError);
  assert.throws(() => d.formatMoney({ amount_minor: 1.5, currency: 'USD' }, 'en'), RangeError);
});

test('dates format per locale in the pilot time zone', () => {
  const date = new Date('2026-11-25T03:00:00Z'); // 24 Nov in Bogotá
  assert.match(d.formatDate(date, 'en'), /Nov 24, 2026/);
  assert.match(d.formatDate(date, 'es'), /24/);
});

test('date-times show the branch local time', () => {
  const date = new Date('2026-11-26T00:30:00Z'); // 19:30 on 25 Nov in Bogotá
  assert.match(d.formatDateTime(date, 'en'), /Nov 25, 2026.*7:30/);
  assert.match(d.formatDateTime(date, 'en', 'UTC'), /Nov 26, 2026.*12:30/);
});

test('five tabs always; community is restricted for minors only', () => {
  const adult = d.tabsFor({ isMinor: false });
  assert.deepEqual(
    adult.map((x) => x.key),
    ['home', 'journey', 'library', 'community', 'profile'],
  );
  assert.ok(adult.every((x) => !x.restricted));
  const minor = d.tabsFor({ isMinor: true });
  assert.deepEqual(
    minor.filter((x) => x.restricted).map((x) => x.key),
    ['community'],
  );
  for (const tab of adult) assert.ok(d.CATALOGS.es[tab.label], tab.label);
});

test('workspace modules follow staff roles; app-only roles get none', () => {
  assert.deepEqual(d.workspaceFor(['student']), []);
  assert.deepEqual(d.workspaceFor(['guardian', 'alumni']), []);
  assert.deepEqual(d.workspaceFor(['reception']), ['dashboard', 'students', 'checkin', 'payments']);
  assert.ok(!d.workspaceFor(['instructor']).includes('finance'));
  assert.ok(d.workspaceFor(['owner']).includes('finance'));
  // Multiple roles combine without duplicates, in canonical order.
  const both = d.workspaceFor(['finance', 'reception']);
  assert.equal(new Set(both).size, both.length);
  assert.deepEqual(
    both,
    d.WORKSPACE_MODULES.filter((m) => both.includes(m)),
  );
  assert.deepEqual(d.workspaceFor(['superuser']), []);
  for (const m of d.WORKSPACE_MODULES) assert.ok(d.CATALOGS.es[`ws.${m}`], m);
});

test('demo views use only real roles and each has a label', () => {
  const { ROLES } = require('@mas/contracts');
  for (const v of d.DEMO_VIEWS) {
    assert.ok(
      v.roles.every((r) => ROLES.includes(r)),
      v.id,
    );
    assert.ok(d.CATALOGS.es[`view.${v.id}`], v.id);
  }
});

test('every belt colour has a text label (never colour alone)', () => {
  for (const b of d.BELTS) for (const l of d.LOCALES) assert.ok(d.CATALOGS[l][`belt.${b}`]);
});
