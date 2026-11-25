const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { EVENT_CATALOG, EVENT_DELIVERY, isEventType } = require('../dist/index.js');

const canonical = JSON.parse(
  readFileSync(join(__dirname, '../../../07_API_CONTRACTS/event_catalog.json'), 'utf8'),
);

test('typed event catalog matches the canonical 07_API_CONTRACTS/event_catalog.json', () => {
  assert.equal(EVENT_DELIVERY, canonical.delivery);
  const fromCanonical = Object.fromEntries(
    canonical.events.map((e) => [
      e.type,
      { version: e.version, payload_required: e.payload_required },
    ]),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(EVENT_CATALOG)), fromCanonical);
});

test('isEventType only accepts catalogued events', () => {
  assert.ok(isEventType('affiliation.approved'));
  assert.equal(isEventType('affiliation.deleted'), false);
  assert.equal(isEventType('toString'), false);
});
