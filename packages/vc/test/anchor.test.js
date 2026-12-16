const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const vc = require('../dist');

// Independent reference implementation with node:crypto, so the tree is not checked against itself.
const h = (domain, ...hex) =>
  createHash('sha256')
    .update(Buffer.concat([Buffer.from([domain]), ...hex.map((x) => Buffer.from(x, 'hex'))]))
    .digest('hex');
const leafRef = (nonce, digest) => h(0x00, nonce, digest);
const nodeRef = (l, r) => h(0x01, l, r);

const hex = (byte) => byte.toString(16).padStart(2, '0').repeat(32);
const leaves = (n) => Array.from({ length: n }, (_, i) => leafRef(hex(i + 1), hex(200 - i)));

test('leaf hash uses a leaf domain separator', async () => {
  assert.equal(await vc.merkleLeaf(hex(1), hex(2)), leafRef(hex(1), hex(2)));
  assert.notEqual(await vc.merkleLeaf(hex(1), hex(2)), nodeRef(hex(1), hex(2)));
});

test('single leaf: the root is the leaf and the path is empty', async () => {
  const [l] = leaves(1);
  const { root, paths } = await vc.buildMerkleTree([l]);
  assert.equal(root, l);
  assert.deepEqual(paths, [[]]);
});

test('roots match a reference computation for 2, 3, 4 and 5 leaves', async () => {
  const [a, b, c, d, e] = leaves(5);
  const cases = [
    [[a, b], nodeRef(a, b)],
    [[a, b, c], nodeRef(nodeRef(a, b), c)],
    [[a, b, c, d], nodeRef(nodeRef(a, b), nodeRef(c, d))],
    [[a, b, c, d, e], nodeRef(nodeRef(nodeRef(a, b), nodeRef(c, d)), e)],
  ];
  for (const [input, expected] of cases) {
    assert.equal((await vc.buildMerkleTree(input)).root, expected, `${input.length} leaves`);
  }
});

test('every path leads back to the root, for many batch sizes', async () => {
  for (const n of [1, 2, 3, 7, 10, 33, 100]) {
    const nonces = Array.from({ length: n }, () => vc.newNonce());
    const digests = Array.from({ length: n }, (_, i) => hex(i % 256));
    const ls = await Promise.all(nonces.map((x, i) => vc.merkleLeaf(x, digests[i])));
    const { root, paths } = await vc.buildMerkleTree(ls);
    for (let i = 0; i < n; i++) {
      const got = await vc.rootFromProof({ nonce: nonces[i], digest: digests[i], path: paths[i] });
      assert.equal(got, root, `leaf ${i} of ${n}`);
    }
    assert.ok(paths.every((p) => p.length <= Math.ceil(Math.log2(n))));
  }
});

test('nonces and batch ids are random 32-byte hex', () => {
  const a = vc.newNonce();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, vc.newNonce());
  assert.match(vc.newBatchId(), /^[0-9a-f]{64}$/);
});

test('rejects empty batches and malformed leaves', async () => {
  await assert.rejects(vc.buildMerkleTree([]));
  await assert.rejects(vc.buildMerkleTree(['xyz']));
  await assert.rejects(vc.buildMerkleTree([hex(0xab).toUpperCase()]));
});

test('credential digest is SHA-256 of the canonical JSON', async () => {
  const doc = { b: 1, a: 'x' };
  const expected = createHash('sha256').update('{"a":"x","b":1}').digest('hex');
  assert.equal(await vc.credentialDigest(doc), expected);
});

async function anchoredProof() {
  const digest = await vc.credentialDigest({ id: 'urn:uuid:demo', level: 'blue' });
  const nonce = vc.newNonce();
  const others = leaves(4);
  const mine = await vc.merkleLeaf(nonce, digest);
  const { root, paths } = await vc.buildMerkleTree([others[0], mine, ...others.slice(1)]);
  return {
    digest,
    proof: {
      scheme: vc.ANCHOR_SCHEME,
      batchId: vc.newBatchId(),
      nonce,
      digest,
      path: paths[1],
      root,
      chain: {
        network: 'eip155:31337',
        kind: 'local',
        contract: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
        txHash: '0x' + hex(9),
        blockNumber: 3,
      },
    },
  };
}

test('checkAnchor: anchored when the chain holds the same root', async () => {
  const { digest, proof } = await anchoredProof();
  const r = await vc.checkAnchor(proof, digest, '0x' + proof.root.toUpperCase());
  assert.equal(r.status, 'anchored');
  assert.equal(r.chain.network, 'eip155:31337');
});

test('checkAnchor: no proof or no chain reference is not anchored', async () => {
  const { digest, proof } = await anchoredProof();
  assert.equal((await vc.checkAnchor(undefined, digest, undefined)).status, 'not_anchored');
  assert.equal(
    (await vc.checkAnchor({ ...proof, chain: null }, digest, undefined)).status,
    'not_anchored',
  );
});

