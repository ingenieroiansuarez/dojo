const test = require('node:test');
const assert = require('node:assert/strict');
const vc = require('../dist');

async function issue(overrides = {}, created = '2026-12-01T10:00:00Z') {
  const signer = await vc.signerFromSeed(vc.generateSeed());
  const doc = {
    '@context': [vc.VC_V2_CONTEXT],
    id: 'urn:uuid:0b8a7f0e-6f7b-4c49-9b1f-2a3b4c5d6e7f',
    type: ['VerifiableCredential', 'MartialRankCredential'],
    issuer: { id: signer.did, name: 'MAS (demo)' },
    validFrom: created,
    credentialSubject: { id: 'urn:uuid:11111111-2222-4333-8444-555555555555', level: 'blue' },
    ...overrides,
  };
  const signed = await vc.createProof(doc, signer, { created });
  const key = {
    verificationMethod: signer.verificationMethod,
    publicKeyMultibase: signer.publicKeyMultibase,
    activeFrom: '2026-01-01T00:00:00Z',
    retiredAt: null,
    environment: 'demo',
  };
  return { signer, signed, key };
}

const now = new Date('2026-12-15T00:00:00Z');

test('a credential signed by a trusted active key is VERIFIED', async () => {
  const { signed, key } = await issue();
  const r = await vc.verifyCredential(signed, { trustedKeys: [key], now });
  assert.equal(r.status, 'VERIFIED');
  assert.deepEqual(r.reasons, []);
  assert.equal(r.environment, 'demo');
  assert.equal(r.checks.anchor, 'not_anchored');
});

test('tampering is INVALID even when the key list is unavailable', async () => {
  const { signed, key } = await issue();
  const t = structuredClone(signed);
  t.credentialSubject.level = 'black';
  assert.equal((await vc.verifyCredential(t, { trustedKeys: [key], now })).status, 'INVALID');
  const offline = await vc.verifyCredential(t, { trustedKeys: null, now });
  assert.equal(offline.status, 'INVALID');
  assert.deepEqual(offline.reasons, ['signature_invalid']);
});

test('without the issuer key list a valid signature is only UNKNOWN', async () => {
  const { signed } = await issue();
  const r = await vc.verifyCredential(signed, { trustedKeys: null, now });
  assert.equal(r.status, 'UNKNOWN');
  assert.equal(r.checks.signature, 'ok');
  assert.deepEqual(r.reasons, ['issuer_keys_unavailable']);
});

test('a self-made key that the issuer never published is UNKNOWN, not VERIFIED', async () => {
  const { key } = await issue();
  const forged = await issue();
  const r = await vc.verifyCredential(forged.signed, { trustedKeys: [key], now });
  assert.equal(r.status, 'UNKNOWN');
  assert.deepEqual(r.reasons, ['issuer_key_unknown']);
});

test('a proof made outside the key active window is INVALID', async () => {
  const { signed, key } = await issue();
  const retired = { ...key, retiredAt: '2026-11-30T00:00:00Z' };
  const r = await vc.verifyCredential(signed, { trustedKeys: [retired], now });
  assert.equal(r.status, 'INVALID');
  assert.deepEqual(r.reasons, ['issuer_key_not_active_at_issuance']);
  const early = { ...key, activeFrom: '2026-12-02T00:00:00Z' };
  assert.equal(
    (await vc.verifyCredential(signed, { trustedKeys: [early], now })).status,
    'INVALID',
  );
  // Retiring a key later does not invalidate what it signed while active.
  const laterRetired = { ...key, retiredAt: '2026-12-10T00:00:00Z' };
  assert.equal(
    (await vc.verifyCredential(signed, { trustedKeys: [laterRetired], now })).status,
    'VERIFIED',
  );
});

test('validity window and declared status are enforced', async () => {
  const future = await issue({}, '2027-01-01T00:00:00Z');
  const r = await vc.verifyCredential(future.signed, { trustedKeys: [future.key], now });
  assert.deepEqual([r.status, r.reasons], ['INVALID', ['not_yet_valid']]);

  const expired = await issue({ validUntil: '2026-12-10T00:00:00Z' });
  const e = await vc.verifyCredential(expired.signed, { trustedKeys: [expired.key], now });
  assert.deepEqual([e.status, e.reasons], ['INVALID', ['expired']]);

  const withStatus = await issue({
    credentialStatus: { id: 'https://status.example/1#5', type: 'BitstringStatusListEntry' },
  });
  const s = await vc.verifyCredential(withStatus.signed, { trustedKeys: [withStatus.key], now });
  assert.deepEqual([s.status, s.reasons], ['UNKNOWN', ['status_unchecked']]);
});

test('malformed documents are INVALID with a reason', async () => {
  const { signed, key } = await issue();
  const cases = [
    [null, 'document_not_object'],
    [{ ...signed, '@context': ['https://example.org'] }, 'context_invalid'],
    [{ ...signed, type: ['Other'] }, 'type_invalid'],
    [{ ...signed, proof: undefined }, 'proof_missing'],
    [{ ...signed, issuer: 'did:key:z6MkOther' }, 'verification_method_not_issuer'],
    [{ ...signed, proof: { ...signed.proof, proofValue: 'zzz0' } }, 'proof_value_malformed'],
    [
      { ...signed, proof: { ...signed.proof, cryptosuite: 'ecdsa-rdfc-2019' } },
      'proof_type_unsupported',
    ],
  ];
  for (const [doc, reason] of cases) {
    const r = await vc.verifyCredential(doc, { trustedKeys: [key], now });
    assert.equal(r.status, 'INVALID', reason);
    assert.ok(r.reasons.includes(reason), `${reason}: ${r.reasons}`);
  }
});

test('timestamps that are not real instants never skip a window check', async () => {
  // A signed proof created on "month 99" with a retired key must not come out VERIFIED.
  const bogus = await issue({}, '2026-99-99T00:00:00Z');
  const retired = { ...bogus.key, retiredAt: '2026-06-01T00:00:00Z' };
  const r = await vc.verifyCredential(bogus.signed, { trustedKeys: [retired], now });
  assert.equal(r.status, 'INVALID');

  const badUntil = await issue({ validUntil: '2026-02-30T00:00:00Z' });
  const u = await vc.verifyCredential(badUntil.signed, { trustedKeys: [badUntil.key], now });
  assert.deepEqual([u.status, u.reasons], ['INVALID', ['valid_until_invalid']]);

  const good = await issue();
  for (const key of [
    { ...good.key, activeFrom: '2026-13-01T00:00:00Z' },
    { ...good.key, retiredAt: 'not a date' },
  ]) {
    const k = await vc.verifyCredential(good.signed, { trustedKeys: [key], now });
    assert.deepEqual([k.status, k.reasons], ['UNKNOWN', ['issuer_key_unknown']]);
  }
  // Leap day is a real instant.
  const leap = await issue({}, '2024-02-29T12:00:00Z');
  const l = await vc.verifyCredential(leap.signed, {
    trustedKeys: [{ ...leap.key, activeFrom: '2024-01-01T00:00:00Z' }],
    now,
  });
  assert.equal(l.status, 'VERIFIED');
});
