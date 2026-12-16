export { canonicalize, canonicalBytes, CanonicalizationError } from './jcs';
export { base58Decode, base58Encode, multibaseDecode, multibaseEncode, toHex } from './base58';
export {
  didKeyFor,
  generateSeed,
  publicKeyFromDidKeyVm,
  publicKeyFromMultibase,
  publicKeyToMultibase,
  seedFromSecretMultibase,
  seedToSecretMultibase,
  sha256,
  signerFromSecretMultibase,
  signerFromSeed,
  verifyEd25519,
  type Signer,
} from './keys';
export {
  createProof,
  CRYPTOSUITE,
  verifyProof,
  type DataIntegrityProof,
  type JsonObject,
  type ProofCheck,
  type ProofOptions,
} from './eddsa-jcs-2022';
export {
  isCredentialBundle,
  VC_V2_CONTEXT,
  verifyCredential,
  type CredentialBundle,
  type IssuerKey,
  type VerificationResult,
  type VerificationStatus,
  type VerifyOptions,
} from './credential';
export {
  ANCHOR_SCHEME,
  buildMerkleTree,
  checkAnchor,
  credentialDigest,
  merkleLeaf,
  newBatchId,
  newNonce,
  rootFromProof,
  type AnchorChainRef,
  type AnchorCheck,
  type AnchorProof,
  type MerkleStep,
} from './anchor';
export {
  ANCHOR_SELECTOR,
  ANCHORED_TOPIC,
  findRegistry,
  isAddress,
  jsonRpc,
  networkOf,
  readAnchoredRoot,
  ROOTS_SELECTOR,
  RpcError,
  type AnchorRegistry,
  type FetchLike,
} from './rpc';
