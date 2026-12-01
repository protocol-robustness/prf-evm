// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IPrfNetworkCheckpoint} from "../interfaces/IPrfNetworkCheckpoint.sol";
import {IPrfChainInstanceGenesis} from "../interfaces/IPrfChainInstanceGenesis.sol";
import {IPrfCheckpointTransitionAuthorizer} from "../interfaces/IPrfCheckpointTransitionAuthorizer.sol";

/// @title PrfNetworkCheckpoint
/// @notice Stores policy-certified, canonical PRF checkpoint transitions.
/// @dev This contract authenticates witnesses and preserves forks. It does not
///      reconstruct event manifests or prove DAG-state correctness; every
///      signer and independent verifier must perform that replay off-chain.
contract PrfNetworkCheckpoint is ERC165, IPrfNetworkCheckpoint {
    bytes internal constant CHECKPOINT_DOMAIN = "prf.network-checkpoint.v1";
    bytes internal constant TRANSITION_DOMAIN = "prf.checkpoint-authority-transition.v1";
    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract,bytes32 salt)");
    bytes32 private constant CHECKPOINT_TYPEHASH = keccak256(
        "Checkpoint(bytes32 checkpointRoot,uint64 sequence,uint64 epoch,bytes32 predecessorRoot,bytes32 policyRoot,bytes32 membershipRoot)"
    );
    bytes32 private constant NAME_HASH = keccak256("PRF Network Checkpoint");
    bytes32 private constant VERSION_HASH = keccak256("1");

    struct Entry {
        bytes key;
        bytes value;
    }

    IPrfChainInstanceGenesis public immutable genesis;
    IPrfCheckpointTransitionAuthorizer public immutable authority;
    bytes32 public immutable initialCheckpointRoot;
    bytes32 public immutable initialPolicyRoot;
    bytes32 public immutable initialMembershipRoot;
    uint64 public immutable initialEpoch;

    mapping(bytes32 checkpointRoot => Checkpoint) private _checkpoints;
    mapping(bytes32 checkpointRoot => bool) private _exists;
    mapping(bytes32 checkpointRoot => uint64) private _sequences;
    mapping(bytes32 checkpointRoot => uint64) private _resultingEpochs;
    mapping(bytes32 checkpointRoot => bytes32) private _resultingPolicies;
    mapping(bytes32 checkpointRoot => bytes32) private _resultingMemberships;
    mapping(bytes32 checkpointRoot => mapping(address signer => bool)) private _endorsements;
    mapping(bytes32 predecessorRoot => bytes32) private _firstSuccessor;
    mapping(bytes32 predecessorRoot => mapping(bytes32 successorRoot => bool)) private _successors;
    mapping(bytes32 predecessorRoot => bool) private _conflictingSuccessors;
    mapping(bytes32 transitionRoot => bool) private _authorizedTransitions;
    bytes32 private _headRoot;
    uint64 private _headSequence;
    uint256 private _activeConflictCount;

    constructor(
        IPrfChainInstanceGenesis genesis_,
        IPrfCheckpointTransitionAuthorizer authority_,
        bytes32 initialCheckpointRoot_,
        bytes32 initialPolicyRoot_,
        bytes32 initialMembershipRoot_,
        uint64 initialEpoch_
    ) {
        if (
            address(genesis_) == address(0) || address(authority_) == address(0) || initialCheckpointRoot_ == bytes32(0)
                || initialPolicyRoot_ == bytes32(0) || initialMembershipRoot_ == bytes32(0)
        ) revert InvalidCheckpoint();
        genesis = genesis_;
        authority = authority_;
        initialCheckpointRoot = initialCheckpointRoot_;
        initialPolicyRoot = initialPolicyRoot_;
        initialMembershipRoot = initialMembershipRoot_;
        initialEpoch = initialEpoch_;
        _headRoot = initialCheckpointRoot_;
    }

    function propose(Checkpoint calldata candidate, bytes[] calldata signatures)
        external
        override
        returns (bytes32 checkpointRoot)
    {
        _validateShape(candidate);
        if (
            !genesis.isSealedState() || candidate.networkGenesisRoot != genesis.chainInstanceGenesisRoot()
                || genesis.executionChainId() != block.chainid
        ) revert WrongCheckpointDomain();
        if (candidate.predecessorRoot != initialCheckpointRoot && !_exists[candidate.predecessorRoot]) {
            revert UnknownPredecessor(candidate.predecessorRoot);
        }
        if (_conflictingSuccessors[candidate.predecessorRoot]) {
            revert PredecessorConflicted(candidate.predecessorRoot);
        }

        uint64 predecessorSequence =
            candidate.predecessorRoot == initialCheckpointRoot ? 0 : _sequences[candidate.predecessorRoot];
        uint64 expectedSequence = predecessorSequence + 1;
        if (candidate.sequence != expectedSequence) {
            revert StaleCheckpoint(expectedSequence, candidate.sequence);
        }
        uint64 predecessorEpoch = candidate.predecessorRoot == initialCheckpointRoot
            ? initialEpoch
            : _resultingEpochs[candidate.predecessorRoot];
        bytes32 predecessorPolicy = candidate.predecessorRoot == initialCheckpointRoot
            ? initialPolicyRoot
            : _resultingPolicies[candidate.predecessorRoot];
        bytes32 predecessorMembership = candidate.predecessorRoot == initialCheckpointRoot
            ? initialMembershipRoot
            : _resultingMemberships[candidate.predecessorRoot];
        if (
            candidate.epoch != predecessorEpoch || candidate.policyRoot != predecessorPolicy
                || candidate.membershipRoot != predecessorMembership
        ) revert WrongAuthoritySnapshot();

        bool authorityChanged = candidate.resultingPolicyRoot != candidate.policyRoot
            || candidate.resultingMembershipRoot != candidate.membershipRoot;
        uint64 expectedResultingEpoch = authorityChanged ? candidate.epoch + 1 : candidate.epoch;
        if (candidate.resultingEpoch != expectedResultingEpoch) revert InvalidCheckpoint();
        if (authorityChanged) {
            bytes32 transitionRoot = _transitionRoot(
                candidate.predecessorRoot,
                candidate.eventManifestRoot,
                candidate.sequence,
                candidate.resultingEpoch,
                candidate.resultingPolicyRoot,
                candidate.resultingMembershipRoot
            );
            if (!_authorizedTransitions[transitionRoot]) revert UnauthorizedAuthorityTransition();
            delete _authorizedTransitions[transitionRoot];
        }

        checkpointRoot = _checkpointRoot(candidate);
        if (_exists[checkpointRoot]) revert InvalidCheckpoint();
        _verifySignatures(candidate, checkpointRoot, signatures);

        _checkpoints[checkpointRoot] = candidate;
        _exists[checkpointRoot] = true;
        _sequences[checkpointRoot] = candidate.sequence;
        _resultingEpochs[checkpointRoot] = candidate.resultingEpoch;
        _resultingPolicies[checkpointRoot] = candidate.resultingPolicyRoot;
        _resultingMemberships[checkpointRoot] = candidate.resultingMembershipRoot;

        bytes32 first = _firstSuccessor[candidate.predecessorRoot];
        _successors[candidate.predecessorRoot][checkpointRoot] = true;
        if (first == bytes32(0)) {
            _firstSuccessor[candidate.predecessorRoot] = checkpointRoot;
            if (_headRoot == candidate.predecessorRoot) {
                _headRoot = checkpointRoot;
                _headSequence = candidate.sequence;
            }
        } else if (first != checkpointRoot) {
            _conflictingSuccessors[candidate.predecessorRoot] = true;
            emit CheckpointConflict(candidate.predecessorRoot, first, checkpointRoot, candidate.sequence);
            // Do not expose either arrival-order winner as the current head.
            ++_activeConflictCount;
            _headRoot = bytes32(0);
            _headSequence = 0;
        }

        emit CheckpointCertified(
            checkpointRoot,
            candidate.predecessorRoot,
            candidate.sequence,
            candidate.epoch,
            candidate.eventManifestRoot,
            candidate.eventCount,
            candidate.dagStateRoot,
            _frontierManifestRoot(candidate.frontierRoots),
            candidate.policyRoot,
            candidate.membershipRoot,
            candidate.resultingPolicyRoot,
            candidate.resultingMembershipRoot
        );
    }

    function authorizeAuthorityTransition(
        bytes32 predecessorRoot,
        bytes32 eventManifestRoot,
        uint64 sequence,
        uint64 resultingEpoch,
        bytes32 resultingPolicyRoot,
        bytes32 resultingMembershipRoot,
        bytes calldata authorization
    ) external {
        if (predecessorRoot != initialCheckpointRoot && !_exists[predecessorRoot]) {
            revert UnknownPredecessor(predecessorRoot);
        }
        if (
            eventManifestRoot == bytes32(0) || resultingPolicyRoot == bytes32(0)
                || resultingMembershipRoot == bytes32(0)
        ) revert InvalidAuthoritySnapshot();
        uint64 parentSequence = predecessorRoot == initialCheckpointRoot ? 0 : _sequences[predecessorRoot];
        uint64 parentEpoch = predecessorRoot == initialCheckpointRoot ? initialEpoch : _resultingEpochs[predecessorRoot];
        bytes32 parentPolicy =
            predecessorRoot == initialCheckpointRoot ? initialPolicyRoot : _resultingPolicies[predecessorRoot];
        bytes32 parentMembership =
            predecessorRoot == initialCheckpointRoot ? initialMembershipRoot : _resultingMemberships[predecessorRoot];
        if (sequence != parentSequence + 1 || resultingEpoch != parentEpoch + 1) {
            revert InvalidAuthoritySnapshot();
        }
        bytes32 root = _transitionRoot(
            predecessorRoot, eventManifestRoot, sequence, resultingEpoch, resultingPolicyRoot, resultingMembershipRoot
        );
        if (!authority.isAuthorized(parentPolicy, parentMembership, root, authorization)) {
            revert UnauthorizedAuthorityTransition();
        }
        _authorizedTransitions[root] = true;
        emit AuthorityTransitionAuthorized(
            predecessorRoot, eventManifestRoot, sequence, resultingPolicyRoot, resultingMembershipRoot, resultingEpoch
        );
    }

    function resolveConflict(bytes32 predecessorRoot, bytes32 selectedRoot, bytes calldata authorization) external {
        if (
            !_conflictingSuccessors[predecessorRoot] || !_successors[predecessorRoot][selectedRoot]
                || _checkpoints[selectedRoot].predecessorRoot != predecessorRoot
        ) revert InvalidConflictResolution();
        bytes32 policyRoot =
            predecessorRoot == initialCheckpointRoot ? initialPolicyRoot : _resultingPolicies[predecessorRoot];
        bytes32 membershipRoot =
            predecessorRoot == initialCheckpointRoot ? initialMembershipRoot : _resultingMemberships[predecessorRoot];
        bytes32 decisionRoot =
            sha256(abi.encodePacked("prf.checkpoint-conflict-resolution.v1", predecessorRoot, selectedRoot));
        if (!authority.isAuthorized(policyRoot, membershipRoot, decisionRoot, authorization)) {
            revert InvalidConflictResolution();
        }
        _conflictingSuccessors[predecessorRoot] = false;
        _firstSuccessor[predecessorRoot] = selectedRoot;
        --_activeConflictCount;
        if (_activeConflictCount == 0) {
            _headRoot = _canonicalTip(selectedRoot);
            _headSequence = _sequences[_headRoot];
        } else {
            _headRoot = bytes32(0);
            _headSequence = 0;
        }
        emit CheckpointConflictResolved(predecessorRoot, selectedRoot);
    }

    function _canonicalTip(bytes32 root) private view returns (bytes32 tip) {
        tip = root;
        while (_firstSuccessor[tip] != bytes32(0)) tip = _firstSuccessor[tip];
    }

    function checkpoint(bytes32 checkpointRoot) external view override returns (Checkpoint memory) {
        if (!_exists[checkpointRoot]) revert UnknownCheckpoint(checkpointRoot);
        return _checkpoints[checkpointRoot];
    }

    function canonicalHead() external view override returns (bytes32 root, uint64 sequence) {
        return (_headRoot, _headSequence);
    }

    function signerEndorsement(bytes32 checkpointRoot, address signer) external view override returns (bool) {
        return _endorsements[checkpointRoot][signer];
    }

    function hasConflict(bytes32 predecessorRoot) external view override returns (bool) {
        return _conflictingSuccessors[predecessorRoot];
    }

    function computeCheckpointRoot(Checkpoint calldata candidate) external pure returns (bytes32) {
        _validateShape(candidate);
        return _checkpointRoot(candidate);
    }

    function conflictSafetyProven(bytes32 checkpointRoot) external view returns (bool proven) {
        if (!_exists[checkpointRoot]) revert UnknownCheckpoint(checkpointRoot);
        Checkpoint storage value = _checkpoints[checkpointRoot];
        (uint8 threshold, uint8 faultBound, uint8 memberCount) =
            authority.quorum(value.policyRoot, value.membershipRoot, value.epoch);
        return uint256(threshold) * 2 > uint256(memberCount) + uint256(faultBound);
    }

    function checkpointAuthorizationDigest(Checkpoint calldata candidate, bytes32 root)
        external
        view
        returns (bytes32)
    {
        return _checkpointDigest(candidate, root);
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC165, IERC165) returns (bool) {
        return interfaceId == type(IPrfNetworkCheckpoint).interfaceId || super.supportsInterface(interfaceId);
    }

    function _verifySignatures(Checkpoint calldata candidate, bytes32 root, bytes[] calldata signatures) private {
        (uint8 threshold,, uint8 memberCount) =
            authority.quorum(candidate.policyRoot, candidate.membershipRoot, candidate.epoch);
        if (threshold == 0 || memberCount == 0 || signatures.length > memberCount) {
            revert InsufficientCheckpointSignatures(threshold, signatures.length);
        }
        bytes32 digest = _checkpointDigest(candidate, root);
        address[] memory recovered = new address[](signatures.length);
        for (uint256 i; i < signatures.length; ++i) {
            (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signatures[i]);
            if (err != ECDSA.RecoverError.NoError || signer == address(0)) {
                revert InvalidCheckpointSignature(signer);
            }
            for (uint256 j; j < i; ++j) {
                if (recovered[j] == signer) revert DuplicateCheckpointSigner(signer);
            }
            recovered[i] = signer;
            if (!authority.isEligible(candidate.policyRoot, candidate.membershipRoot, signer, candidate.epoch)) {
                revert InvalidCheckpointSignature(signer);
            }
            _endorsements[root][signer] = true;
        }
        if (signatures.length < threshold) {
            revert InsufficientCheckpointSignatures(threshold, signatures.length);
        }
    }

    function _checkpointDigest(Checkpoint calldata candidate, bytes32 root) private view returns (bytes32) {
        bytes32 domainSeparator = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                NAME_HASH,
                VERSION_HASH,
                block.chainid,
                address(this),
                candidate.networkGenesisRoot
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                CHECKPOINT_TYPEHASH,
                root,
                candidate.sequence,
                candidate.epoch,
                candidate.predecessorRoot,
                candidate.policyRoot,
                candidate.membershipRoot
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
    }

    function _transitionRoot(
        bytes32 predecessorRoot,
        bytes32 eventManifestRoot,
        uint64 sequence,
        uint64 resultingEpoch,
        bytes32 resultingPolicyRoot,
        bytes32 resultingMembershipRoot
    ) private view returns (bytes32) {
        return sha256(
            abi.encodePacked(
                TRANSITION_DOMAIN,
                genesis.chainInstanceGenesisRoot(),
                predecessorRoot,
                eventManifestRoot,
                uint256(sequence),
                uint256(resultingEpoch),
                resultingPolicyRoot,
                resultingMembershipRoot
            )
        );
    }

    function _checkpointRoot(Checkpoint calldata candidate) private pure returns (bytes32) {
        return sha256(abi.encodePacked(CHECKPOINT_DOMAIN, _canonicalCheckpointBody(candidate)));
    }

    function _canonicalCheckpointBody(Checkpoint calldata cp) private pure returns (bytes memory body) {
        bytes[] memory keys = new bytes[](16);
        bytes[] memory values = new bytes[](16);
        keys[0] = _keyword("checkpoint/schema");
        values[0] = _string("network-checkpoint.v1");
        keys[1] = _keyword("network/genesis-root");
        values[1] = _string(_rootString(cp.networkGenesisRoot));
        keys[2] = _keyword("checkpoint/epoch");
        values[2] = _integer(cp.epoch);
        keys[3] = _keyword("checkpoint/resulting-epoch");
        values[3] = _integer(cp.resultingEpoch);
        keys[4] = _keyword("checkpoint/sequence");
        values[4] = _integer(cp.sequence);
        keys[5] = _keyword("checkpoint/previous-root");
        if (cp.predecessorRoot == bytes32(0)) values[5] = hex"00";
        else values[5] = _string(_rootString(cp.predecessorRoot));
        keys[6] = _keyword("checkpoint/accepted-event-manifest-root");
        values[6] = _string(_rootString(cp.eventManifestRoot));
        keys[7] = _keyword("checkpoint/accepted-event-count");
        values[7] = _integer(cp.eventCount);
        keys[8] = _keyword("checkpoint/dag-state-root");
        values[8] = _string(_rootString(cp.dagStateRoot));
        keys[9] = _keyword("checkpoint/frontier-roots");
        values[9] = _frontierArray(cp.frontierRoots);
        keys[10] = _keyword("checkpoint/governing-policy-root");
        values[10] = _string(_rootString(cp.policyRoot));
        keys[11] = _keyword("checkpoint/governing-membership-root");
        values[11] = _string(_rootString(cp.membershipRoot));
        keys[12] = _keyword("checkpoint/resulting-policy-root");
        values[12] = _string(_rootString(cp.resultingPolicyRoot));
        keys[13] = _keyword("checkpoint/resulting-membership-root");
        values[13] = _string(_rootString(cp.resultingMembershipRoot));
        keys[14] = _keyword("checkpoint/proposer-id");
        values[14] = _string(cp.proposerId);
        keys[15] = _keyword("checkpoint/claimed-time");
        if (bytes(cp.claimedTime).length == 0) values[15] = hex"00";
        else values[15] = _string(cp.claimedTime);

        for (uint256 i = 1; i < keys.length; ++i) {
            bytes memory key = keys[i];
            bytes memory value = values[i];
            uint256 j = i;
            while (j > 0 && _bytesLess(key, keys[j - 1])) {
                keys[j] = keys[j - 1];
                values[j] = values[j - 1];
                --j;
            }
            keys[j] = key;
            values[j] = value;
        }
        body = abi.encodePacked(bytes1(0x31), _varuint(16));
        for (uint256 i; i < keys.length; ++i) {
            body = bytes.concat(body, keys[i], values[i]);
        }
    }

    function _frontierArray(bytes32[] calldata roots) private pure returns (bytes memory out) {
        out = abi.encodePacked(bytes1(0x30), _varuint(roots.length));
        for (uint256 i; i < roots.length; ++i) {
            out = bytes.concat(out, _string(_rootString(roots[i])));
        }
    }

    function _keyword(string memory value) private pure returns (bytes memory) {
        bytes memory raw = bytes(value);
        return abi.encodePacked(bytes1(0x22), _varuint(raw.length), raw);
    }

    function _string(string memory value) private pure returns (bytes memory) {
        bytes memory raw = bytes(value);
        return abi.encodePacked(bytes1(0x20), _varuint(raw.length), raw);
    }

    function _integer(uint64 value) private pure returns (bytes memory) {
        return abi.encodePacked(bytes1(0x10), _varuint(uint256(value) * 2));
    }

    function _varuint(uint256 value) private pure returns (bytes memory out) {
        out = new bytes(37);
        uint256 length;
        do {
            uint8 next = uint8(value & 0x7f);
            value >>= 7;
            if (value != 0) next |= 0x80;
            out[length++] = bytes1(next);
        } while (value != 0);
        assembly ("memory-safe") {
            mstore(out, length)
        }
    }

    function _rootString(bytes32 value) private pure returns (string memory) {
        bytes16 alphabet = "0123456789abcdef";
        bytes memory chars = new bytes(71);
        bytes memory prefix = bytes("sha256:");
        for (uint256 i; i < prefix.length; ++i) {
            chars[i] = prefix[i];
        }
        for (uint256 i; i < 32; ++i) {
            uint8 b = uint8(value[i]);
            chars[7 + i * 2] = alphabet[b >> 4];
            chars[8 + i * 2] = alphabet[b & 0x0f];
        }
        return string(chars);
    }

    function _bytesLess(bytes memory a, bytes memory b) private pure returns (bool) {
        uint256 length = a.length < b.length ? a.length : b.length;
        for (uint256 i; i < length; ++i) {
            if (a[i] < b[i]) return true;
            if (a[i] > b[i]) return false;
        }
        return a.length < b.length;
    }

    function _frontierManifestRoot(bytes32[] calldata roots) private pure returns (bytes32) {
        // Event-only checksum of the canonical vector encoding. It is not a
        // separately named PRF artifact root or a source of checkpoint truth.
        return sha256(_frontierArray(roots));
    }

    function _validateShape(Checkpoint calldata cp) private pure {
        if (
            cp.networkGenesisRoot == bytes32(0) || cp.eventManifestRoot == bytes32(0) || cp.dagStateRoot == bytes32(0)
                || cp.policyRoot == bytes32(0) || cp.membershipRoot == bytes32(0)
                || cp.resultingPolicyRoot == bytes32(0) || cp.resultingMembershipRoot == bytes32(0)
                || bytes(cp.proposerId).length == 0
        ) revert InvalidCheckpoint();
        for (uint256 i; i < cp.frontierRoots.length; ++i) {
            if (cp.frontierRoots[i] == bytes32(0)) revert InvalidCheckpoint();
            if (i != 0 && uint256(cp.frontierRoots[i - 1]) >= uint256(cp.frontierRoots[i])) {
                revert InvalidCheckpoint();
            }
        }
        if (cp.sequence == 0) {
            if (cp.predecessorRoot != bytes32(0) || cp.epoch != cp.resultingEpoch) {
                revert InvalidCheckpoint();
            }
        } else if (cp.predecessorRoot == bytes32(0)) {
            revert InvalidCheckpoint();
        }
    }
}