test('checkAnchor: tampering is a mismatch, never anchored', async () => {
  const { digest, proof } = await anchoredProof();
  const cases = [
    [{ ...proof, scheme: 'other' }, digest, proof.root, 'anchor_proof_malformed'],
    [proof, hex(7), proof.root, 'anchor_digest_mismatch'],
    [{ ...proof, nonce: hex(5) }, digest, proof.root, 'anchor_path_invalid'],
    [
      { ...proof, path: proof.path.map((s, i) => (i === 0 ? { ...s, hash: hex(3) } : s)) },
      digest,
      proof.root,
      'anchor_path_invalid',
    ],
    [
      {
        ...proof,
        path: proof.path.map((s, i) =>
          i === 0 ? { ...s, position: s.position === 'left' ? 'right' : 'left' } : s,
        ),
      },
      digest,
      proof.root,
      'anchor_path_invalid',
    ],
    [
      { ...proof, chain: { ...proof.chain, kind: 'mainnet' } },
      digest,
      proof.root,
      'anchor_network_unsupported',
    ],
    [
      { ...proof, chain: { ...proof.chain, network: 'solana:1' } },
      digest,
      proof.root,
      'anchor_proof_malformed',
    ],
    [proof, digest, null, 'anchor_root_not_on_chain'],
    [proof, digest, hex(4), 'anchor_root_differs'],
    [
      { ...proof, path: new Array(65).fill(proof.path[0]) },
      digest,
      proof.root,
      'anchor_proof_malformed',
    ],
  ];
  for (const [p, d, onChain, reason] of cases) {
    const r = await vc.checkAnchor(p, d, onChain);
    assert.equal(r.status, 'mismatch', reason);
    assert.equal(r.reason, reason);
  }
});

test('checkAnchor: an unavailable lookup is unknown, not anchored', async () => {
  const { digest, proof } = await anchoredProof();
  const r = await vc.checkAnchor(proof, digest, undefined);
  assert.deepEqual(r, { status: 'unknown', reason: 'anchor_lookup_unavailable' });
});

// --- verifyCredential with an anchor proof -------------------------------------------------------

const REGISTRY = {
  network: 'eip155:31337',
  kind: 'local',
  contract: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  rpcUrl: 'http://anvil.invalid',
};

async function signedWithAnchor() {
  const signer = await vc.signerFromSeed(vc.generateSeed());
  const created = '2026-12-01T10:00:00Z';
  const doc = {
    '@context': [vc.VC_V2_CONTEXT],
    id: 'urn:uuid:0b8a7f0e-6f7b-4c49-9b1f-2a3b4c5d6e7f',
    type: ['VerifiableCredential', 'MartialRankCredential'],
    issuer: { id: signer.did },
    validFrom: created,
    credentialSubject: { id: 'urn:uuid:11111111-2222-4333-8444-555555555555', rank: 'blue' },
  };
  const credential = await vc.createProof(doc, signer, { created });
  const trustedKeys = [
    {
      verificationMethod: signer.verificationMethod,
      publicKeyMultibase: signer.publicKeyMultibase,
      activeFrom: '2026-01-01T00:00:00Z',
    },
  ];
  const digest = await vc.credentialDigest(credential);
  const nonce = vc.newNonce();
  const others = leaves(2);
  const { root, paths } = await vc.buildMerkleTree([
    others[0],
    others[1],
    await vc.merkleLeaf(nonce, digest),
  ]);
  const anchorProof = {
    scheme: vc.ANCHOR_SCHEME,
    batchId: vc.newBatchId(),
    nonce,
    digest,
    path: paths[2],
    root,
    chain: {
      network: REGISTRY.network,
      kind: 'local',
      contract: REGISTRY.contract.toLowerCase(),
      txHash: '0x' + hex(9),
      blockNumber: 2,
    },
  };
  return { credential, trustedKeys, anchorProof, root };
}

const now = new Date('2026-12-10T00:00:00Z');

test('verifyCredential: VERIFIED and anchored when the registry holds the root', async () => {
  const { credential, trustedKeys, anchorProof, root } = await signedWithAnchor();
  const r = await vc.verifyCredential(credential, {
    trustedKeys,
    now,
    anchorProof,
    anchorRegistries: [REGISTRY],
    lookupRoot: async (reg, batchId) => {
      assert.equal(reg.contract, REGISTRY.contract);
      assert.equal(batchId, anchorProof.batchId);
      return root;
    },
  });
  assert.equal(r.status, 'VERIFIED', r.reasons.join());
  assert.equal(r.checks.anchor, 'anchored');
  assert.equal(r.anchor.kind, 'local');
});

