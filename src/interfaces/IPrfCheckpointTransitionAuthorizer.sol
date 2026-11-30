// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

/// @notice Verifies policy-authorized prospective authority changes and
///         conflict resolution against the outgoing checkpoint authority.
interface IPrfCheckpointTransitionAuthorizer {
    function quorum(bytes32 policyRoot, bytes32 membershipRoot, uint64 epoch)
        external
        view
        returns (uint8 threshold, uint8 faultBound, uint8 memberCount);

    function isEligible(bytes32 policyRoot, bytes32 membershipRoot, address signer, uint64 epoch)
        external
        view
        returns (bool);

    function isAuthorized(
        bytes32 policyRoot,
        bytes32 membershipRoot,
        bytes32 authorizationRoot,
        bytes calldata authorization
    ) external view returns (bool);
}
