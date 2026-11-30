// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

interface IPrfNetworkCheckpoint is IERC165 {
    struct Checkpoint {
        bytes32 networkGenesisRoot;
        bytes32 predecessorRoot;
        bytes32 eventManifestRoot;
        bytes32 dagStateRoot;
        bytes32 policyRoot;
        bytes32 membershipRoot;
        bytes32 resultingPolicyRoot;
        bytes32 resultingMembershipRoot;
        bytes32[] frontierRoots;
        uint64 epoch;
        uint64 resultingEpoch;
        uint64 sequence;
        uint64 eventCount;
        string proposerId;
        string claimedTime;
    }

    error InvalidCheckpoint();
    error UnknownPredecessor(bytes32 predecessorRoot);
    error StaleCheckpoint(uint64 expectedSequence, uint64 actualSequence);
    error PredecessorConflicted(bytes32 predecessorRoot);
    error WrongCheckpointDomain();
    error WrongAuthoritySnapshot();
    error InvalidCheckpointSignature(address signer);
    error DuplicateCheckpointSigner(address signer);
    error InsufficientCheckpointSignatures(uint256 required, uint256 actual);
    error UnauthorizedAuthorityTransition();
    error InvalidAuthoritySnapshot();
    error UnknownCheckpoint(bytes32 checkpointRoot);
    error InvalidConflictResolution();

    function propose(Checkpoint calldata checkpoint, bytes[] calldata signatures)
        external
        returns (bytes32 checkpointRoot);
    function checkpoint(bytes32 checkpointRoot) external view returns (Checkpoint memory);
    function canonicalHead() external view returns (bytes32 root, uint64 sequence);
    function signerEndorsement(bytes32 checkpointRoot, address signer) external view returns (bool);
    function hasConflict(bytes32 predecessorRoot) external view returns (bool);

    event CheckpointCertified(
        bytes32 indexed checkpointRoot,
        bytes32 indexed predecessorRoot,
        uint64 indexed sequence,
        uint64 epoch,
        bytes32 eventManifestRoot,
        uint64 eventCount,
        bytes32 dagStateRoot,
        bytes32 frontierManifestRoot,
        bytes32 policyRoot,
        bytes32 membershipRoot,
        bytes32 resultingPolicyRoot,
        bytes32 resultingMembershipRoot
    );
    event CheckpointConflict(
        bytes32 indexed predecessorRoot, bytes32 indexed firstRoot, bytes32 indexed competingRoot, uint64 sequence
    );
    event AuthorityTransitionAuthorized(
        bytes32 indexed predecessorRoot,
        bytes32 indexed eventManifestRoot,
        uint64 indexed sequence,
        bytes32 resultingPolicyRoot,
        bytes32 resultingMembershipRoot,
        uint64 resultingEpoch
    );
    event CheckpointConflictResolved(bytes32 indexed predecessorRoot, bytes32 indexed selectedRoot);
}
