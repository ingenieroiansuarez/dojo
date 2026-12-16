const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const vc = require('../dist');

const CLI = path.join(__dirname, '..', 'bin', 'verify.js');

function run(...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}

test('the CLI verifies an exported bundle offline and flags tampering', async () => {
  const signer = await vc.signerFromSeed(vc.generateSeed());
  const credential = await vc.createProof(
    {
      '@context': [vc.VC_V2_CONTEXT],
      type: ['VerifiableCredential', 'MartialRankCredential'],
      issuer: { id: signer.did },
      validFrom: '2026-12-01T00:00:00Z',
      credentialSubject: { id: 'urn:uuid:3f2c1d4e-5b6a-4789-8abc-def012345678', level: 'blue' },
    },
    signer,
    { created: '2026-12-01T00:00:00Z' },
  );
  const key = {
    verificationMethod: signer.verificationMethod,
    publicKeyMultibase: signer.publicKeyMultibase,
    activeFrom: '2026-01-01T00:00:00Z',
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'mas-vc-'));
  const bundle = {
    format: 'mas-credential-bundle/1',
    credential,
    issuerKeys: [key],
    instructions: {},
  };
  writeFileSync(path.join(dir, 'bundle.json'), JSON.stringify(bundle));
  writeFileSync(path.join(dir, 'keys.json'), JSON.stringify({ keys: [key] }));
  const tampered = structuredClone(credential);
  tampered.credentialSubject.level = 'black';
  writeFileSync(path.join(dir, 'tampered.json'), JSON.stringify(tampered));

  const ok = run(path.join(dir, 'bundle.json'));
  assert.equal(ok.code, 0);
  assert.equal(ok.out.status, 'VERIFIED');
  assert.equal(ok.out.keysSource, 'bundle');
  assert.match(ok.err, /came from the bundle/);

  const pinned = run(path.join(dir, 'bundle.json'), '--keys', path.join(dir, 'keys.json'));
  assert.equal(pinned.code, 0);

  const bad = run(path.join(dir, 'tampered.json'), '--keys', path.join(dir, 'keys.json'));
  assert.deepEqual([bad.code, bad.out.status], [1, 'INVALID']);

  const noKeys = run(path.join(dir, 'tampered.json'));
  assert.equal(noKeys.code, 1, 'tampering is caught even without keys');

  const unknown = run(path.join(dir, 'bundle.json'), '--keys-url', 'http://127.0.0.1:9/keys');
  assert.deepEqual([unknown.code, unknown.out.status], [2, 'UNKNOWN']);

  assert.equal(run().code, 64);
});

test('the CLI never trusts bundle registries next to pinned keys', async () => {
  const signer = await vc.signerFromSeed(vc.generateSeed());
  const credential = await vc.createProof(
    {
      '@context': [vc.VC_V2_CONTEXT],
      type: ['VerifiableCredential'],
      issuer: { id: signer.did },
      validFrom: '2026-12-01T00:00:00Z',
      credentialSubject: { id: 'urn:uuid:3f2c1d4e-5b6a-4789-8abc-def012345678' },
    },
    signer,
    { created: '2026-12-01T00:00:00Z' },
  );
  const key = {
    verificationMethod: signer.verificationMethod,
    publicKeyMultibase: signer.publicKeyMultibase,
    activeFrom: '2026-01-01T00:00:00Z',
  };
  const digest = await vc.credentialDigest(credential);
  const nonce = vc.newNonce();
  const root = await vc.merkleLeaf(nonce, digest);
  const contract = '0x' + '77'.repeat(20);
  // A made-up proof plus a registry of the holder's own choosing (unreachable RPC here).
  const bundle = {
    format: 'mas-credential-bundle/1',
    credential,
    issuerKeys: [key],
    anchor: {
      scheme: vc.ANCHOR_SCHEME,
      batchId: vc.newBatchId(),
      nonce,
      digest,
      path: [],
      root,
      chain: {
        network: 'eip155:31337',
        kind: 'local',
        contract,
        txHash: '0x' + 'ab'.repeat(32),
        blockNumber: 1,
      },
    },
    anchorRegistries: [
      { network: 'eip155:31337', kind: 'local', contract, rpcUrl: 'http://127.0.0.1:9' },
    ],
    instructions: {},
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'mas-vc-'));
  const file = path.join(dir, 'bundle.json');
  const keys = path.join(dir, 'keys.json');
  writeFileSync(file, JSON.stringify(bundle));
  writeFileSync(keys, JSON.stringify({ keys: [key] }));
  const pinned = run(file, '--keys', keys);
  assert.equal(pinned.code, 2);
  assert.deepEqual(pinned.out.reasons, ['anchor_registries_unavailable']);
  // With a pinned list that names the registry, the lookup is attempted (and fails: UNKNOWN).
  writeFileSync(keys, JSON.stringify({ keys: [key], anchorRegistries: bundle.anchorRegistries }));
  assert.deepEqual(run(file, '--keys', keys).out.reasons, ['anchor_lookup_unavailable']);
});
