// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
/// @notice TESTNET SCAFFOLD ONLY. Not audited. No PII; only opaque batch identifiers and roots.
contract CredentialAnchorRegistry {
    address public immutable demoIssuer;
    mapping(bytes32 => bytes32) public roots;
    event Anchored(bytes32 indexed batchId, bytes32 root);
    error Unauthorized(); error InvalidAnchor(); error AlreadyAnchored();
    constructor(address issuer) { if (issuer == address(0)) revert Unauthorized(); demoIssuer = issuer; }
    function anchor(bytes32 batchId, bytes32 root) external {
        if (msg.sender != demoIssuer) revert Unauthorized();
        if (batchId == bytes32(0) || root == bytes32(0)) revert InvalidAnchor();
        if (roots[batchId] != bytes32(0)) revert AlreadyAnchored();
        roots[batchId] = root; emit Anchored(batchId,root);
    }
}
