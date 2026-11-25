import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = JSON.parse(readFileSync(new URL('../app.json', import.meta.url))).expo;
const eas = JSON.parse(readFileSync(new URL('../eas.json', import.meta.url)));

test('demo build is clearly marked as an unofficial concept (D07-01, ADR-009)', () => {
  assert.match(app.name, /concepto/i);
  assert.doesNotMatch(app.android.package, /mascentrodeportivo/i);
});

test('preview profile produces an internal APK (ACCEPTANCE_CRITERIA showcase)', () => {
  assert.equal(eas.build.preview.distribution, 'internal');
  assert.equal(eas.build.preview.android.buildType, 'apk');
});

test('each of the five tabs has a route file (D07-06)', async () => {
  const { existsSync } = await import('node:fs');
  for (const route of ['index', 'journey', 'library', 'community', 'profile'])
    assert.ok(existsSync(new URL(`../app/${route}.tsx`, import.meta.url)), route);
});
