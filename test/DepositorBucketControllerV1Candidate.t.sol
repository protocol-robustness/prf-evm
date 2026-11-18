// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Test} from "forge-std/Test.sol";
import {BucketAdmissionV2Candidate} from "../src/applications/pro-rata/BucketAdmissionV2Candidate.sol";
import {
    DepositorBucketControllerV1Candidate,
    IERC20ExactCandidate,
    IProRataSettlementV2Candidate
} from "../src/applications/pro-rata/DepositorBucketControllerV1Candidate.sol";
import {ISP1Verifier} from "../src/verification/interfaces/ISP1Verifier.sol";

contract BucketControllerTokenMock is IERC20ExactCandidate {
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public override allowance;
    uint16 public feeBasisPoints;
    address public callbackTarget;
    bytes public callbackData;
    bool public callbackSucceeded;
    bool public failTransfers;
    bool public noReturnTransferFrom;

    function mint(address recipient, uint256 amount) external {
        balanceOf[recipient] += amount;
    }

    function setFee(uint16 fee) external {
        feeBasisPoints = fee;
    }

    function setCallback(address target, bytes calldata data) external {
        callbackTarget = target;
        callbackData = data;
    }

    function setFailTransfers(bool value) external {
        failTransfers = value;
    }

    function setNoReturnTransferFrom(bool value) external {
        noReturnTransferFrom = value;
    }

    function approve(address spender, uint256 amount) external override returns (bool) {
        if (failTransfers) return false;
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external override returns (bool) {
        if (failTransfers || balanceOf[msg.sender] < amount) return false;
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external override returns (bool) {
        if (failTransfers || balanceOf[from] < amount || allowance[from][msg.sender] < amount) return false;
        allowance[from][msg.sender] -= amount;
        _move(from, to, amount);
        if (callbackTarget != address(0)) {
            (callbackSucceeded,) = callbackTarget.call(callbackData);
        }
        if (noReturnTransferFrom) {
            assembly ("memory-safe") {
                return(0, 0)
            }
        }
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        balanceOf[from] -= amount;
        uint256 fee = amount * feeBasisPoints / 10_000;
        balanceOf[to] += amount - fee;
        if (fee != 0) balanceOf[address(0xdead)] += fee;
    }
}

    contract BucketControllerNonceBurner {}

    contract BucketControllerSettlementMock is IProRataSettlementV2Candidate {
        address public immutable override operationAuthority;
        bytes32 public immutable override chainInstanceGenesisRoot;
        mapping(bytes32 operationId => Operation) private _operations;
        mapping(address token => uint256 amount) public override totalCustodiedLiability;
        bool public failActivation;

        constructor(address authority, bytes32 genesisRoot) {
            operationAuthority = authority;
            chainInstanceGenesisRoot = genesisRoot;
        }

        function setFailActivation(bool value) external {
            failActivation = value;
        }

        function operation(bytes32 operationId) external view override returns (Operation memory) {
            return _operations[operationId];
        }

        function createOperation(
            bytes32 operationId,
            bytes32 allocationBindingRoot,
            bytes32 entitlementTableRoot,
            bytes32 allocationClaimRoot,
            bytes32 policyProfile,
            IERC20ExactCandidate token,
            uint256 amount,
            uint256 entitlementCount,
            ProofMode immutableMinimumProofMode
        ) external override {
            require(msg.sender == operationAuthority && _operations[operationId].status == Status.None);
            _operations[operationId] = Operation({
                status: Status.Created,
                allocationBindingRoot: allocationBindingRoot,
                entitlementTableRoot: entitlementTableRoot,
                allocationClaimRoot: allocationClaimRoot,
                policyProfile: policyProfile,
                token: address(token),
                fundingSource: address(0),
                amount: amount,
                entitlementCount: entitlementCount,
                claimedAmount: 0,
                claimedCount: 0,
                outstandingLiability: 0,
                immutableMinimumProofMode: immutableMinimumProofMode
            });
        }

        function fund(bytes32 operationId) external override {
            require(msg.sender == operationAuthority);
            Operation storage op = _operations[operationId];
            require(op.status == Status.Created);
            IERC20ExactCandidate(op.token).transferFrom(msg.sender, address(this), op.amount);
            op.status = Status.Funded;
            op.fundingSource = msg.sender;
            totalCustodiedLiability[op.token] += op.amount;
        }

        function activate(bytes32 operationId) external override {
            require(msg.sender == operationAuthority);
            require(!failActivation);
            Operation storage op = _operations[operationId];
            require(op.status == Status.Funded);
            op.status = Status.Activated;
            op.outstandingLiability = op.amount;
        }
    }

        contract BucketAdmissionVerifierMock is ISP1Verifier {
            bytes32 public immutable expectedVKey;
            bytes32 public immutable expectedProofHash;

            constructor(bytes32 vkey, bytes32 proofHash) {
                expectedVKey = vkey;
                expectedProofHash = proofHash;
            }

            function verifyProof(bytes32 programVKey, bytes calldata, bytes calldata proof) external view override {
                require(programVKey == expectedVKey && keccak256(proof) == expectedProofHash, "invalid proof");
            }
        }

        contract DepositorBucketControllerV1CandidateTest is Test {
            bytes32 private constant SLICE_LEAF_DOMAIN = keccak256(
                "prf.depositor-bucket-contribution-slice.candidate.v1"
            );
            bytes32 private constant SLICE_NODE_DOMAIN = keccak256(
                "prf.depositor-bucket-contribution-node.candidate.v1"
            );
            bytes32 private constant SLICE_ROOT_DOMAIN = keccak256(
                "prf.depositor-bucket-contribution-root.candidate.v1"
            );
            bytes32 private constant VKEY = keccak256("test-vkey");
            bytes32 private constant ELF = keccak256("test-elf");
            bytes private constant PROOF = hex"01020304";
            bytes32 private constant GENESIS = 0x3333333333333333333333333333333333333333333333333333333333333333;
            bytes32 private constant RESERVE_POLICY = keccak256("reserve-policy");
            bytes32 private constant CONSENT_POLICY = keccak256("direct-slice-consent-v1");
            bytes32 private constant ACTIVATION_POLICY = keccak256("activation-proof-policy-v1");
            bytes32 private constant OPERATION = keccak256("operation-v1");
            bytes32 private constant CONTRIBUTION_A = keccak256("contribution-a");
            bytes32 private constant CONTRIBUTION_B = keccak256("contribution-b");
            uint256 private constant ACTIVATED_AMOUNT = 100;
            uint64 private constant LOCK_DURATION = 1_000;
            address private constant OWNER_A = address(0xA11CE);
            address private constant OWNER_B = address(0xB0B);

            BucketControllerTokenMock private token;
            BucketControllerSettlementMock private settlement;
            BucketAdmissionV2Candidate private admission;
            DepositorBucketControllerV1Candidate private controller;
            BucketAdmissionV2Candidate.ProposalContext private context;
            bytes private publicValues;
            bytes32 private digest;
            DepositorBucketControllerV1Candidate.ContributionSliceV1 private sliceA;
            DepositorBucketControllerV1Candidate.ContributionSliceV1 private sliceB;
            bytes32 private leafA;
            bytes32 private leafB;

            function setUp() external {
                token = new BucketControllerTokenMock();
                uint256 settlementNonce = vm.getNonce(address(this));
                address predictedController = vm.computeCreateAddress(address(this), settlementNonce + 3);
                settlement = new BucketControllerSettlementMock(predictedController, GENESIS);

                uint64 expiry = uint64(block.timestamp + LOCK_DURATION);
                sliceA = DepositorBucketControllerV1Candidate.ContributionSliceV1({
                    contributionId: CONTRIBUTION_A,
                    depositor: OWNER_A,
                    token: address(token),
                    controller: predictedController,
                    sliceIndex: 0,
                    amountToLock: 60,
                    expectedContributionRevision: 1,
                    consentNonce: 0,
                    consentExpiry: expiry
                });
                sliceB = DepositorBucketControllerV1Candidate.ContributionSliceV1({
                    contributionId: CONTRIBUTION_B,
                    depositor: OWNER_B,
                    token: address(token),
                    controller: predictedController,
                    sliceIndex: 1,
                    amountToLock: 40,
                    expectedContributionRevision: 1,
                    consentNonce: 0,
                    consentExpiry: expiry
                });
                leafA = _sliceLeaf(sliceA);
                leafB = _sliceLeaf(sliceB);
                bytes32 contributionRoot = keccak256(
                    abi.encode(
                        SLICE_ROOT_DOMAIN,
                        keccak256(abi.encode(SLICE_NODE_DOMAIN, leafA, leafB)),
                        uint256(2),
                        ACTIVATED_AMOUNT
                    )
                );
                context = _context(predictedController, expiry, contributionRoot);
                BucketAdmissionV2Candidate.PublicValues memory values = _publicValues(context);
                publicValues = abi.encode(values);
                BucketAdmissionVerifierMock verifier = new BucketAdmissionVerifierMock(VKEY, keccak256(PROOF));
                admission =
                    new BucketAdmissionV2Candidate(
                    ISP1Verifier(address(verifier)), address(verifier).codehash, VKEY, ELF
                );
                controller = new DepositorBucketControllerV1Candidate(
                    IERC20ExactCandidate(address(token)),
                    IProRataSettlementV2Candidate(address(settlement)),
                    admission,
                    RESERVE_POLICY,
                    CONSENT_POLICY,
                    ACTIVATION_POLICY,
                    address(token).codehash,
                    address(settlement).codehash,
                    address(admission).codehash,
                    LOCK_DURATION,
                    32,
                    4_096
                );
                assertEq(
                    address(controller),
                    predictedController,
                    "controller CREATE prediction must match settlement authority"
                );
                assertEq(context.controller, predictedController);
                _deposit(OWNER_A, CONTRIBUTION_A, 100);
                _deposit(OWNER_B, CONTRIBUTION_B, 40);
                digest = controller.admitProposal(context, PROOF, publicValues);
            }

            function testPartialRefundPreservesLockAndActivationIsAtomic() external {
                _registerBoth();
                (,, uint256 availableA) = _credit(CONTRIBUTION_A);
                assertEq(availableA, 40);
                vm.prank(OWNER_A);
                controller.refund(CONTRIBUTION_A, 40);
                vm.expectRevert(
                    abi.encodeWithSelector(
                        DepositorBucketControllerV1Candidate.InsufficientAvailableCredit.selector, 0, 1
                    )
                );
                vm.prank(OWNER_A);
                controller.refund(CONTRIBUTION_A, 1);

                vm.prank(address(0xCA11));
                controller.activate(digest);
                IProRataSettlementV2Candidate.Operation memory op = settlement.operation(OPERATION);
                assertEq(uint256(op.status), uint256(IProRataSettlementV2Candidate.Status.Activated));
                assertEq(op.amount, ACTIVATED_AMOUNT);
                assertEq(op.outstandingLiability, ACTIVATED_AMOUNT);
                assertEq(token.balanceOf(address(controller)), 0);
                assertEq(token.balanceOf(address(settlement)), ACTIVATED_AMOUNT);
                assertEq(token.allowance(address(controller), address(settlement)), 0);
                assertEq(controller.totalCreditedLiability(), 0);
                assertEq(settlement.totalCustodiedLiability(address(token)), ACTIVATED_AMOUNT);
                vm.expectRevert(
                    abi.encodeWithSelector(
                        DepositorBucketControllerV1Candidate.InsufficientAvailableCredit.selector, 0, 1
                    )
                );
                vm.prank(OWNER_A);
                controller.refund(CONTRIBUTION_A, 1);
            }

            function testAnyoneCanAdmitVerifiedProposalWithoutLockingDepositorCredit() external {
                uint256 liabilityBefore = controller.totalCreditedLiability();
                BucketAdmissionV2Candidate.ProposalContext memory permissionlessContext = context;
                permissionlessContext.operationId = keccak256("permissionless-operation");
                permissionlessContext.proposalNonce = 2;
                bytes memory permissionlessValues = abi.encode(_publicValues(permissionlessContext));

                vm.prank(address(0xBAD));
                bytes32 admittedDigest = controller.admitProposal(permissionlessContext, PROOF, permissionlessValues);

                assertTrue(admittedDigest != digest);
                assertEq(controller.totalCreditedLiability(), liabilityBefore);
                assertEq(controller.getProposal(admittedDigest).registeredCount, 0);
                (,, uint256 availableA) = _credit(CONTRIBUTION_A);
                assertEq(availableA, 100);
            }

            function testModifiedContextCannotConsumeOperationIdOrNonce() external {
                BucketAdmissionV2Candidate.ProposalContext memory intendedContext = context;
                intendedContext.operationId = keccak256("front-run-protected-operation");
                intendedContext.proposalNonce = 2;
                BucketAdmissionV2Candidate.PublicValues memory intendedValues = _publicValues(intendedContext);
                bytes memory authorizedPublicValues = abi.encode(intendedValues);

                BucketAdmissionV2Candidate.ProposalContext memory frontRunContext =
                    abi.decode(abi.encode(intendedContext), (BucketAdmissionV2Candidate.ProposalContext));
                frontRunContext.contributionSlicesRoot = keccak256("attacker-selected-slices");
                frontRunContext.proposalNonce = 3;
                frontRunContext.validAfter++;

                vm.expectRevert(
                    abi.encodeWithSelector(
                        BucketAdmissionV2Candidate.PublicValueMismatch.selector,
                        uint8(13),
                        keccak256(
                            abi.encode(keccak256("prf/bucket-admission-proposal-context.candidate.v3"), frontRunContext)
                        ),
                        intendedValues.proposalContextRoot
                    )
                );
                vm.prank(address(0xBAD));
                controller.admitProposal(frontRunContext, PROOF, authorizedPublicValues);

                assertFalse(controller.usedOperationId(intendedContext.operationId));
                assertFalse(controller.usedProposalNonce(intendedContext.proposalNonce));
                assertFalse(controller.usedProposalNonce(frontRunContext.proposalNonce));

                bytes32 intendedDigest = controller.admitProposal(intendedContext, PROOF, authorizedPublicValues);
                assertTrue(controller.usedOperationId(intendedContext.operationId));
                assertTrue(controller.usedProposalNonce(intendedContext.proposalNonce));
                assertEq(uint256(controller.getProposal(intendedDigest).state), uint256(1));
            }

            function testCopiedValidAdmissionMayReserveIdentifiersUntilExpiry() external {
                BucketAdmissionV2Candidate.ProposalContext memory copiedContext = context;
                copiedContext.operationId = keccak256("copied-valid-admission");
                copiedContext.proposalNonce = 2;
                bytes memory copiedPublicValues = abi.encode(_publicValues(copiedContext));

                vm.prank(address(0xBAD));
                bytes32 admittedDigest = controller.admitProposal(copiedContext, PROOF, copiedPublicValues);
                assertTrue(controller.usedOperationId(copiedContext.operationId));
                assertTrue(controller.usedProposalNonce(copiedContext.proposalNonce));

                vm.expectRevert(DepositorBucketControllerV1Candidate.InvalidProposal.selector);
                controller.admitProposal(copiedContext, PROOF, copiedPublicValues);
                assertEq(uint256(controller.getProposal(admittedDigest).state), uint256(1));

                vm.warp(copiedContext.expiresAt);
                controller.expireProposal(admittedDigest);
                assertFalse(controller.usedOperationId(copiedContext.operationId));
                assertFalse(controller.usedProposalNonce(copiedContext.proposalNonce));
            }

            function testDifferentDepositorCannotRegisterContributionSlice() external {
                bytes32[] memory siblings = new bytes32[](1);
                siblings[0] = leafB;
                vm.expectRevert(DepositorBucketControllerV1Candidate.InvalidContributionSlice.selector);
                vm.prank(OWNER_B);
                controller.registerContributionSlice(digest, sliceA, siblings);

                assertEq(controller.totalCreditedLiability(), 140);
                assertEq(controller.getProposal(digest).registeredCount, 0);
                (,, uint256 availableA) = _credit(CONTRIBUTION_A);
                assertEq(availableA, 100);
            }

            function testFuzzPartialRefundPreservesCreditConservation(uint8 requestedRefund) external {
                _registerBoth();
                uint256 refundAmount = bound(uint256(requestedRefund), 0, 40);
                if (refundAmount != 0) {
                    vm.prank(OWNER_A);
                    controller.refund(CONTRIBUTION_A, refundAmount);
                }

                (DepositorBucketControllerV1Candidate.Credit memory creditA, uint256 availableA) =
                    controller.contribution(CONTRIBUTION_A);
                assertEq(creditA.deposited, 100);
                assertEq(creditA.refunded, refundAmount);
                assertEq(creditA.consumed, 0);
                assertEq(creditA.lockedAmount, 60);
                assertEq(availableA, 40 - refundAmount);
                assertEq(creditA.deposited, creditA.refunded + creditA.consumed + creditA.lockedAmount + availableA);
                assertEq(controller.totalCreditedLiability(), 140 - refundAmount);
                assertEq(token.balanceOf(address(controller)), 140 - refundAmount);

                controller.activate(digest);
                (creditA, availableA) = controller.contribution(CONTRIBUTION_A);
                assertEq(creditA.deposited, 100);
                assertEq(creditA.refunded, refundAmount);
                assertEq(creditA.consumed, 60);
                assertEq(creditA.lockedAmount, 0);
                assertEq(availableA, 40 - refundAmount);
                assertEq(creditA.deposited, creditA.refunded + creditA.consumed + creditA.lockedAmount + availableA);
                assertEq(controller.totalCreditedLiability(), 40 - refundAmount);
                assertEq(token.balanceOf(address(controller)), 40 - refundAmount);
            }

            function testWithdrawalFirstMakesStaleSliceUnregistrable() external {
                vm.prank(OWNER_A);
                controller.refund(CONTRIBUTION_A, 10);
                bytes32[] memory siblings = new bytes32[](1);
                siblings[0] = leafB;
                vm.expectRevert(
                    abi.encodeWithSelector(
                        DepositorBucketControllerV1Candidate.StaleContributionRevision.selector, uint64(1), uint64(2)
                    )
                );
                vm.prank(OWNER_A);
                controller.registerContributionSlice(digest, sliceA, siblings);
            }

            function testConstructorRejectsStaleCreateAddressAfterNonceDrift() external {
                BucketControllerTokenMock driftToken = new BucketControllerTokenMock();
                uint256 settlementNonce = vm.getNonce(address(this));
                address staleController = vm.computeCreateAddress(address(this), settlementNonce + 1);
                BucketControllerSettlementMock driftSettlement = new BucketControllerSettlementMock(
                    staleController, GENESIS
                );
                new BucketControllerNonceBurner();

                vm.expectRevert(DepositorBucketControllerV1Candidate.InvalidConfiguration.selector);
                new DepositorBucketControllerV1Candidate(
                    IERC20ExactCandidate(address(driftToken)),
                    IProRataSettlementV2Candidate(address(driftSettlement)),
                    admission,
                    RESERVE_POLICY,
                    CONSENT_POLICY,
                    ACTIVATION_POLICY,
                    address(driftToken).codehash,
                    address(driftSettlement).codehash,
                    address(admission).codehash,
                    LOCK_DURATION,
                    32,
                    4_096
                );
            }

            function testShorterDepositorConsentCannotCreateLongerProposalLock() external {
                DepositorBucketControllerV1Candidate.ContributionSliceV1 memory shortConsentSlice = sliceA;
                shortConsentSlice.consentExpiry -= 1;
                bytes32[] memory leaves = new bytes32[](2);
                leaves[0] = controller.contributionSliceLeaf(shortConsentSlice);
                leaves[1] = leafB;

                BucketAdmissionV2Candidate.ProposalContext memory shortConsentContext = context;
                shortConsentContext.operationId = keccak256("short-consent-operation");
                shortConsentContext.proposalNonce = 2;
                shortConsentContext.contributionSlicesRoot = controller.contributionSlicesRoot(leaves, ACTIVATED_AMOUNT);
                bytes32 shortConsentDigest =
                    controller.admitProposal(shortConsentContext, PROOF, abi.encode(_publicValues(shortConsentContext)));
                bytes32[] memory siblings = new bytes32[](1);
                siblings[0] = leafB;

                vm.expectRevert(DepositorBucketControllerV1Candidate.InvalidContributionSlice.selector);
                vm.prank(OWNER_A);
                controller.registerContributionSlice(shortConsentDigest, shortConsentSlice, siblings);

                (,, uint256 availableA) = _credit(CONTRIBUTION_A);
                assertEq(availableA, 100);
                assertFalse(controller.sliceRegistered(shortConsentDigest, 0));
            }

            function testExpiredAdmissionReleasesOperationIdAndNonceForCorrectContext() external {
                BucketAdmissionV2Candidate.ProposalContext memory frontRunContext = context;
                frontRunContext.operationId = keccak256("front-run-operation");
                frontRunContext.proposalNonce = 2;
                frontRunContext.contributionSlicesRoot = keccak256("unusable-slice-root");
                frontRunContext.expiresAt = uint64(block.timestamp + 10);
                bytes32 frontRunDigest =
                    controller.admitProposal(frontRunContext, PROOF, abi.encode(_publicValues(frontRunContext)));
                assertTrue(controller.usedOperationId(frontRunContext.operationId));
                assertTrue(controller.usedProposalNonce(frontRunContext.proposalNonce));

                vm.warp(frontRunContext.expiresAt);
                controller.expireProposal(frontRunDigest);
                assertFalse(controller.usedOperationId(frontRunContext.operationId));
                assertFalse(controller.usedProposalNonce(frontRunContext.proposalNonce));

                BucketAdmissionV2Candidate.ProposalContext memory intendedContext = context;
                intendedContext.operationId = frontRunContext.operationId;
                intendedContext.proposalNonce = frontRunContext.proposalNonce;
                bytes32 intendedDigest =
                    controller.admitProposal(intendedContext, PROOF, abi.encode(_publicValues(intendedContext)));
                assertTrue(intendedDigest != frontRunDigest);
                assertEq(uint256(controller.getProposal(intendedDigest).state), uint256(1));
            }

            function testConcurrentProposalCannotReuseLockedCreditAndFreshConsentWorksAfterCancel() external {
                bytes32[] memory firstProof = new bytes32[](1);
                firstProof[0] = leafB;
                vm.prank(OWNER_A);
                controller.registerContributionSlice(digest, sliceA, firstProof);

                DepositorBucketControllerV1Candidate.ContributionSliceV1 memory secondSlice = sliceA;
                secondSlice.sliceIndex = 0;
                secondSlice.amountToLock = 40;
                secondSlice.consentNonce = 1;
                bytes32[] memory secondLeaves = new bytes32[](1);
                secondLeaves[0] = controller.contributionSliceLeaf(secondSlice);

                BucketAdmissionV2Candidate.ProposalContext memory secondContext = context;
                secondContext.operationId = keccak256("concurrent-operation");
                secondContext.proposalNonce = 2;
                secondContext.activatedTotal = 40;
                secondContext.exactEntitlementSum = 40;
                secondContext.lockedTotal = 40;
                secondContext.entitlementCount = 1;
                secondContext.contributionCount = 1;
                secondContext.lockCount = 1;
                secondContext.contributionSlicesRoot = controller.contributionSlicesRoot(secondLeaves, 40);
                bytes32 secondDigest = controller.admitProposal(
                    secondContext, PROOF, abi.encode(_publicValues(secondContext))
                );

                vm.expectRevert(
                    abi.encodeWithSelector(
                        DepositorBucketControllerV1Candidate.ContributionAlreadyLocked.selector, CONTRIBUTION_A
                    )
                );
                vm.prank(OWNER_A);
                controller.registerContributionSlice(secondDigest, secondSlice, new bytes32[](0));

                vm.prank(OWNER_A);
                controller.cancelProposal(digest);
                vm.prank(OWNER_A);
                controller.registerContributionSlice(secondDigest, secondSlice, new bytes32[](0));
                (,, uint256 availableA) = _credit(CONTRIBUTION_A);
                assertEq(availableA, 60);
                assertTrue(controller.sliceRegistered(secondDigest, 0));
            }

            function testFeeOnTransferDepositRollsBackAndCreatesNoCredit() external {
                token.setFee(1_000);
                token.mint(OWNER_A, 100);
                vm.startPrank(OWNER_A);
                token.approve(address(controller), 100);
                vm.expectRevert(DepositorBucketControllerV1Candidate.InvalidTokenTransfer.selector);
                controller.deposit(keccak256("fee-token-contribution"), 100);
                vm.stopPrank();

                assertEq(token.balanceOf(OWNER_A), 100);
                assertEq(token.balanceOf(address(controller)), 140);
                assertEq(controller.totalCreditedLiability(), 140);
                (DepositorBucketControllerV1Candidate.Credit memory credit,) =
                    controller.contribution(keccak256("fee-token-contribution"));
                assertEq(credit.owner, address(0));
            }

            function testReentrantTokenCallbackCannotRepeatActivation() external {
                _registerBoth();
                token.setCallback(address(controller), abi.encodeCall(controller.activate, (digest)));

                controller.activate(digest);

                assertFalse(token.callbackSucceeded());
                assertEq(
                    uint256(settlement.operation(OPERATION).status),
                    uint256(IProRataSettlementV2Candidate.Status.Activated)
                );
                assertEq(settlement.totalCustodiedLiability(address(token)), ACTIVATED_AMOUNT);
                assertEq(token.allowance(address(controller), address(settlement)), 0);
            }

            function testNoReturnTokenFundingFailsWithoutConsumingLocks() external {
                _registerBoth();
                token.setNoReturnTransferFrom(true);

                vm.expectRevert();
                controller.activate(digest);

                assertEq(
                    uint256(controller.getProposal(digest).state),
                    uint256(DepositorBucketControllerV1Candidate.ProposalState.Admitted)
                );
                assertEq(
                    uint256(settlement.operation(OPERATION).status), uint256(IProRataSettlementV2Candidate.Status.None)
                );
                assertEq(controller.totalCreditedLiability(), 140);
                assertEq(token.balanceOf(address(controller)), 140);
                assertEq(token.balanceOf(address(settlement)), 0);
                assertEq(token.allowance(address(controller), address(settlement)), 0);
                (,, uint256 availableA) = _credit(CONTRIBUTION_A);
                (,, uint256 availableB) = _credit(CONTRIBUTION_B);
                assertEq(availableA, 40);
                assertEq(availableB, 0);
            }

            function testRegistrationFirstBlocksLockedRefundAndExpiryNeedsNoCleanup() external {
                _registerBoth();
                vm.expectRevert(
                    abi.encodeWithSelector(
                        DepositorBucketControllerV1Candidate.InsufficientAvailableCredit.selector, 0, 1
                    )
                );
                vm.prank(OWNER_B);
                controller.refund(CONTRIBUTION_B, 1);

                vm.warp(context.expiresAt);
                vm.expectRevert(
                    abi.encodeWithSelector(
                        DepositorBucketControllerV1Candidate.ExpiredProposal.selector, context.expiresAt
                    )
                );
                controller.activate(digest);
                (,, uint256 availableA) = _credit(CONTRIBUTION_A);
                (,, uint256 availableB) = _credit(CONTRIBUTION_B);
                assertEq(availableA, 100);
                assertEq(availableB, 40);
                vm.prank(OWNER_A);
                controller.refund(CONTRIBUTION_A, 100);
                vm.prank(OWNER_B);
                controller.refund(CONTRIBUTION_B, 40);
                assertEq(controller.totalCreditedLiability(), 0);
                assertEq(token.balanceOf(address(controller)), 0);
            }

            function testOnlyRegisteredDepositorCanCancelAndEachOwnerCanRefund() external {
                vm.expectRevert(
                    abi.encodeWithSelector(DepositorBucketControllerV1Candidate.Unauthorized.selector, OWNER_A)
                );
                vm.prank(OWNER_A);
                controller.cancelProposal(digest);

                _registerBoth();
                vm.prank(address(0xBEEF));
                vm.expectRevert(
                    abi.encodeWithSelector(DepositorBucketControllerV1Candidate.Unauthorized.selector, address(0xBEEF))
                );
                controller.cancelProposal(digest);

                vm.prank(OWNER_A);
                controller.cancelProposal(digest);
                (,, uint256 availableA) = _credit(CONTRIBUTION_A);
                (,, uint256 availableB) = _credit(CONTRIBUTION_B);
                assertEq(availableA, 100, "cancelling depositor regains the full contribution");
                assertEq(availableB, 40, "other participant's registered lock also becomes available");

                vm.prank(OWNER_A);
                controller.refund(CONTRIBUTION_A, 100);
                vm.prank(OWNER_B);
                controller.refund(CONTRIBUTION_B, 40);
                assertEq(controller.totalCreditedLiability(), 0);
                assertEq(token.balanceOf(OWNER_A), 100);
                assertEq(token.balanceOf(OWNER_B), 40);
            }

            function testSettlementActivationFailureRollsBackConsumedLocksAndAllowance() external {
                _registerBoth();
                settlement.setFailActivation(true);
                vm.expectRevert();
                controller.activate(digest);
                assertEq(
                    uint256(controller.getProposal(digest).state),
                    uint256(DepositorBucketControllerV1Candidate.ProposalState.Admitted)
                );
                assertEq(
                    uint256(settlement.operation(OPERATION).status), uint256(IProRataSettlementV2Candidate.Status.None)
                );
                assertEq(controller.totalCreditedLiability(), 140);
                assertEq(token.balanceOf(address(controller)), 140);
                assertEq(token.allowance(address(controller), address(settlement)), 0);
                vm.expectRevert(
                    abi.encodeWithSelector(
                        DepositorBucketControllerV1Candidate.InsufficientAvailableCredit.selector, 40, 100
                    )
                );
                vm.prank(OWNER_A);
                controller.refund(CONTRIBUTION_A, 100);
            }

            function _registerBoth() private {
                bytes32[] memory proofA = new bytes32[](1);
                proofA[0] = leafB;
                vm.prank(OWNER_A);
                controller.registerContributionSlice(digest, sliceA, proofA);
                bytes32[] memory proofB = new bytes32[](1);
                proofB[0] = leafA;
                vm.prank(OWNER_B);
                controller.registerContributionSlice(digest, sliceB, proofB);
            }

            function _deposit(address owner, bytes32 contributionId, uint256 amount) private {
                token.mint(owner, amount);
                vm.startPrank(owner);
                token.approve(address(controller), amount);
                controller.deposit(contributionId, amount);
                vm.stopPrank();
            }

            function _credit(bytes32 contributionId)
                private
                view
                returns (address owner, uint256 revision, uint256 available)
            {
                (DepositorBucketControllerV1Candidate.Credit memory credit, uint256 available_) =
                    controller.contribution(contributionId);
                return (credit.owner, credit.revision, available_);
            }

            function _context(address controllerAddress, uint64 expiry, bytes32 slicesRoot)
                private
                view
                returns (BucketAdmissionV2Candidate.ProposalContext memory c)
            {
                c.chainId = block.chainid;
                c.controller = controllerAddress;
                c.settlement = address(settlement);
                c.operationId = OPERATION;
                c.reservePolicyRoot = RESERVE_POLICY;
                c.chainInstanceRoot = GENESIS;
                c.token = address(token);
                c.sourceAssetIdHash = keccak256(bytes(_sourceAssetId(address(token))));
                c.baseUnitScale = 6;
                c.economicProfileId = keccak256("bucket-economic.candidate.v1");
                c.allocatorPolicyId = keccak256("portable-pro-rata-allocation.v1");
                c.entitlementProfileId = keccak256("deployment-scoped-claim-v2.candidate.v2");
                c.admissionProfileId = keccak256("bucket-admission.candidate.v7");
                c.deploymentProfileId = keccak256("bucket-execution.candidate.v1");
                c.deploymentId = bytes32(uint256(0x2222));
                c.allocationId = keccak256("bucket-projection-v1");
                c.policyProfile = bytes32(uint256(0x3333));
                c.economicAllocationRoot = bytes32(uint256(0x4444));
                c.exactVerificationInputRoot = bytes32(uint256(0x5555));
                c.allocatorRequestRoot = bytes32(uint256(0x6666));
                c.allocatorResultRoot = bytes32(uint256(0x7777));
                c.beneficiaryMapRoot = bytes32(uint256(0x8888));
                c.entitlementTableRoot = bytes32(uint256(0x9999));
                c.allocationClaimRoot = bytes32(uint256(0xaaaa));
                c.entitlementCount = 2;
                c.exactEntitlementSum = ACTIVATED_AMOUNT;
                c.activatedTotal = ACTIVATED_AMOUNT;
                c.minimumProofMode = 0;
                c.contributionSlicesRoot = slicesRoot;
                c.contributionCount = 2;
                c.lockCount = 2;
                c.lockedTotal = ACTIVATED_AMOUNT;
                c.consentPolicyId = CONSENT_POLICY;
                c.activationProofPolicyId = ACTIVATION_POLICY;
                c.proposalNonce = 1;
                c.validAfter = uint64(block.timestamp);
                c.expiresAt = expiry;
                c.maximumLockDuration = LOCK_DURATION;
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

            function _sliceLeaf(DepositorBucketControllerV1Candidate.ContributionSliceV1 memory slice)
                private
                pure
                returns (bytes32)
            {
                return keccak256(
                    abi.encode(
                        SLICE_LEAF_DOMAIN,
                        slice.contributionId,
                        slice.depositor,
                        slice.token,
                        slice.controller,
                        slice.sliceIndex,
                        slice.amountToLock,
                        slice.expectedContributionRevision,
                        slice.consentNonce,
                        slice.consentExpiry
                    )
                );
            }

            function _sourceAssetId(address tokenAddress) private view returns (string memory) {
                return string.concat("eip155:", vm.toString(block.chainid), "/erc20:", _addressHex(tokenAddress));
            }

            function _addressHex(address account) private pure returns (string memory) {
                bytes16 alphabet = "0123456789abcdef";
                bytes20 value = bytes20(account);
                bytes memory output = new bytes(42);
                output[0] = "0";
                output[1] = "x";
                for (uint256 i; i < 20; i++) {
                    output[2 + i * 2] = alphabet[uint8(value[i] >> 4)];
                    output[3 + i * 2] = alphabet[uint8(value[i] & 0x0f)];
                }
                return string(output);
            }
        }
