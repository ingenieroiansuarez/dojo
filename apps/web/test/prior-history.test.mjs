import test from 'node:test';
import assert from 'node:assert/strict';
import { attestationsOffered, evidenceUpload, parseClaim } from '../lib/prior-history.ts';

const form = (entries) => {
  const fd = new FormData();
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
};

test('a rank claim reads the rank picker and drops empty optional fields', () => {
  const body = parseClaim(
    form([
      ['rank', 'bjj_adult|blue|2'],
      ['awarded_on', '2019-06-15'],
      ['academy_label', '  Club  '],
      ['master_label', ''],
      ['country_code', 'co'],
    ]),
    'rank',
  );
  assert.deepEqual(body.rank, { scheme_code: 'bjj_adult', level_code: 'blue', stripes: 2 });
  assert.equal(body.academy_label, 'Club');
  assert.equal(body.master_label, undefined);
  assert.equal(body.country_code, 'CO');
  assert.equal(body.started_on, undefined);
  assert.equal(parseClaim(form([['rank', 'blue']]), 'rank').rank, undefined);
});

test('a training claim carries its period only', () => {
  const body = parseClaim(
    form([
      ['started_on', '2016-01-10'],
      ['ended_on', ''],
      ['academy_label', 'Club'],
      ['country_code', 'Colombia'],
    ]),
    'training',
  );
  assert.equal(body.started_on, '2016-01-10');
  assert.equal(body.ended_on, undefined);
  assert.equal(body.country_code, undefined);
  assert.equal(body.rank, undefined);
});

test('documents: certificate photos and PDFs up to 5 MB', () => {
  assert.deepEqual(evidenceUpload({ type: 'application/pdf', size: 10 }), {
    contentType: 'application/pdf',
  });
  assert.deepEqual(evidenceUpload({ type: 'image/svg+xml', size: 10 }), { error: 'type' });
  assert.deepEqual(evidenceUpload({ type: 'image/jpeg', size: 0 }), { error: 'empty' });
  assert.deepEqual(evidenceUpload({ type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }), {
    error: 'size',
  });
});

test('each role is offered only what the API allows', () => {
  const claim = (over = {}) => ({ kind: 'rank', evidence: [], attestations: [], ...over });
  const ev = [{ evidence_id: 'x' }];
  const att = (kind, current = true) => ({ kind, current });
  assert.deepEqual(attestationsOffered(['owner'], claim({ evidence: ev })), ['testimony']);
  assert.deepEqual(attestationsOffered(['instructor'], claim()), ['testimony']);
  assert.deepEqual(attestationsOffered(['instructor'], claim({ evidence: ev })), [
    'testimony',
    'verification',
  ]);
  assert.deepEqual(
    attestationsOffered(
      ['instructor', 'master_issuer'],
      claim({ evidence: ev, attestations: [att('testimony'), att('verification')] }),
    ),
    ['certification'],
  );
  // A verification of an earlier version does not open certification; training is never certified.
  assert.deepEqual(
    attestationsOffered(
      ['master_issuer'],
      claim({ evidence: ev, attestations: [att('verification', false)] }),
    ),
    ['testimony', 'verification'],
  );
  assert.deepEqual(
    attestationsOffered(
      ['master_issuer'],
      claim({ kind: 'training', evidence: ev, attestations: [att('verification')] }),
    ),
    ['testimony'],
  );
  assert.deepEqual(attestationsOffered(['student'], claim({ evidence: ev })), []);
});
