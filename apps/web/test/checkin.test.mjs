import test from 'node:test';
import assert from 'node:assert/strict';
import { checkinPhase, checkinUrl, codeFromHash, zonedToUtc } from '../lib/checkin.ts';

const CODE = 'B'.repeat(21) + '_-' + 'y'.repeat(20); // 43 base64url chars, like the API code

test('the check-in code goes in the fragment only', () => {
  const url = new URL(checkinUrl('https://demo.example', CODE));
  assert.equal(url.pathname, '/asistencia');
  assert.equal(url.search, '');
  assert.equal(url.hash, `#c=${CODE}`);
  assert.equal(codeFromHash(url.hash), CODE);
  assert.equal(codeFromHash('#c=short'), null);
  assert.equal(codeFromHash(`#t=${CODE}`), null);
  assert.throws(() => checkinUrl('https://demo.example', 'x'));
});

test('staff type the branch wall time, whatever the server time zone', () => {
  assert.equal(
    zonedToUtc('2026-11-25T19:00', 'America/Bogota')?.toISOString(),
    '2026-11-26T00:00:00.000Z',
  );
  assert.equal(zonedToUtc('2026-11-25T19:00', 'UTC')?.toISOString(), '2026-11-25T19:00:00.000Z');
  // Daylight saving: São Paulo has none now, Lisbon does (UTC+1 in July).
  assert.equal(
    zonedToUtc('2026-07-01T10:00', 'Europe/Lisbon')?.toISOString(),
    '2026-07-01T09:00:00.000Z',
  );
  assert.equal(zonedToUtc('2026-11-25 19:00', 'UTC'), null);
  assert.equal(zonedToUtc('2026-11-25T19:00', 'Not/AZone'), null);
});

test('check-in phase follows the window the API returns', () => {
  const s = {
    checkin_opens_at: '2026-11-25T18:30:00Z',
    ends_at: '2026-11-25T20:00:00Z',
    status: 'scheduled',
  };
  assert.equal(checkinPhase(s, Date.parse('2026-11-25T18:00:00Z')), 'not_yet');
  assert.equal(checkinPhase(s, Date.parse('2026-11-25T19:00:00Z')), 'open');
  assert.equal(checkinPhase(s, Date.parse('2026-11-25T20:00:00Z')), 'ended');
  assert.equal(
    checkinPhase({ ...s, status: 'cancelled' }, Date.parse('2026-11-25T19:00:00Z')),
    'cancelled',
  );
});
