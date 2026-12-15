#!/usr/bin/env node
// Prints a fresh Ed25519 issuer key for local/test/demo use:
//   ISSUER_SIGNING_KEY=z3u2...   (secret: keep it in .env or a CI secret, never in git)
// and, on stderr, the public key and did:key it corresponds to.
const { generateSeed, seedToSecretMultibase, signerFromSeed } = require('../dist');

(async () => {
  const seed = generateSeed();
  const signer = await signerFromSeed(seed);
  console.log(`ISSUER_SIGNING_KEY=${seedToSecretMultibase(seed)}`);
  console.error(`public key: ${signer.publicKeyMultibase}\nissuer: ${signer.did}`);
})();