test('verifyCredential: no proof is not anchored, a proof without chain is pending', async () => {
  const { credential, trustedKeys, anchorProof } = await signedWithAnchor();
  const none = await vc.verifyCredential(credential, { trustedKeys, now });
  assert.equal(none.status, 'VERIFIED');
  assert.equal(none.checks.anchor, 'not_anchored');
  const pending = await vc.verifyCredential(credential, {
    trustedKeys,
    now,
    anchorProof: { ...anchorProof, chain: null },
  });
  assert.equal(pending.status, 'VERIFIED');
  assert.equal(pending.checks.anchor, 'pending');
});

test('verifyCredential: an unreachable chain or registry list is UNKNOWN, never VERIFIED', async () => {
  const { credential, trustedKeys, anchorProof } = await signedWithAnchor();
  const down = await vc.verifyCredential(credential, {
    trustedKeys,
    now,
    anchorProof,
    anchorRegistries: [REGISTRY],
    lookupRoot: async () => {
      throw new Error('down');
    },
  });
  assert.equal(down.status, 'UNKNOWN');
  assert.deepEqual(down.reasons, ['anchor_lookup_unavailable']);
  const noList = await vc.verifyCredential(credential, { trustedKeys, now, anchorProof });
  assert.equal(noList.status, 'UNKNOWN');
  assert.deepEqual(noList.reasons, ['anchor_registries_unavailable']);
});

test('verifyCredential: foreign registry, wrong kind, missing or different root are INVALID', async () => {
  const { credential, trustedKeys, anchorProof, root } = await signedWithAnchor();
  const base = {
    trustedKeys,
    now,
    anchorProof,
    anchorRegistries: [REGISTRY],
    lookupRoot: async () => root,
  };
  const cases = [
    [
      { anchorRegistries: [{ ...REGISTRY, contract: '0x' + '11'.repeat(20) }] },
      'anchor_registry_unknown',
    ],
    [{ anchorRegistries: [{ ...REGISTRY, kind: 'testnet' }] }, 'anchor_network_kind_differs'],
    [{ lookupRoot: async () => null }, 'anchor_root_not_on_chain'],
    [{ lookupRoot: async () => hex(4) }, 'anchor_root_differs'],
    [{ anchorProof: { ...anchorProof, digest: hex(1) } }, 'anchor_digest_mismatch'],
  ];
  for (const [override, reason] of cases) {
    const r = await vc.verifyCredential(credential, { ...base, ...override });
    assert.equal(r.status, 'INVALID', reason);
    assert.deepEqual(r.reasons, [reason]);
    assert.equal(r.checks.anchor, 'mismatch');
  }
});

// --- JSON-RPC root lookup -------------------------------------------------------------------------

function fakeRpc(handlers) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const result = handlers[body.method]?.(body.params);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, result }) };
  };
  return { fetch, calls };
}

test('readAnchoredRoot reads roots(batchId) after checking the network', async () => {
  const batchId = hex(0x42);
  const { fetch, calls } = fakeRpc({
    eth_chainId: () => '0x7a69',
    eth_call: ([call]) => {
      assert.equal(call.to, REGISTRY.contract);
      assert.equal(call.data, vc.ROOTS_SELECTOR + batchId);
      return '0x' + hex(0xab);
    },
  });
  assert.equal(await vc.readAnchoredRoot(REGISTRY, REGISTRY.rpcUrl, batchId, { fetch }), hex(0xab));
  assert.deepEqual(
    calls.map((c) => c.method),
    ['eth_chainId', 'eth_call'],
  );
});

test('readAnchoredRoot: zero is no root; wrong network and errors throw', async () => {
  const batchId = hex(0x42);
  const zero = fakeRpc({ eth_chainId: () => '0x7a69', eth_call: () => '0x' + '0'.repeat(64) });
  assert.equal(await vc.readAnchoredRoot(REGISTRY, 'x', batchId, { fetch: zero.fetch }), null);
  const other = fakeRpc({ eth_chainId: () => '0x14a34', eth_call: () => '0x' + hex(1) });
  await assert.rejects(vc.readAnchoredRoot(REGISTRY, 'x', batchId, { fetch: other.fetch }), {
    message: 'rpc_wrong_network',
  });
  const failing = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(vc.readAnchoredRoot(REGISTRY, 'x', batchId, { fetch: failing }), {
    message: 'rpc_http_503',
  });
  const refused = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(vc.readAnchoredRoot(REGISTRY, 'x', batchId, { fetch: refused }), {
    message: 'rpc_unreachable',
  });
  await assert.rejects(vc.readAnchoredRoot(REGISTRY, 'x', 'nothex', { fetch: zero.fetch }), {
    message: 'bad_batch_id',
  });
});
