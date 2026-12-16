#!/usr/bin/env node
// Independent verifier for MAS credentials (D02-14). Needs only Node 22; no MAS server.
//
//   mas-vc-verify <credential-or-bundle.json> [--keys <issuer-keys.json> | --keys-url <url>]
//                 [--rpc <json-rpc-url>]
//
// A bundle may carry an anchor proof (E01-04). It is checked against the registry's root, read
// over JSON-RPC from --rpc or from the registry's published rpcUrl; no RPC means UNKNOWN.
//
// Exit code: 0 VERIFIED, 1 INVALID, 2 UNKNOWN, 64 usage error.
const { readFileSync } = require('node:fs');
const { isCredentialBundle, readAnchoredRoot, verifyCredential } = require('../dist');

function usage(message) {
  if (message) console.error(message);
  console.error(
    'usage: mas-vc-verify <file.json> [--keys <keys.json> | --keys-url <https-url>] [--rpc <url>]',
  );
  process.exit(64);
}

function registryList(value) {
  return value && !Array.isArray(value) && Array.isArray(value.anchorRegistries)
    ? value.anchorRegistries
    : undefined;
}

function keyList(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.keys)) return value.keys;
  throw new Error('the key list must be an array or an object with a keys array');
}

async function main(argv) {
  const args = [...argv];
  const file = args.shift();
  if (!file || file.startsWith('--')) usage();
  let keys;
  let keysSource;
  let registries;
  let rpc;
  while (args.length > 0) {
    const flag = args.shift();
    const value = args.shift();
    if (!value) usage(`missing value for ${flag}`);
    if (flag === '--rpc') {
      if (!/^https?:\/\//.test(value)) usage('--rpc must be http(s)');
      rpc = value;
    } else if (flag === '--keys') {
      const list = JSON.parse(readFileSync(value, 'utf8'));
      keys = keyList(list);
      registries = registryList(list);
      keysSource = value;
    } else if (flag === '--keys-url') {
      if (!/^https?:\/\//.test(value)) usage('--keys-url must be http(s)');
      try {
        const res = await fetch(value, { headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const list = await res.json();
        keys = keyList(list);
        registries = registryList(list);
        keysSource = value;
      } catch (err) {
        // An unreachable key service makes the answer UNKNOWN, never VERIFIED.
        console.error(`could not fetch issuer keys: ${err.message}`);
        keys = null;
        registries = null;
        keysSource = value;
      }
    } else {
      usage(`unknown option ${flag}`);
    }
  }
  const input = JSON.parse(readFileSync(file, 'utf8'));
  const bundle = isCredentialBundle(input) ? input : undefined;
  const credential = bundle ? bundle.credential : input;
  if (keys === undefined && bundle) {
    keys = bundle.issuerKeys;
    keysSource = 'bundle';
  }
  // Bundle registries are trusted only together with bundle keys (and flagged below). An external
  // trust source (--keys, --keys-url) without anchorRegistries leaves anchoring unavailable: the
  // holder could otherwise pair a made-up proof with their own registry and RPC.
  if (registries === undefined && keysSource === 'bundle') registries = bundle.anchorRegistries;
  const result = await verifyCredential(credential, {
    trustedKeys: keys ?? null,
    anchorProof: bundle?.anchor,
    anchorRegistries: registries ?? null,
    lookupRoot: async (registry, batchId) => {
      const url = rpc ?? registry.rpcUrl;
      if (!url) throw new Error('no rpc');
      return readAnchoredRoot(registry, url, batchId);
    },
  });
  console.log(JSON.stringify({ ...result, keysSource: keysSource ?? 'none' }, null, 2));
  if (keysSource === 'bundle' && result.status === 'VERIFIED') {
    console.error(
      'note: the issuer keys and anchor registries came from the bundle itself. Compare them ' +
        'with the list the issuer publishes (issuerKeysUrl) before trusting this result.',
    );
  }
  process.exit({ VERIFIED: 0, INVALID: 1, UNKNOWN: 2 }[result.status]);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err.message);
  process.exit(64);
});
