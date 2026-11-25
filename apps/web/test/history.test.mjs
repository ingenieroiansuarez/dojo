import test from 'node:test';
import assert from 'node:assert/strict';
import { periodOf } from '../lib/history.ts';

test('the metrics period is 30, 90 or 365 days, anything else is all time', () => {
  assert.equal(periodOf('30'), 30);
  assert.equal(periodOf('365'), 365);
  for (const v of [undefined, '', '7', 'all', ['30', '90'], '30.5'])
    assert.equal(periodOf(v), null);
});
