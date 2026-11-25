import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRank, rankLabel, rankOptions } from '../lib/progress.ts';

const SCHEMES = [
  {
    scheme_code: 'bjj_adult',
    audience: 'adult',
    levels: [{ level_code: 'white', position: 1, max_stripes: 4 }],
  },
  {
    scheme_code: 'bjj_youth',
    audience: 'youth',
    levels: [{ level_code: 'grey', position: 2, max_stripes: 4 }],
  },
];

test('youth ranks are offered only for minors', () => {
  const adult = rankOptions('es', SCHEMES, false);
  assert.equal(adult.length, 5);
  assert.ok(adult.every((o) => o.value.startsWith('bjj_adult|')));
  const minor = rankOptions('es', SCHEMES, true);
  assert.equal(minor.length, 10);
  assert.ok(minor.some((o) => o.value === 'bjj_youth|grey|0'));
});

test('rank values round-trip and malformed ones are refused', () => {
  assert.deepEqual(parseRank('bjj_adult|blue|2'), {
    scheme_code: 'bjj_adult',
    level_code: 'blue',
    stripes: 2,
  });
  for (const bad of ['', 'bjj_adult|blue', 'bjj_adult|blue|x', 'BJJ|blue|1', 'a|b|1|2', 'x|y|100'])
    assert.equal(parseRank(bad), null, bad);
  assert.match(rankLabel('es', { scheme_code: 'bjj_adult', level_code: 'blue', stripes: 2 }), /2/);
});

test('only ranks above the current one are offered', () => {
  const white2 = { scheme_code: 'bjj_adult', level_code: 'white', stripes: 2 };
  assert.deepEqual(
    rankOptions('es', SCHEMES, false, white2).map((o) => o.value),
    ['bjj_adult|white|3', 'bjj_adult|white|4'],
  );
  // A minor on a youth belt can move to the adult scheme, but not down the youth one.
  const grey = { scheme_code: 'bjj_youth', level_code: 'grey', stripes: 0 };
  const minor = rankOptions('es', SCHEMES, true, grey).map((o) => o.value);
  assert.ok(minor.includes('bjj_adult|white|0'));
  assert.ok(minor.includes('bjj_youth|grey|1'));
  assert.ok(!minor.includes('bjj_youth|grey|0'));
});
