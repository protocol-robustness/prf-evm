// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IPrfRegistry} from "../interfaces/IPrfRegistry.sol";

/// @title PrfRegistry
/// @notice Permissionless, content-addressed publication with owner-scoped
///         canonical pointers. Publication does not constitute acceptance.
/// @dev Root encoding is shared with PRF's independent vector implementation:
///      SHA256(UTF8("prf.registry-definition.v1") || scopeId || definitionId
///      || kind || contentRoot || policyRoot || predecessorRoot
///      || uint256(version, big-endian) || owner(address, 20 bytes)).
///      Version is widened to 32 bytes in the hash projection. All other
///      bytes32 fields are exactly 32 bytes; the owner is exactly 20 bytes.
contract PrfRegistry is ERC165, IPrfRegistry {
    bytes internal constant DEFINITION_DOMAIN = "prf.registry-definition.v1";

    mapping(bytes32 revisionRoot => Definition) private _definitions;
    mapping(bytes32 revisionRoot => bool) private _published;
    mapping(bytes32 scopeId => mapping(bytes32 definitionId => bytes32)) private _canonical;
    mapping(bytes32 scopeId => address) public override scopeOwner;

    function publish(Definition calldata value) external override returns (bytes32 revisionRoot) {
        _validate(value);
        revisionRoot = _computeRevisionRoot(value);

        if (_published[revisionRoot]) {
            if (!_sameDefinition(_definitions[revisionRoot], value)) {
                revert DefinitionRootCollision(revisionRoot);
            }
            // Exact retry: publication is idempotent and does not emit a second event.
            return revisionRoot;
        }

        _definitions[revisionRoot] = value;
        _published[revisionRoot] = true;
        emit DefinitionPublished(
            value.scopeId,
            value.definitionId,
            revisionRoot,
            msg.sender,
            value.kind,
            value.contentRoot,
            value.policyRoot,
            value.predecessorRoot,
            value.version
        );
        emit DefinitionOwnerCommitted(value.scopeId, value.definitionId, revisionRoot, value.owner);
    }

    function selectCanonical(bytes32 scopeId, bytes32 definitionId, bytes32 revisionRoot) external override {
        if (!_published[revisionRoot]) revert UnknownRevision(revisionRoot);
        Definition storage next = _definitions[revisionRoot];
        if (next.scopeId != scopeId || next.definitionId != definitionId) {
            revert UnknownRevision(revisionRoot);
        }

        address currentOwner = scopeOwner[scopeId];
        if (currentOwner == address(0)) {
            if (msg.sender != next.owner) revert OnlyScopeOwner(msg.sender, next.owner);
        } else if (msg.sender != currentOwner) {
            revert OnlyScopeOwner(msg.sender, currentOwner);
        }

        bytes32 previousRoot = _canonical[scopeId][definitionId];
        if (previousRoot == revisionRoot) revert RevisionAlreadyCanonical(revisionRoot);

        if (previousRoot == bytes32(0)) {
            if (next.predecessorRoot != bytes32(0)) {
                revert StalePredecessor(bytes32(0), next.predecessorRoot);
            }
            if (next.version != 1) revert InvalidSuccessorVersion(1, next.version);
            if (currentOwner == address(0)) {
                scopeOwner[scopeId] = next.owner;
            } else if (next.owner != currentOwner) {
                revert ScopeOwnerMismatch(scopeId, currentOwner, next.owner);
            }
        } else {
            if (next.predecessorRoot != previousRoot) {
                revert StalePredecessor(previousRoot, next.predecessorRoot);
            }
            uint64 expectedVersion = _definitions[previousRoot].version + 1;
            if (next.version != expectedVersion) {
                revert InvalidSuccessorVersion(expectedVersion, next.version);
            }
            // The current owner authorizes an owner handoff by selecting a
            // successor whose immutable definition names the new owner.
            scopeOwner[scopeId] = next.owner;
        }

        _canonical[scopeId][definitionId] = revisionRoot;
        emit CanonicalRevisionSelected(scopeId, definitionId, revisionRoot, msg.sender, previousRoot, next.version);
    }

    function definition(bytes32 revisionRoot) external view override returns (Definition memory) {
        return _definitions[revisionRoot];
    }

    function canonicalRevision(bytes32 scopeId, bytes32 definitionId) external view override returns (bytes32) {
        return _canonical[scopeId][definitionId];
    }

    function isPublished(bytes32 revisionRoot) external view override returns (bool) {
        return _published[revisionRoot];
    }

    function computeRevisionRoot(Definition calldata value) external pure override returns (bytes32) {
        _validate(value);
        return _computeRevisionRoot(value);
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC165, IERC165) returns (bool) {
        return interfaceId == type(IPrfRegistry).interfaceId || super.supportsInterface(interfaceId);
    }

    function _validate(Definition calldata value) private pure {
        if (
            value.scopeId == bytes32(0) || value.definitionId == bytes32(0) || value.kind == bytes32(0)
                || value.contentRoot == bytes32(0) || value.policyRoot == bytes32(0)
        ) revert ZeroRoot();
        if (value.owner == address(0)) revert ZeroAddress();
        if (value.version == 0) revert InvalidVersion(value.version);
    }

    function _computeRevisionRoot(Definition calldata value) private pure returns (bytes32) {
        return sha256(
            abi.encodePacked(
                DEFINITION_DOMAIN,
                value.scopeId,
                value.definitionId,
                value.kind,
                value.contentRoot,
                value.policyRoot,
                value.predecessorRoot,
                uint256(value.version),
                bytes20(value.owner)
            )
        );
    }

    function _sameDefinition(Definition storage a, Definition calldata b) private view returns (bool) {
        return a.scopeId == b.scopeId && a.definitionId == b.definitionId && a.kind == b.kind
            && a.contentRoot == b.contentRoot && a.policyRoot == b.policyRoot && a.predecessorRoot == b.predecessorRoot
            && a.version == b.version && a.owner == b.owner;
    }
}
