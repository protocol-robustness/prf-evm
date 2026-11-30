// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @title IPrfRegistry
/// @notice Permissionless publication of immutable PRF definition roots and
///         owner-authorized, prospective canonical revision selection.
interface IPrfRegistry is IERC165 {
    struct Definition {
        bytes32 scopeId;
        bytes32 definitionId;
        bytes32 kind;
        bytes32 contentRoot;
        bytes32 policyRoot;
        bytes32 predecessorRoot;
        uint64 version;
        address owner;
    }

    error ZeroRoot();
    error ZeroAddress();
    error InvalidVersion(uint64 version);
    error DefinitionRootCollision(bytes32 revisionRoot);
    error UnknownRevision(bytes32 revisionRoot);
    error OnlyScopeOwner(address caller, address expected);
    error ScopeOwnerMismatch(bytes32 scopeId, address expected, address actual);
    error StalePredecessor(bytes32 expected, bytes32 actual);
    error InvalidSuccessorVersion(uint64 expected, uint64 actual);
    error RevisionAlreadyCanonical(bytes32 revisionRoot);

    function publish(Definition calldata definition) external returns (bytes32 revisionRoot);

    function selectCanonical(bytes32 scopeId, bytes32 definitionId, bytes32 revisionRoot) external;

    function definition(bytes32 revisionRoot) external view returns (Definition memory);
    function canonicalRevision(bytes32 scopeId, bytes32 definitionId) external view returns (bytes32);
    function isPublished(bytes32 revisionRoot) external view returns (bool);
    function scopeOwner(bytes32 scopeId) external view returns (address);
    function computeRevisionRoot(Definition calldata definition) external pure returns (bytes32);

    event DefinitionPublished(
        bytes32 indexed scopeId,
        bytes32 indexed definitionId,
        bytes32 indexed revisionRoot,
        address publisher,
        bytes32 kind,
        bytes32 contentRoot,
        bytes32 policyRoot,
        bytes32 predecessorRoot,
        uint64 version
    );

    /// @notice Completes the immutable root preimage fields for deterministic
    ///         replay; the owner is committed in revisionRoot but is not the
    ///         publisher, so it is emitted separately.
    event DefinitionOwnerCommitted(
        bytes32 indexed scopeId, bytes32 indexed definitionId, bytes32 indexed revisionRoot, address owner
    );

    event CanonicalRevisionSelected(
        bytes32 indexed scopeId,
        bytes32 indexed definitionId,
        bytes32 indexed revisionRoot,
        address owner,
        bytes32 previousRoot,
        uint64 version
    );
}
