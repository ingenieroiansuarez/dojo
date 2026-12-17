import test from 'node:test';
import assert from 'node:assert/strict';
import { bundleKeysDiffer, MAX_INPUT_BYTES, parseInput, subjectFacts } from '../lib/credentials.ts';

const key = (vm, pk) => ({
  verificationMethod: vm,
  publicKeyMultibase: pk,
  activeFrom: '2026-01-01T00:00:00Z',
});

test('parseInput reads a bare credential or a bundle, keeping the bundle keys apart', () => {
  assert.deepEqual(parseInput('  '), { ok: false, error: 'empty' });
  assert.deepEqual(parseInput('{nope'), { ok: false, error: 'not_json' });
  assert.deepEqual(parseInput(`"${'x'.repeat(MAX_INPUT_BYTES)}"`), { ok: false, error: 'too_big' });
  assert.deepEqual(parseInput('{"type":["VerifiableCredential"]}'), {
    ok: true,
    credential: { type: ['VerifiableCredential'] },
    bundleKeys: null,
    anchor: undefined,
  });
  const bundle = {
    format: 'mas-credential-bundle/1',
    credential: { id: 'urn:uuid:1' },
    issuerKeys: [key('a', 'b')],
    anchor: { scheme: 'mas-merkle-sha256/1' },
  };
  assert.deepEqual(parseInput(JSON.stringify(bundle)), {
    ok: true,
    credential: { id: 'urn:uuid:1' },
    bundleKeys: [key('a', 'b')],
    anchor: { scheme: 'mas-merkle-sha256/1' },
  });
});

test('bundleKeysDiffer flags keys the issuer does not publish', () => {
  const published = [key('vm1', 'pk1'), key('vm0', 'pk0')];
  assert.equal(bundleKeysDiffer([key('vm1', 'pk1')], published), false);
  assert.equal(bundleKeysDiffer([key('vm1', 'pkX')], published), true);
  assert.equal(bundleKeysDiffer(null, published), false);
  assert.equal(bundleKeysDiffer([key('vm9', 'pk9')], null), false);
});

test('subjectFacts reads rank facts and ignores anything else', () => {
  const credential = {
    credentialSubject: {
      id: 'urn:uuid:x',
      discipline: 'bjj',
      rankScheme: 'bjj_adult',
      rank: 'blue',
      stripes: 1,
      awardedOn: '2026-12-01',
      awardedBy: { type: 'Academy', name: 'Academia Demo' },
    },
  };
  assert.deepEqual(subjectFacts(credential), {
    discipline: 'bjj',
    scheme_code: 'bjj_adult',
    level_code: 'blue',
    stripes: 1,
    awardedOn: '2026-12-01',
    academy: 'Academia Demo',
  });
  assert.equal(subjectFacts({ credentialSubject: { rank: 'blue' } }), null);
  assert.equal(subjectFacts(null), null);
});
