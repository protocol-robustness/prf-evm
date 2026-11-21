// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {ISP1Verifier} from "../../verification/interfaces/ISP1Verifier.sol";

/// @notice Candidate SP1 admission envelope for the bucket activation V2 statement.
/// @dev Unadopted and non-custodial. It verifies a proof and binds its public
///      values to proposal context; it does not register, lock, fund, or activate.
contract BucketAdmissionV2Candidate {
    bytes32 public constant PUBLIC_VALUES_SCHEMA = keccak256("prf/bucket-admission-public-values.candidate.v6");
    bytes32 public constant CONTEXT_DOMAIN = keccak256("prf/bucket-admission-proposal-context.candidate.v3");
    bytes32 public constant STATEMENT_DOMAIN = keccak256("prf/bucket-admission-statement.candidate.v3");
    bytes32 public constant EXECUTION_CONTEXT_DOMAIN = keccak256("prf.bucket-execution-context.candidate.v1");
    bytes32 public constant ADMISSION_PROFILE_ID = keccak256("bucket-admission.candidate.v7");
    bytes32 public constant ECONOMIC_PROFILE_ID = keccak256("bucket-economic.candidate.v1");
    bytes32 public constant ALLOCATOR_POLICY_ID = keccak256("portable-pro-rata-allocation.v1");
    bytes32 public constant ENTITLEMENT_PROFILE_ID = keccak256("prf.pro-rata-entitlement.deployment-scoped.v2");
    bytes32 public constant DEPLOYMENT_PROFILE_ID = keccak256("bucket-execution.candidate.v1");
    uint256 public constant PUBLIC_VALUES_LENGTH = 14 * 32;

    bytes32 public constant FAIRNESS_SPEC_ROOT = 0xe0650cf27f9ba13f2c1799ad0ee09ba79214edd1b80a625b5e63f75a7bc5c7f4;
    bytes32 public constant CONFORMANCE_CORPUS_ROOT =
        0xa6d723b27f154d6981cc41a7837ef7a9278ed3265eb98e4a480871845c5b97c1;

    ISP1Verifier public immutable verifier;
    bytes32 public immutable verifierCodeHash;
    bytes32 public immutable programVKey;
    bytes32 public immutable programElfSha256;
    bytes32 public immutable verifierIdentity;

    struct PublicValues {
        bytes32 fairnessSpecRoot;
        bytes32 conformanceCorpusRoot;
        bytes32 exactVerificationInputRoot;
        bytes32 allocatorRequestRoot;
        bytes32 allocatorResultRoot;
        bytes32 economicAllocationRoot;
        bytes32 beneficiaryMapRoot;
        bytes32 entitlementTableRoot;
        bytes32 allocationClaimRoot;
        uint256 entitlementCount;
        uint256 exactTotal;
        bytes32 executionContextRoot;
        uint256 minimumProofMode;
        /// @dev The SP1 program must emit the hash of the complete ProposalContext.
        bytes32 proposalContextRoot;
    }

    /// @dev Candidate fields mirror the P1-03 proposal context. This is not a
    ///      frozen ABI; the semantic owner must adopt or replace these fields.
    struct ProposalContext {
        uint256 chainId;
        address controller;
        address settlement;
        bytes32 operationId;
        bytes32 reservePolicyRoot;
        bytes32 chainInstanceRoot;
        address token;
        bytes32 sourceAssetIdHash;
        uint8 baseUnitScale;
        bytes32 economicProfileId;
        bytes32 allocatorPolicyId;
        bytes32 entitlementProfileId;
        bytes32 admissionProfileId;
        bytes32 deploymentProfileId;
        bytes32 deploymentId;
        bytes32 allocationId;
        bytes32 policyProfile;
        bytes32 economicAllocationRoot;
        bytes32 exactVerificationInputRoot;
        bytes32 allocatorRequestRoot;
        bytes32 allocatorResultRoot;
        bytes32 beneficiaryMapRoot;
        bytes32 entitlementTableRoot;
        bytes32 allocationClaimRoot;
        uint256 entitlementCount;
        uint256 exactEntitlementSum;
        uint256 activatedTotal;
        uint8 minimumProofMode;
        bytes32 contributionSlicesRoot;
        uint256 contributionCount;
        uint256 lockCount;
        uint256 lockedTotal;
        bytes32 consentPolicyId;
        bytes32 activationProofPolicyId;
        uint256 proposalNonce;
        uint64 validAfter;
        uint64 expiresAt;
        uint64 maximumLockDuration;
    }

    error InvalidVerifier();
    error VerifierCodeHashMismatch(bytes32 expected, bytes32 actual);
    error InvalidProgramIdentity();
    error UnauthorizedController(address caller);
    error WrongChain(uint256 expected, uint256 actual);
    error InvalidProposalContext();
    error InvalidPublicValuesLength(uint256 actual);
    error PublicValueMismatch(uint8 index, bytes32 expected, bytes32 actual);
    error PublicValueAmountMismatch(uint8 index, uint256 expected, uint256 actual);

    constructor(ISP1Verifier verifier_, bytes32 verifierCodeHash_, bytes32 programVKey_, bytes32 programElfSha256_) {
        if (address(verifier_) == address(0) || address(verifier_).code.length == 0) revert InvalidVerifier();
        bytes32 observedCodeHash = address(verifier_).codehash;
        if (verifierCodeHash_ == bytes32(0) || observedCodeHash != verifierCodeHash_) {
            revert VerifierCodeHashMismatch(verifierCodeHash_, observedCodeHash);
        }
        if (programVKey_ == bytes32(0) || programElfSha256_ == bytes32(0)) revert InvalidProgramIdentity();
        verifier = verifier_;
        verifierCodeHash = verifierCodeHash_;
        programVKey = programVKey_;
        programElfSha256 = programElfSha256_;
        verifierIdentity = keccak256(
            abi.encode(PUBLIC_VALUES_SCHEMA, address(verifier_), observedCodeHash, programVKey_, programElfSha256_)
        );
    }

    /// @notice Verify the candidate SP1 statement and bind it to a proposal context.
    /// @dev The caller must be the controller named in the context. The returned
    ///      digest excludes proposalDigest to avoid a commitment cycle. A controller
    ///      may include this digest in its proposal digest, then store it once before
    ///      registering any contribution locks.
    function verifyAdmission(bytes calldata proof, bytes calldata publicValues, ProposalContext calldata context)
        external
        view
        returns (bytes32 admissionStatementDigest)
    {
        if (msg.sender != context.controller) revert UnauthorizedController(msg.sender);
        if (context.chainId != block.chainid) revert WrongChain(context.chainId, block.chainid);
        _validateContext(context);
        PublicValues memory values = _decode(publicValues);

        verifier.verifyProof(programVKey, publicValues, proof);

        _requireHash(2, context.exactVerificationInputRoot, values.exactVerificationInputRoot);
        _requireHash(3, context.allocatorRequestRoot, values.allocatorRequestRoot);
        _requireHash(4, context.allocatorResultRoot, values.allocatorResultRoot);
        _requireHash(5, context.economicAllocationRoot, values.economicAllocationRoot);
        _requireHash(6, context.beneficiaryMapRoot, values.beneficiaryMapRoot);
        _requireHash(7, context.entitlementTableRoot, values.entitlementTableRoot);
        _requireHash(8, context.allocationClaimRoot, values.allocationClaimRoot);
        _requireAmount(9, context.entitlementCount, values.entitlementCount);
        _requireAmount(10, context.activatedTotal, values.exactTotal);
        bytes32 executionContextRoot = keccak256(
            abi.encode(
                EXECUTION_CONTEXT_DOMAIN,
                context.economicProfileId,
                context.allocationId,
                context.sourceAssetIdHash,
                uint256(context.baseUnitScale),
                context.allocatorPolicyId,
                context.entitlementProfileId,
                context.deploymentProfileId,
                context.chainId,
                context.chainInstanceRoot,
                context.controller,
                context.settlement,
                context.token,
                context.operationId,
                context.deploymentId,
                context.policyProfile,
                uint256(context.minimumProofMode),
                context.activatedTotal
            )
        );
        _requireHash(11, executionContextRoot, values.executionContextRoot);
        _requireAmount(12, context.minimumProofMode, values.minimumProofMode);
        bytes32 contextRoot = keccak256(abi.encode(CONTEXT_DOMAIN, context));
        _requireHash(13, contextRoot, values.proposalContextRoot);
        if (
            context.exactEntitlementSum != context.activatedTotal || context.lockedTotal != context.activatedTotal
                || context.lockCount != context.contributionCount
        ) {
            revert InvalidProposalContext();
        }

        admissionStatementDigest = keccak256(
            abi.encode(STATEMENT_DOMAIN, PUBLIC_VALUES_SCHEMA, verifierIdentity, contextRoot, keccak256(publicValues))
        );
    }

    function decodePublicValues(bytes calldata publicValues) external pure returns (PublicValues memory) {
        return _decode(publicValues);
    }

    function _decode(bytes calldata publicValues) private pure returns (PublicValues memory values) {
        if (publicValues.length != PUBLIC_VALUES_LENGTH) revert InvalidPublicValuesLength(publicValues.length);
        values = abi.decode(publicValues, (PublicValues));
        _requireHash(0, FAIRNESS_SPEC_ROOT, values.fairnessSpecRoot);
        _requireHash(1, CONFORMANCE_CORPUS_ROOT, values.conformanceCorpusRoot);
    }

    function _validateContext(ProposalContext calldata context) private pure {
        if (
            context.controller == address(0) || context.settlement == address(0) || context.token == address(0)
                || context.operationId == bytes32(0) || context.reservePolicyRoot == bytes32(0)
                || context.chainInstanceRoot == bytes32(0) || context.sourceAssetIdHash == bytes32(0)
                || context.economicProfileId != ECONOMIC_PROFILE_ID || context.allocatorPolicyId != ALLOCATOR_POLICY_ID
                || context.entitlementProfileId != ENTITLEMENT_PROFILE_ID
                || context.deploymentProfileId != DEPLOYMENT_PROFILE_ID
                || context.admissionProfileId != ADMISSION_PROFILE_ID || context.deploymentProfileId == bytes32(0)
                || context.deploymentId == bytes32(0) || context.allocationId == bytes32(0)
                || context.policyProfile == bytes32(0) || context.economicAllocationRoot == bytes32(0)
                || context.exactVerificationInputRoot == bytes32(0) || context.allocatorRequestRoot == bytes32(0)
                || context.allocatorResultRoot == bytes32(0) || context.beneficiaryMapRoot == bytes32(0)
                || context.entitlementTableRoot == bytes32(0) || context.allocationClaimRoot == bytes32(0)
                || context.entitlementCount == 0 || context.activatedTotal == 0
                || context.contributionSlicesRoot == bytes32(0) || context.contributionCount == 0
                || context.lockCount == 0 || context.consentPolicyId == bytes32(0)
                || context.activationProofPolicyId == bytes32(0) || context.minimumProofMode > 1
                || context.maximumLockDuration == 0 || context.expiresAt <= context.validAfter
                || uint256(context.expiresAt) - uint256(context.validAfter) > context.maximumLockDuration
        ) revert InvalidProposalContext();
    }

    function _requireHash(uint8 index, bytes32 expected, bytes32 actual) private pure {
        if (expected != actual) revert PublicValueMismatch(index, expected, actual);
    }

    function _requireAmount(uint8 index, uint256 expected, uint256 actual) private pure {
        if (expected != actual) {
            revert PublicValueAmountMismatch(index, expected, actual);
        }
    }
}
