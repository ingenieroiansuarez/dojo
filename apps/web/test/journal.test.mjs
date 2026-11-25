import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRounds, parseTags } from '../lib/journal.ts';

const form = (entries) => {
  const fd = new FormData();
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
};

test('round rows without minutes are skipped; unknown results and positions are dropped', () => {
  const rounds = parseRounds(
    form([
      ['minutes_1', '5'],
      ['partner_1', '  Ana  '],
      ['result_1', 'submitted_partner'],
      ['positions_1', 'pos-mount'],
      ['positions_1', 'pos-mount'],
      ['positions_1', 'mount'],
      ['minutes_2', ''],
      ['result_2', 'draw'],
      ['minutes_3', '6'],
      ['result_3', 'won'],
    ]),
  );
  assert.deepEqual(rounds, [
    {
      minutes: 5,
      partner_label: 'Ana',
      result: 'submitted_partner',
      positions: ['pos-mount'],
      notes: null,
    },
    { minutes: 6, partner_label: null, result: null, positions: [], notes: null },
  ]);
});

test('tags are trimmed, lower case, unique and at most ten', () => {
  assert.deepEqual(parseTags(' Guardia, guardia ,,Pases '), ['guardia', 'pases']);
  assert.equal(parseTags(Array.from({ length: 15 }, (_, i) => `t${i}`).join(',')).length, 10);
  assert.deepEqual(parseTags('x'.repeat(31)), []);
});
