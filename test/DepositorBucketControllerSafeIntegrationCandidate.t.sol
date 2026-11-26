// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Safe} from "../lib/safe-smart-account/contracts/Safe.sol";
import {Enum} from "../lib/safe-smart-account/contracts/libraries/Enum.sol";
import {SafeProxy} from "../lib/safe-smart-account/contracts/proxies/SafeProxy.sol";
import {SafeProxyFactory} from "../lib/safe-smart-account/contracts/proxies/SafeProxyFactory.sol";
import {BucketAdmissionV2Candidate} from "../src/applications/pro-rata/BucketAdmissionV2Candidate.sol";
import {
    DepositorBucketControllerV1Candidate,
    IERC20ExactCandidate,
    IProRataSettlementV2Candidate
} from "../src/applications/pro-rata/DepositorBucketControllerV1Candidate.sol";
import {ISP1Verifier} from "../src/verification/interfaces/ISP1Verifier.sol";
import {
    BucketControllerTokenMock,
    BucketControllerSettlementMock,
    BucketAdmissionVerifierMock
} from "./DepositorBucketControllerV1Candidate.t.sol";

/// @dev Source-level integration against the pinned Safe release. Safe is compiled
///      with this repository's test compiler, so this is not deployed-code qualification.
contract DepositorBucketControllerSafeIntegrationCandidateTest is Test {
    uint256 private constant OWNER_KEY_A = 0xA11CE;
    uint256 private constant OWNER_KEY_B = 0xB0B;
    uint256 private constant OWNER_KEY_C = 0xC0FFEE;
    address private constant SENTINEL = address(1);
    bytes32 private constant VKEY = keccak256("safe-test-vkey");
    bytes32 private constant ELF = keccak256("safe-test-elf");
    bytes private constant PROOF = hex"01020304";
    bytes32 private constant GENESIS = bytes32(uint256(0x3333));
    bytes32 private constant RESERVE_POLICY = keccak256("safe-test-reserve");
    bytes32 private constant CONSENT_POLICY = keccak256("safe-test-consent");
    bytes32 private constant ACTIVATION_POLICY = keccak256("safe-test-activation");
    bytes32 private constant CONTRIBUTION_ID = keccak256("safe-test-contribution");

    Safe private safe;
    address private firstOwner;
    address private secondOwner;
    BucketControllerTokenMock private token;
    BucketControllerSettlementMock private settlement;
    BucketAdmissionV2Candidate private admission;
    DepositorBucketControllerV1Candidate private controller;
    BucketAdmissionV2Candidate.ProposalContext private context;
    bytes private publicValues;

    function setUp() external {
        Safe singleton = new Safe();
        SafeProxyFactory factory = new SafeProxyFactory();
        address ownerA = vm.addr(OWNER_KEY_A);
        address ownerB = vm.addr(OWNER_KEY_B);
        (firstOwner, secondOwner) = ownerA < ownerB ? (ownerA, ownerB) : (ownerB, ownerA);
        address[] memory owners = new address[](2);
        owners[0] = firstOwner;
        owners[1] = secondOwner;
        bytes memory initializer = abi.encodeCall(
            Safe.setup, (owners, 2, address(0), bytes(""), address(0), address(0), 0, payable(address(0)))
        );
        SafeProxy proxy = factory.createProxyWithNonce(address(singleton), initializer, 7);
        safe = Safe(payable(address(proxy)));

        token = new BucketControllerTokenMock();
        BucketAdmissionVerifierMock verifier = new BucketAdmissionVerifierMock(VKEY, keccak256(PROOF));
        admission =
            new BucketAdmissionV2Candidate(ISP1Verifier(address(verifier)), address(verifier).codehash, VKEY, ELF);

        uint256 controllerNonce = vm.getNonce(address(this)) + 1;
        address predictedController = vm.computeCreateAddress(address(this), controllerNonce);
        settlement =
            new BucketControllerSettlementMock(predictedController, GENESIS, admission.ENTITLEMENT_PROFILE_ID());
        controller = new DepositorBucketControllerV1Candidate(
            IERC20ExactCandidate(address(token)),
            IProRataSettlementV2Candidate(address(settlement)),
            admission,
            address(safe),
            RESERVE_POLICY,
            CONSENT_POLICY,
            ACTIVATION_POLICY,
            address(token).codehash,
            address(safe).codehash,
            address(settlement).codehash,
            address(admission).codehash,
            1_000,
            32,
            4_096
        );

        context = _context(address(controller));
        publicValues = abi.encode(_publicValues(context));
    }

    function testActualSafeThresholdAuthorizesAdmissionAndCancellation() external {
        token.mint(firstOwner, 10);
        vm.startPrank(firstOwner);
        token.approve(address(controller), 10);
        controller.deposit(CONTRIBUTION_ID, 10);
        vm.stopPrank();

        DepositorBucketControllerV1Candidate.ContributionSliceV1 memory slice =
            DepositorBucketControllerV1Candidate.ContributionSliceV1({
                contributionId: CONTRIBUTION_ID,
                depositor: firstOwner,
                token: address(token),
                controller: address(controller),
                sliceIndex: 0,
                amountToLock: 10,
                expectedContributionRevision: 1,
                consentNonce: 0,
                consentExpiry: context.expiresAt
            });
        bytes32[] memory sliceLeaves = new bytes32[](1);
        sliceLeaves[0] = controller.contributionSliceLeaf(slice);
        context.contributionSlicesRoot = controller.contributionSlicesRoot(sliceLeaves, 10);
        publicValues = abi.encode(_publicValues(context));

        bytes memory admissionCall = abi.encodeCall(controller.admitProposal, (context, PROOF, publicValues));

        vm.expectRevert(
            abi.encodeWithSelector(DepositorBucketControllerV1Candidate.Unauthorized.selector, address(this))
        );
        controller.admitProposal(context, PROOF, publicValues);

        bytes memory oneSignature = _safeSignatures(address(controller), admissionCall, OWNER_KEY_A);
        vm.expectRevert();
        safe.execTransaction(
            address(controller),
            0,
            admissionCall,
            Enum.Operation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            oneSignature
        );
        assertFalse(controller.usedOperationId(context.operationId));

        bytes memory thresholdSignatures = _safeSignatures(address(controller), admissionCall, OWNER_KEY_A, OWNER_KEY_B);
        vm.recordLogs();
        bool success = safe.execTransaction(
            address(controller),
            0,
            admissionCall,
            Enum.Operation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            thresholdSignatures
        );
        assertTrue(success);
        assertTrue(controller.usedOperationId(context.operationId));
        bytes32 digest = _admittedDigest(vm.getRecordedLogs());
        assertEq(
            uint256(controller.getProposal(digest).state),
            uint256(DepositorBucketControllerV1Candidate.ProposalState.Admitted)
        );

        vm.prank(firstOwner);
        controller.registerContributionSlice(digest, slice, new bytes32[](0));
        DepositorBucketControllerV1Candidate.Proposal memory proposal = controller.getProposal(digest);
        assertEq(proposal.registeredCount, 1);
        assertEq(proposal.registeredAmount, 10);
        (DepositorBucketControllerV1Candidate.Credit memory credit, uint256 available) =
            controller.contributionOf(firstOwner, CONTRIBUTION_ID);
        assertEq(credit.lockedAmount, 10);
        assertEq(available, 0);

        bytes memory thresholdCall = abi.encodeCall(safe.changeThreshold, (1));
        success = safe.execTransaction(
            address(safe),
            0,
            thresholdCall,
            Enum.Operation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            _safeSignatures(address(safe), thresholdCall, OWNER_KEY_A, OWNER_KEY_B)
        );
        assertTrue(success);
        assertEq(safe.getThreshold(), 1);

        address removedOwner = vm.addr(OWNER_KEY_B);
        address addedOwner = vm.addr(OWNER_KEY_C);
        address previousOwner = removedOwner == firstOwner ? SENTINEL : firstOwner;
        bytes memory membershipCall = abi.encodeCall(safe.swapOwner, (previousOwner, removedOwner, addedOwner));
        success = safe.execTransaction(
            address(safe),
            0,
            membershipCall,
            Enum.Operation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            _safeSignatures(address(safe), membershipCall, OWNER_KEY_A)
        );
        assertTrue(success);
        assertTrue(safe.isOwner(addedOwner));
        assertFalse(safe.isOwner(removedOwner));
        assertEq(
            uint256(controller.getProposal(digest).state),
            uint256(DepositorBucketControllerV1Candidate.ProposalState.Admitted)
        );

        (credit, available) = controller.contributionOf(firstOwner, CONTRIBUTION_ID);
        assertEq(credit.lockedAmount, 10);
        assertEq(available, 0);

        bytes memory cancellationCall = abi.encodeCall(controller.cancelProposal, (digest));
        bytes memory removedOwnerSignatures = _safeSignatures(address(controller), cancellationCall, OWNER_KEY_B);
        vm.expectRevert();
        safe.execTransaction(
            address(controller),
            0,
            cancellationCall,
            Enum.Operation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            removedOwnerSignatures
        );
        success = safe.execTransaction(
            address(controller),
            0,
            cancellationCall,
            Enum.Operation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            _safeSignatures(address(controller), cancellationCall, OWNER_KEY_C)
        );
        assertTrue(success);
        assertEq(
            uint256(controller.getProposal(digest).state),
            uint256(DepositorBucketControllerV1Candidate.ProposalState.Cancelled)
        );
        (, available) = controller.contributionOf(firstOwner, CONTRIBUTION_ID);
        assertEq(available, 10, "current Safe cancellation releases the accepted depositor lock");
        uint256 ownerBalanceBefore = token.balanceOf(firstOwner);
        vm.prank(firstOwner);
        controller.refund(CONTRIBUTION_ID, 10);
        assertEq(token.balanceOf(firstOwner), ownerBalanceBefore + 10);
        assertEq(controller.totalCreditedLiability(), 0);
    }

    function _safeSignatures(address to, bytes memory data, uint256 keyA)
        private
        view
        returns (bytes memory signatures)
    {
        bytes32 txHash = _safeTxHash(to, data);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keyA, txHash);
        signatures = abi.encodePacked(r, s, v);
    }

    function _safeSignatures(address to, bytes memory data, uint256 keyA, uint256 keyB)
        private
        view
        returns (bytes memory signatures)
    {
        bytes32 txHash = _safeTxHash(to, data);
        uint256 firstKey = vm.addr(keyA) < vm.addr(keyB) ? keyA : keyB;
        uint256 secondKey = firstKey == keyA ? keyB : keyA;
        (uint8 v1, bytes32 r1, bytes32 s1) = vm.sign(firstKey, txHash);
        (uint8 v2, bytes32 r2, bytes32 s2) = vm.sign(secondKey, txHash);
        signatures = abi.encodePacked(r1, s1, v1, r2, s2, v2);
    }

    function _admittedDigest(Vm.Log[] memory logs) private view returns (bytes32 digest) {
        bytes32 admittedTopic = keccak256("ProposalAdmitted(bytes32,bytes32,bytes32)");
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter == address(controller) && logs[i].topics.length == 3
                    && logs[i].topics[0] == admittedTopic
            ) {
                return logs[i].topics[1];
            }
        }
        revert("proposal admission event missing");
    }

    function _safeTxHash(address to, bytes memory data) private view returns (bytes32) {
        return safe.getTransactionHash(
            to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), safe.nonce()
        );
    }

    function _context(address controllerAddress)
        private
        view
        returns (BucketAdmissionV2Candidate.ProposalContext memory c)
    {
        c.chainId = block.chainid;
        c.controller = controllerAddress;
        c.settlement = address(settlement);
        c.operationId = keccak256("safe-threshold-operation");
        c.reservePolicyRoot = RESERVE_POLICY;
        c.chainInstanceRoot = GENESIS;
        c.token = address(token);
        c.sourceAssetIdHash = keccak256("safe-test-asset");
        c.baseUnitScale = 6;
        c.economicProfileId = keccak256("bucket-economic.candidate.v1");
        c.allocatorPolicyId = keccak256("portable-pro-rata-allocation.v1");
        c.entitlementProfileId = keccak256("prf.pro-rata-entitlement.deployment-scoped.v2");
        c.admissionProfileId = keccak256("bucket-admission.candidate.v7");
        c.deploymentProfileId = keccak256("bucket-execution.candidate.v1");
        c.deploymentId = bytes32(uint256(0x2222));
        c.allocationId = keccak256("safe-threshold-allocation");
        c.policyProfile = bytes32(uint256(0x3333));
        c.economicAllocationRoot = bytes32(uint256(0x4444));
        c.exactVerificationInputRoot = bytes32(uint256(0x5555));
        c.allocatorRequestRoot = bytes32(uint256(0x6666));
        c.allocatorResultRoot = bytes32(uint256(0x7777));
        c.beneficiaryMapRoot = bytes32(uint256(0x8888));
        c.entitlementTableRoot = bytes32(uint256(0x9999));
        c.allocationClaimRoot = bytes32(uint256(0xaaaa));
        c.entitlementCount = 1;
        c.exactEntitlementSum = 10;
        c.activatedTotal = 10;
        c.minimumProofMode = 0;
        c.contributionSlicesRoot = keccak256("safe-test-slices");
        c.contributionCount = 1;
        c.lockCount = 1;
        c.lockedTotal = 10;
        c.consentPolicyId = CONSENT_POLICY;
        c.activationProofPolicyId = ACTIVATION_POLICY;
        c.proposalNonce = 1;
        c.validAfter = uint64(block.timestamp);
        c.expiresAt = uint64(block.timestamp + 500);
        c.maximumLockDuration = 1_000;
    }

    function _publicValues(BucketAdmissionV2Candidate.ProposalContext memory c)
        private
        pure
        returns (BucketAdmissionV2Candidate.PublicValues memory values)
    {
        values = BucketAdmissionV2Candidate.PublicValues({
            fairnessSpecRoot: 0xe0650cf27f9ba13f2c1799ad0ee09ba79214edd1b80a625b5e63f75a7bc5c7f4,
            conformanceCorpusRoot: 0xa6d723b27f154d6981cc41a7837ef7a9278ed3265eb98e4a480871845c5b97c1,
            exactVerificationInputRoot: c.exactVerificationInputRoot,
            allocatorRequestRoot: c.allocatorRequestRoot,
            allocatorResultRoot: c.allocatorResultRoot,
            economicAllocationRoot: c.economicAllocationRoot,
            beneficiaryMapRoot: c.beneficiaryMapRoot,
            entitlementTableRoot: c.entitlementTableRoot,
            allocationClaimRoot: c.allocationClaimRoot,
            entitlementCount: c.entitlementCount,
            exactTotal: c.activatedTotal,
            executionContextRoot: keccak256(
                abi.encode(
                    keccak256("prf.bucket-execution-context.candidate.v1"),
                    c.economicProfileId,
                    c.allocationId,
                    c.sourceAssetIdHash,
                    uint256(c.baseUnitScale),
                    c.allocatorPolicyId,
                    c.entitlementProfileId,
                    c.deploymentProfileId,
                    c.chainId,
                    c.chainInstanceRoot,
                    c.controller,
                    c.settlement,
                    c.token,
                    c.operationId,
                    c.deploymentId,
                    c.policyProfile,
                    uint256(c.minimumProofMode),
                    c.activatedTotal
                )
            ),
            minimumProofMode: c.minimumProofMode,
            proposalContextRoot: keccak256(
                abi.encode(keccak256("prf/bucket-admission-proposal-context.candidate.v3"), c)
            )
        });
    }
}
