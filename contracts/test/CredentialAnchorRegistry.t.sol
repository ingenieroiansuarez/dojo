// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
import "../src/CredentialAnchorRegistry.sol";

/// Calls the registry from an address other than the issuer.
contract Stranger {
    function tryAnchor(CredentialAnchorRegistry r, bytes32 b, bytes32 root) external returns (bool ok) {
        (ok,) = address(r).call(abi.encodeCall(r.anchor, (b, root)));
    }
}

contract CredentialAnchorRegistryTest {
    function _registry() internal returns (CredentialAnchorRegistry) {
        return new CredentialAnchorRegistry(address(this));
    }

    function testAnchor() external {
        CredentialAnchorRegistry r = _registry();
        bytes32 b = keccak256("demo batch");
        bytes32 root = keccak256("demo root");
        r.anchor(b, root);
        require(r.roots(b) == root, "root stored");
    }

    function testDuplicateRejected() external {
        CredentialAnchorRegistry r = _registry();
        bytes32 b = keccak256("b");
        r.anchor(b, keccak256("root"));
        (bool ok,) = address(r).call(abi.encodeCall(r.anchor, (b, keccak256("other"))));
        require(!ok, "second anchor for the same batch must revert");
        require(r.roots(b) == keccak256("root"), "first root kept");
    }

    function testOnlyIssuerAnchors() external {
        CredentialAnchorRegistry r = _registry();
        Stranger s = new Stranger();
        require(!s.tryAnchor(r, keccak256("b"), keccak256("root")), "stranger must not anchor");
        require(r.roots(keccak256("b")) == bytes32(0), "nothing stored");
    }

    function testZeroValuesRejected() external {
        CredentialAnchorRegistry r = _registry();
        (bool okBatch,) = address(r).call(abi.encodeCall(r.anchor, (bytes32(0), keccak256("root"))));
        (bool okRoot,) = address(r).call(abi.encodeCall(r.anchor, (keccak256("b"), bytes32(0))));
        require(!okBatch && !okRoot, "zero batch id or root must revert");
    }

    function testZeroIssuerRejected() external {
        try new CredentialAnchorRegistry(address(0)) returns (CredentialAnchorRegistry) {
            revert("zero issuer must revert");
        } catch {}
    }

    function testUnknownBatchReadsZero() external {
        require(_registry().roots(keccak256("never")) == bytes32(0), "unknown batch is zero");
    }

    function testManyBatchesIndependent() external {
        CredentialAnchorRegistry r = _registry();
        for (uint256 i = 1; i <= 10; i++) {
            r.anchor(keccak256(abi.encode("batch", i)), keccak256(abi.encode("root", i)));
        }
        for (uint256 i = 1; i <= 10; i++) {
            require(r.roots(keccak256(abi.encode("batch", i))) == keccak256(abi.encode("root", i)), "batch kept");
        }
    }
}

interface Vm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory);
}

/// The API and verifiers call the registry over raw JSON-RPC with fixed selectors and topic
/// (packages/vc/src/rpc.ts, apps/api/src/anchoring/chain.ts); pin them to the real contract.
contract CredentialAnchorRegistryAbiTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function testRawSelectorsMatchApiConstants() external {
        CredentialAnchorRegistry r = new CredentialAnchorRegistry(address(this));
        bytes32 b = keccak256("raw batch");
        bytes32 root = keccak256("raw root");
        vm.recordLogs();
        (bool sent,) = address(r).call(abi.encodeWithSelector(bytes4(0xa21f3c6a), b, root));
        require(sent, "anchor(bytes32,bytes32) is 0xa21f3c6a");
        (bool read, bytes memory out) = address(r).staticcall(abi.encodeWithSelector(bytes4(0xae6dead7), b));
        require(read && abi.decode(out, (bytes32)) == root, "roots(bytes32) is 0xae6dead7");
        (bool who, bytes memory issuer) = address(r).staticcall(abi.encodeWithSelector(bytes4(0xabe11e45)));
        require(who && abi.decode(issuer, (address)) == address(this), "demoIssuer() is 0xabe11e45");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        require(logs.length == 1, "one event");
        require(
            logs[0].topics[0] == bytes32(0xa34b8972ff170527846956acf8a20640ac6f8829b9c748bb92ccccddd797c1f8),
            "Anchored(bytes32,bytes32) topic"
        );
        require(logs[0].topics[1] == b && abi.decode(logs[0].data, (bytes32)) == root, "batch id indexed, root in data");
    }
}
