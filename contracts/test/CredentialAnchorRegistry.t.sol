// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
import "../src/CredentialAnchorRegistry.sol";
contract CredentialAnchorRegistryTest {
 function testAnchor() external { CredentialAnchorRegistry r=new CredentialAnchorRegistry(address(this)); bytes32 b=keccak256("demo batch");bytes32 root=keccak256("demo root");r.anchor(b,root);require(r.roots(b)==root); }
 function testDuplicateRejected() external { CredentialAnchorRegistry r=new CredentialAnchorRegistry(address(this));bytes32 b=keccak256("b");r.anchor(b,keccak256("root"));(bool ok,)=address(r).call(abi.encodeCall(r.anchor,(b,keccak256("other"))));require(!ok); }
}
