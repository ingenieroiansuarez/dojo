// W3C Data Integrity EdDSA Cryptosuites v1.0, Appendix B.3 (eddsa-jcs-2022 representation).
const test = require('node:test');
const assert = require('node:assert/strict');
const vc = require('../dist');

const PUBLIC = 'z6MkrJVnaZkeFzdQyMZu1cgjg7k1pZZ6pvBQ7XJPt4swbTQ2';
const DOCUMENT = {
  '@context': [
    'https://www.w3.org/ns/credentials/v2',
    'https://www.w3.org/ns/credentials/examples/v2',
  ],
  id: 'urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33',
  type: ['VerifiableCredential', 'AlumniCredential'],
  name: 'Alumni Credential',
  description: 'A minimum viable example of an Alumni Credential.',
  issuer: 'https://vc.example/issuers/5678',
  validFrom: '2023-01-01T00:00:00Z',
  credentialSubject: { id: 'did:example:abcdefgh', alumniOf: 'The School of Examples' },
};
const CREATED = '2023-02-24T23:36:38Z';
const PROOF_VALUE =
  'z2HnFSSPPBzR36zdDgK8PbEHeXbR56YF24jwMpt3R1eHXQzJDMWS93FCzpvJpwTWd3GAVFuUfjoJdcnTMuVor51aX';

// The spec's secret key is deliberately not in the repository (secret scanners flag it, and a
// signing test does not need it): the official proof is verified here, and signing is checked by
// round trip with fresh keys. Ed25519 is deterministic, so a matching hashData plus a verifying
// official signature pins the algorithm.
test('the published public key resolves as a did:key verification method', () => {
  assert.equal(vc.publicKeyFromDidKeyVm(`did:key:${PUBLIC}#${PUBLIC}`), PUBLIC);
  assert.equal(vc.publicKeyToMultibase(vc.publicKeyFromMultibase(PUBLIC)), PUBLIC);
  assert.equal(vc.publicKeyFromDidKeyVm(`did:key:${PUBLIC}#other`), null);
});

test('hashes of the canonical document and proof configuration match the spec', async () => {
  const docHash = vc.toHex(await vc.sha256(vc.canonicalBytes(DOCUMENT)));
  assert.equal(docHash, '59b7cb6251b8991add1ce0bc83107e3db9dbbab5bd2c28f687db1a03abc92f19');
  const proofConfig = {
    type: 'DataIntegrityProof',
    cryptosuite: 'eddsa-jcs-2022',
    created: CREATED,
    verificationMethod: `did:key:${PUBLIC}#${PUBLIC}`,
    proofPurpose: 'assertionMethod',
    '@context': DOCUMENT['@context'],
  };
  const proofHash = vc.toHex(await vc.sha256(vc.canonicalBytes(proofConfig)));
  assert.equal(proofHash, '66ab154f5c2890a140cb8388a22a160454f80575f6eae09e5a097cabe539a1db');
});

test('the official proof value verifies against the spec document', async () => {
  const proof = {
    type: 'DataIntegrityProof',
    cryptosuite: 'eddsa-jcs-2022',
    created: CREATED,
    verificationMethod: `did:key:${PUBLIC}#${PUBLIC}`,
    proofPurpose: 'assertionMethod',
    '@context': DOCUMENT['@context'],
    proofValue: PROOF_VALUE,
  };
  assert.equal(
    vc.toHex(vc.multibaseDecode(PROOF_VALUE)),
    '407cd12654b33d718ecbb99179a1506daaa849450bf3fc523cce3e1c96f8b80351da3f253d725c6f00b07c9e5448d50b3ef78012b9ab54255116d069c6dd2808',
  );
  assert.deepEqual((await vc.verifyProof({ ...DOCUMENT, proof }, PUBLIC)).ok, true);
});

test('createProof with a fresh key yields a proof shaped like the spec, deterministic per key', async () => {
  const seed = vc.generateSeed();
  const signer = await vc.signerFromSeed(seed);
  assert.equal(vc.seedFromSecretMultibase(vc.seedToSecretMultibase(seed)).length, 32);
  assert.equal(
    (await vc.signerFromSecretMultibase(vc.seedToSecretMultibase(seed))).did,
    signer.did,
  );
  const a = await vc.createProof(DOCUMENT, signer, { created: CREATED });
  const b = await vc.createProof(DOCUMENT, signer, { created: CREATED });
  assert.equal(a.proof.proofValue, b.proof.proofValue, 'Ed25519 is deterministic');
  assert.deepEqual(Object.keys(a.proof).sort(), [
    '@context',
    'created',
    'cryptosuite',
    'proofPurpose',
    'proofValue',
    'type',
    'verificationMethod',
  ]);
  assert.equal(DOCUMENT.proof, undefined, 'input is not modified');
  assert.equal((await vc.verifyProof(a, signer.publicKeyMultibase)).ok, true);
});

test('verifyProof accepts the spec credential and rejects any change', async () => {
  const signed = {
    ...DOCUMENT,
    proof: {
      type: 'DataIntegrityProof',
      cryptosuite: 'eddsa-jcs-2022',
      created: CREATED,
      verificationMethod: `did:key:${PUBLIC}#${PUBLIC}`,
      proofPurpose: 'assertionMethod',
      '@context': DOCUMENT['@context'],
      proofValue: PROOF_VALUE,
    },
  };
  assert.deepEqual((await vc.verifyProof(signed, PUBLIC)).ok, true);

  const tampered = structuredClone(signed);
  tampered.credentialSubject.alumniOf = 'Another School';
  assert.equal((await vc.verifyProof(tampered, PUBLIC)).reason, 'signature_invalid');

  const reordered = {
    ...signed,
    credentialSubject: { alumniOf: 'The School of Examples', id: 'did:example:abcdefgh' },
  };
  assert.equal(
    (await vc.verifyProof(reordered, PUBLIC)).ok,
    true,
    'key order does not matter (JCS)',
  );

  const backdated = structuredClone(signed);
  backdated.proof.created = '2020-01-01T00:00:00Z';
  assert.equal((await vc.verifyProof(backdated, PUBLIC)).reason, 'signature_invalid');

  const wrongContext = structuredClone(signed);
  wrongContext.proof['@context'] = ['https://example.org/other'];
  assert.equal((await vc.verifyProof(wrongContext, PUBLIC)).reason, 'proof_context_mismatch');

  const other = await vc.signerFromSeed(vc.generateSeed());
  assert.equal(
    (await vc.verifyProof(signed, other.publicKeyMultibase)).reason,
    'signature_invalid',
  );
});
