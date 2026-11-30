// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

/// @notice Evaluates a policy-bound operation disposition authorization.
/// @dev Policy semantics live outside PrfOperations. Implementations must bind
///      the supplied policy root and authorization root to the exact policy.
interface IPrfOperationPolicyEvaluator {
    function isAuthorized(bytes32 policyRoot, bytes32 authorizationRoot, bytes calldata authorization)
        external
        view
        returns (bool);
}
