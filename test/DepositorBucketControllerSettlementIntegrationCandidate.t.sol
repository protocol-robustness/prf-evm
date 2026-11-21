// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Test} from "forge-std/Test.sol";
import {ISP1Verifier} from "../src/verification/interfaces/ISP1Verifier.sol";
import {BucketAdmissionV2Candidate} from "../src/applications/pro-rata/BucketAdmissionV2Candidate.sol";
import {
    DepositorBucketControllerV1Candidate,
    IERC20ExactCandidate,
    IProRataSettlementV2Candidate
} from "../src/applications/pro-rata/DepositorBucketControllerV1Candidate.sol";
import {
    IProRataSettlementToken
} from "./fixtures/pro-rata-entitlement-settlement-v2-candidate/ProRataEntitlementSettlementV2.sol";
import {
    IPrfChainInstanceGenesis
} from "./fixtures/pro-rata-entitlement-settlement-v2-candidate/IPrfChainInstanceGenesis.sol";
import {
    IProRataProofModeSource
} from "./fixtures/pro-rata-entitlement-settlement-v2-candidate/IProRataProofModeSource.sol";
import {
    ProRataEntitlementSettlementV2 as CandidateSettlement
} from "./fixtures/pro-rata-entitlement-settlement-v2-candidate/ProRataEntitlementSettlementV2.sol";

contract BucketIntegrationToken is IERC20ExactCandidate, IProRataSettlementToken {
    mapping(address => uint256) public override(IERC20ExactCandidate, IProRataSettlementToken) balanceOf;
    mapping(address => mapping(address => uint256)) public override allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external override returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount)
        external
        override(IERC20ExactCandidate, IProRataSettlementToken)
        returns (bool)
    {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount)
        external
        override(IERC20ExactCandidate, IProRataSettlementToken)
        returns (bool)
    {
        uint256 permitted = allowance[from][msg.sender];
        require(permitted >= amount && balanceOf[from] >= amount, "transferFrom denied");
        allowance[from][msg.sender] = permitted - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

    contract ProRataEntitlementRedirectionCandidateTest is Test {
        bytes32 private constant GENESIS = 0x88c4d0ca7ce42120b8059a6a4f894be3a8d8c563e5d228b5fd067932fe2aad73;
        bytes32 private constant OPERATION = keccak256("bucket-real-settlement-integration-v1");
        bytes32 private constant POLICY_PROFILE = keccak256("bucket-integration-entitlement-policy");
        bytes32 private constant ECONOMIC_ROOT = keccak256("bucket-integration-economic-root");
        bytes32 private constant TABLE_ROOT_DOMAIN = keccak256("prf.pro-rata-entitlement.table-root.v2");
        bytes32 private constant TABLE_LEAF_DOMAIN = keccak256("prf.pro-rata-entitlement.table-leaf.v2");
        bytes32 private constant CLAIM_ROOT_DOMAIN = keccak256("prf.pro-rata-entitlement.claim-root.v2");
        bytes32 private constant CLAIM_LEAF_DOMAIN = keccak256("prf.pro-rata-entitlement.claim-leaf.v2");
        uint256 private constant AMOUNT = 11;

        function testRelayerCannotRedirectCommittedBeneficiary() external {
            BucketIntegrationToken token = new BucketIntegrationToken();
            BucketIntegrationGenesis genesis = new BucketIntegrationGenesis(GENESIS);
            BucketIntegrationProofModeSource proofModeSource = new BucketIntegrationProofModeSource();
            CandidateSettlement settlement = new CandidateSettlement(address(this), genesis, GENESIS, proofModeSource);
            CandidateSettlement.Opening memory opening = CandidateSettlement.Opening({
                index: 0,
                claimIdentity: keccak256("redirect-test-claim"),
                beneficiary: address(0xBEEF),
                amount: AMOUNT,
                salt: keccak256("redirect-test-salt")
            });
            bytes32 tableLeaf = _leaf(settlement, token, opening, true);
            bytes32 claimLeaf = _leaf(settlement, token, opening, false);
            settlement.createOperation(
                OPERATION,
                ECONOMIC_ROOT,
                _envelope(TABLE_ROOT_DOMAIN, tableLeaf),
                _envelope(CLAIM_ROOT_DOMAIN, claimLeaf),
                POLICY_PROFILE,
                IProRataSettlementToken(address(token)),
                AMOUNT,
                1,
                CandidateSettlement.ProofMode.Requested
            );
            token.mint(address(this), AMOUNT);
            token.approve(address(settlement), AMOUNT);
            settlement.fund(OPERATION);
            settlement.activate(OPERATION);

            CandidateSettlement.Opening memory redirected = CandidateSettlement.Opening({
                index: opening.index,
                claimIdentity: opening.claimIdentity,
                beneficiary: address(0xBAD),
                amount: opening.amount,
                salt: opening.salt
            });
            vm.expectRevert(CandidateSettlement.InvalidEntitlementProof.selector);
            vm.prank(address(0xCA11));
            settlement.withdraw(
                OPERATION,
                redirected,
                new bytes32[](0),
                false,
                new bytes32[](0),
                CandidateSettlement.ProofMode.Requested
            );
            assertEq(token.balanceOf(address(0xBAD)), 0);
            assertEq(settlement.totalCustodiedLiability(address(token)), AMOUNT);

            vm.prank(address(0xCA11));
            settlement.withdraw(
                OPERATION, opening, new bytes32[](0), false, new bytes32[](0), CandidateSettlement.ProofMode.Requested
            );
            assertEq(token.balanceOf(opening.beneficiary), AMOUNT);
            assertEq(settlement.totalCustodiedLiability(address(token)), 0);
        }

        function testDeploymentScopedEntitlementRootsV2GoldenVector() external pure {
            bytes32 profile = keccak256("prf.pro-rata-entitlement.deployment-scoped.v2");
            bytes32 operationId = 0x1f1cfe8670c20aaace011af83ca6696c433437a1fe08af3412db149a98fdc6c1;
            bytes32 allocationRoot = 0xbf72d0df6058ca6da6bf46e03cf78ed718bf7e03e2f49d8e64cb3c3785e0da54;
            bytes32 claimIdentity = 0xb5b9fbfeb4ea45a3fe9adf25ea127be5e7d97c8b8bf77a300eb7ef9fee0497a8;
            bytes32 policy = 0x1eee74b6e0eb61d2f7b766be3491edd29ce887787d198db66e185c0137875766;
            bytes32 salt = 0xc94c761414b92ee4452953aaa8e6fa42924b5ab41d558d94078be987aceebc92;
            bytes32 tableLeaf = keccak256(
                abi.encode(
                    profile,
                    TABLE_LEAF_DOMAIN,
                    uint256(31337),
                    GENESIS,
                    address(0x1234),
                    address(0x5678),
                    operationId,
                    allocationRoot,
                    uint256(0),
                    claimIdentity,
                    address(0xBEEF),
                    uint256(10),
                    policy,
                    uint256(1),
                    salt
                )
            );
            bytes32 claimLeaf = keccak256(
                abi.encode(
                    profile,
                    CLAIM_LEAF_DOMAIN,
                    uint256(31337),
                    GENESIS,
                    address(0x1234),
                    address(0x5678),
                    operationId,
                    allocationRoot,
                    uint256(0),
                    claimIdentity,
                    address(0xBEEF),
                    uint256(10),
                    policy,
                    uint256(1)
                )
            );
            bytes32 tableRoot = keccak256(abi.encode(TABLE_ROOT_DOMAIN, tableLeaf, uint256(1), uint256(10)));
            bytes32 claimRoot = keccak256(abi.encode(CLAIM_ROOT_DOMAIN, claimLeaf, uint256(1), uint256(10)));
            assertEq(tableRoot, 0x4abd76afae618f562a6b9abbf9f2c466a33d170a66838ea36bb1d41ce0b4caf5);
            assertEq(claimRoot, 0x1a145db3f34d6c1a7df3033c137bbe5b1f2a70e89dac8820fce2e9ba5597ddbb);
        }

        function _leaf(
            CandidateSettlement settlement,
            BucketIntegrationToken token,
            CandidateSettlement.Opening memory opening,
            bool includeSalt
        ) private view returns (bytes32) {
            if (includeSalt) {
                return keccak256(
                    abi.encode(
                        settlement.PROFILE_ID(),
                        TABLE_LEAF_DOMAIN,
                        block.chainid,
                        GENESIS,
                        address(settlement),
                        address(token),
                        OPERATION,
                        ECONOMIC_ROOT,
                        opening.index,
                        opening.claimIdentity,
                        opening.beneficiary,
                        opening.amount,
                        POLICY_PROFILE,
                        uint8(CandidateSettlement.ProofMode.Requested),
                        opening.salt
                    )
                );
            }
            return keccak256(
                abi.encode(
                    settlement.PROFILE_ID(),
                    CLAIM_LEAF_DOMAIN,
                    block.chainid,
                    GENESIS,
                    address(settlement),
                    address(token),
                    OPERATION,
                    ECONOMIC_ROOT,
                    opening.index,
                    opening.claimIdentity,
                    opening.beneficiary,
                    opening.amount,
                    POLICY_PROFILE,
                    uint8(CandidateSettlement.ProofMode.Requested)
                )
            );
        }

        function _envelope(bytes32 domain, bytes32 leaf) private pure returns (bytes32) {
            return keccak256(abi.encode(domain, leaf, uint256(1), AMOUNT));
        }
    }

    contract BucketIntegrationGenesis is IPrfChainInstanceGenesis {
        bytes32 private immutable _root;

        constructor(bytes32 root) {
            _root = root;
        }

        function chainInstanceGenesisRoot() external view override returns (bytes32) {
            return _root;
        }

        function executionChainId() external view override returns (uint256) {
            return block.chainid;
        }

        function genesisRuntimeCodeHash() external view override returns (bytes32) {
            return address(this).codehash;
        }

        function isSealedState() external pure override returns (bool) {
            return true;
        }
    }

    contract BucketIntegrationProofModeSource is IProRataProofModeSource {
        uint8 private _mode;

        function setMode(uint8 mode) external {
            _mode = mode;
        }

        function currentEntitlementProofMode() external view override returns (uint8) {
            return _mode;
        }
    }

    contract BucketIntegrationVerifier is ISP1Verifier {
        bytes32 private immutable _vkey;
        bytes32 private immutable _proofHash;

        constructor(bytes32 vkey, bytes32 proofHash) {
            _vkey = vkey;
            _proofHash = proofHash;
        }

        function verifyProof(bytes32 programVKey, bytes calldata, bytes calldata proof) external view override {
            require(programVKey == _vkey && keccak256(proof) == _proofHash, "invalid test proof");
        }
    }

    contract DepositorBucketControllerSettlementIntegrationCandidateTest is Test {
        bytes32 private constant GENESIS = 0x88c4d0ca7ce42120b8059a6a4f894be3a8d8c563e5d228b5fd067932fe2aad73;
        string private constant OPERATION_IDENTITY = "op";
        string private constant DEPLOYMENT_IDENTITY = "deploy";
        bytes32 private constant OPERATION = keccak256("op");
        bytes32 private constant VKEY = keccak256("bucket-integration-test-vkey");
        bytes32 private constant ELF = keccak256("bucket-integration-test-elf");
        bytes private constant PROOF = hex"01020304";
        bytes32 private constant RESERVE_POLICY = keccak256("bucket-integration-reserve-policy");
        bytes32 private constant CONSENT_POLICY = keccak256("bucket-integration-consent-policy");
        bytes32 private constant ACTIVATION_POLICY = keccak256("bucket-integration-proof-policy");
        bytes32 private constant POLICY_PROFILE = keccak256("bucket-integration-entitlement-policy");
        bytes32 private constant TABLE_NODE_DOMAIN = keccak256("prf.pro-rata-entitlement.table-node.v2");
        bytes32 private constant TABLE_ROOT_DOMAIN = keccak256("prf.pro-rata-entitlement.table-root.v2");
        bytes32 private constant CLAIM_NODE_DOMAIN = keccak256("prf.pro-rata-entitlement.claim-node.v2");
        bytes32 private constant CLAIM_ROOT_DOMAIN = keccak256("prf.pro-rata-entitlement.claim-root.v2");
        uint256 private constant AMOUNT = 11;
        string private constant BUCKET_FIXTURE = "test/fixtures/bucket-entitlement-projection-candidate-v1.json";
        string private constant MAX_BUCKET_FIXTURE =
            "test/fixtures/bucket-activation-max-32-portable-allocator-candidate.json";
        event CandidatePathMeasurement(bytes32 indexed stage, uint256 gasUsed, uint256 calldataBytes);

        function testCandidateControllerAtomicallyActivatesAndSettlesOneRealBucket() external {
            _runCandidateActivation(1, 1, false, false);
        }

        function testCandidateControllerAtomicallyActivatesAndSettlesTwoBucketsInEitherOrder() external {
            _runCandidateActivation(2, 1, false, false);
            _runCandidateActivation(2, 1, true, false);
        }

        function testCandidateControllerActivatesMultipleDepositorsIntoMultipleBuckets() external {
            _runCandidateActivation(3, 2, true, false);
        }

        function testRequiredClaimModeIsPinnedAndRelayed() external {
            _runCandidateActivation(3, 2, true, true);
        }

        function testLiveProofModeCanRequireProofAfterActivation() external {
            _runCandidateActivationMeasured(3, 2, true, false, AMOUNT, PROOF.length, true);
        }

        function testCandidateMaximumConfiguredBoundsGasAndCallData() external {
            string memory fixture = vm.readFile(MAX_BUCKET_FIXTURE);
            assertTrue(vm.parseJsonBool(fixture, ".activation-accepted"));
            assertEq(vm.parseJsonUint(fixture, ".exact-total"), 997);
            assertEq(
                vm.parseJsonBytes32(fixture, ".allocator-request-root"),
                0x910d94d4c1fa92b80ea0ac2ac9ae2cc8b80c51213605a64abd1189c6f8e802fe
            );
            assertEq(
                vm.parseJsonBytes32(fixture, ".allocator-result-root"),
                0x31a45ef6e778340dd862a7ee9e157d94e3315fbc1cbfcd18ec7c89d22460c19b
            );
            _runCandidateActivationMeasured(32, 16, false, false, 997, 4_096, false);
        }

        function testCandidateClaimIdsMatchPortableProjectionVector() external pure {
            assertEq(
                _candidateClaimId(OPERATION_IDENTITY, DEPLOYMENT_IDENTITY, "a"),
                0x85e6901b71aef4a0b97f1a752265aa55aa4377eea8ed69cae932b1a9afe629f4
            );
            assertEq(
                _candidateClaimId(OPERATION_IDENTITY, DEPLOYMENT_IDENTITY, "b"),
                0x03330a68e2f8c6920d34363e9041006f762cdbdf9993cba52ea55e83c5fa7eec
            );
        }

        function _runCandidateActivation(
            uint256 entitlementCount,
            uint256 contributionCount,
            bool reverseClaims,
            bool requireAllocationProof
        ) private {
            _runCandidateActivationMeasured(
                entitlementCount, contributionCount, reverseClaims, requireAllocationProof, AMOUNT, PROOF.length, false
            );
        }

        function _runCandidateActivationMeasured(
            uint256 entitlementCount,
            uint256 contributionCount,
            bool reverseClaims,
            bool requireAllocationProof,
            uint256 activatedAmount,
            uint256 proofLength,
            bool raiseLiveProofModeAfterActivation
        ) private {
            bool measure = entitlementCount == 32 && contributionCount == 16;
            bytes memory proof = new bytes(proofLength);
            BucketIntegrationToken token = new BucketIntegrationToken();
            uint256 nonce = vm.getNonce(address(this));
            address predictedController = vm.computeCreateAddress(address(this), nonce + 5);
            BucketIntegrationGenesis genesis = new BucketIntegrationGenesis(GENESIS);
            BucketIntegrationProofModeSource proofModeSource = new BucketIntegrationProofModeSource();
            CandidateSettlement settlement =
                new CandidateSettlement(predictedController, genesis, GENESIS, proofModeSource);
            BucketIntegrationVerifier verifier = new BucketIntegrationVerifier(VKEY, keccak256(proof));
            BucketAdmissionV2Candidate admission =
                new BucketAdmissionV2Candidate(ISP1Verifier(address(verifier)), address(verifier).codehash, VKEY, ELF);
            DepositorBucketControllerV1Candidate controller = new DepositorBucketControllerV1Candidate(
                IERC20ExactCandidate(address(token)),
                IProRataSettlementV2Candidate(address(settlement)),
                admission,
                address(this),
                RESERVE_POLICY,
                CONSENT_POLICY,
                ACTIVATION_POLICY,
                address(token).codehash,
                address(this).codehash,
                address(settlement).codehash,
                address(admission).codehash,
                1_000,
                32,
                4_096
            );
            assertEq(address(controller), predictedController);
            assertEq(settlement.operationAuthority(), address(controller));

            uint64 expiry = uint64(block.timestamp + 1_000);
            DepositorBucketControllerV1Candidate.ContributionSliceV1[] memory slices =
                new DepositorBucketControllerV1Candidate.ContributionSliceV1[](contributionCount);
            bytes32[] memory sliceLeaves = new bytes32[](contributionCount);
            for (uint256 i; i < contributionCount; ++i) {
                slices[i] = DepositorBucketControllerV1Candidate.ContributionSliceV1({
                    contributionId: keccak256(abi.encode("bucket-integration-contribution", i)),
                    depositor: contributionCount == 1 ? address(this) : address(uint160(0xA110 + i)),
                    token: address(token),
                    controller: address(controller),
                    sliceIndex: uint16(i),
                    amountToLock: contributionCount == 1
                        ? activatedAmount
                        : activatedAmount / contributionCount
                            + (i == contributionCount - 1 ? activatedAmount % contributionCount : 0),
                    expectedContributionRevision: 1,
                    consentNonce: 0,
                    consentExpiry: expiry
                });
                sliceLeaves[i] = controller.contributionSliceLeaf(slices[i]);
            }
            bytes32 slicesRoot = controller.contributionSlicesRoot(sliceLeaves, activatedAmount);

            CandidateSettlement.Opening[] memory openings = new CandidateSettlement.Opening[](entitlementCount);
            bytes32[] memory tableLeaves = new bytes32[](entitlementCount);
            bytes32[] memory claimLeaves = new bytes32[](entitlementCount);
            string memory fixture = entitlementCount == 3
                ? vm.readFile(BUCKET_FIXTURE)
                : (entitlementCount == 32 ? vm.readFile(MAX_BUCKET_FIXTURE) : "");
            if (entitlementCount == 3 || entitlementCount == 32) {
                assertEq(vm.parseJsonString(fixture, ".operation"), OPERATION_IDENTITY);
                assertEq(vm.parseJsonString(fixture, ".deployment"), DEPLOYMENT_IDENTITY);
            }
            uint256 independentlySummedEntitlements;
            for (uint256 i; i < entitlementCount; ++i) {
                (address beneficiary, uint256 entitlementAmount, string memory bucketId, bytes32 claimIdentity) =
                    _fixtureOrTestEntitlement(entitlementCount, i, fixture, activatedAmount);
                assertEq(
                    claimIdentity,
                    _candidateClaimId(OPERATION_IDENTITY, DEPLOYMENT_IDENTITY, bucketId),
                    "portable claim identity differs from canonical EVM candidate opening"
                );
                if (entitlementCount == 3) {
                    assertEq(
                        bucketId,
                        i == 0 ? "a" : (i == 1 ? "b" : "c"),
                        "portable vector rows must remain in canonical entitlement order"
                    );
                    uint256 allocatorAmount =
                        vm.parseJsonUint(fixture, string.concat(".allocator-allocations[", vm.toString(i), "][1]"));
                    assertEq(entitlementAmount, allocatorAmount, "projection amount differs from allocator result");
                }
                independentlySummedEntitlements += entitlementAmount;
                openings[i] = CandidateSettlement.Opening({
                    index: i,
                    claimIdentity: claimIdentity,
                    beneficiary: beneficiary,
                    amount: entitlementAmount,
                    salt: keccak256(abi.encode("bucket-integration-salt", i))
                });
                CandidateSettlement.ProofMode committedMode = requireAllocationProof
                    ? CandidateSettlement.ProofMode.Required
                    : CandidateSettlement.ProofMode.Requested;
                tableLeaves[i] = _leaf(settlement, token, openings[i], true, committedMode);
                claimLeaves[i] = _leaf(settlement, token, openings[i], false, committedMode);
            }
            if (entitlementCount == 3) {
                uint256 fixtureTotal = vm.parseJsonUint(fixture, ".exact-total");
                assertTrue(vm.parseJsonBool(fixture, ".activation-accepted"));
                assertEq(fixtureTotal, activatedAmount, "integration amount must match portable vector");
                assertEq(
                    independentlySummedEntitlements,
                    fixtureTotal,
                    "executable entitlements must independently sum to activated amount"
                );
                assertEq(
                    vm.parseJsonBytes32(fixture, ".allocator-request-root"),
                    0xd0bb90b49112932637a6e138b09230b95204c4f9e3dc729d9326a23b5fb70955
                );
                assertEq(
                    vm.parseJsonBytes32(fixture, ".allocator-result-root"),
                    0x267b54bf7cb34570bce8b936582581f625be16d727c28a38686f5ee9cad18531
                );
            }
            if (entitlementCount == 32) {
                uint256 fixtureTotal = vm.parseJsonUint(fixture, ".exact-total");
                assertTrue(vm.parseJsonBool(fixture, ".activation-accepted"));
                assertEq(fixtureTotal, activatedAmount, "maximum fixture amount must match activation");
                assertEq(
                    independentlySummedEntitlements,
                    fixtureTotal,
                    "maximum executable entitlement rows must sum to activation amount"
                );
            }
            assertEq(
                independentlySummedEntitlements,
                activatedAmount,
                "executable entitlement table must independently sum to activation amount"
            );
            bytes32 tableRoot = _rootEnvelope(
                TABLE_ROOT_DOMAIN,
                _membersRoot(tableLeaves, settlement.TABLE_NODE_DOMAIN()),
                entitlementCount,
                activatedAmount
            );
            bytes32 claimRoot = _rootEnvelope(
                CLAIM_ROOT_DOMAIN,
                _membersRoot(claimLeaves, settlement.CLAIM_NODE_DOMAIN()),
                entitlementCount,
                activatedAmount
            );

            BucketAdmissionV2Candidate.ProposalContext memory context = _context(
                address(controller),
                address(settlement),
                address(token),
                slicesRoot,
                expiry,
                tableRoot,
                claimRoot,
                entitlementCount,
                contributionCount,
                activatedAmount,
                requireAllocationProof
            );
            BucketAdmissionV2Candidate.PublicValues memory publicValues = _publicValues(context);
            bytes memory encodedPublicValues = abi.encode(publicValues);
            bytes memory admissionCall = abi.encodeCall(controller.admitProposal, (context, proof, encodedPublicValues));
            uint256 gasStart = gasleft();
            bytes32 digest = controller.admitProposal(context, proof, encodedPublicValues);
            if (measure) {
                emit CandidatePathMeasurement(keccak256("admit-proposal"), gasStart - gasleft(), admissionCall.length);
            }

            for (uint256 i; i < contributionCount; ++i) {
                address depositor = slices[i].depositor;
                uint256 sliceAmount = slices[i].amountToLock;
                token.mint(depositor, sliceAmount);
                vm.startPrank(depositor);
                token.approve(address(controller), sliceAmount);
                gasStart = gasleft();
                controller.deposit(slices[i].contributionId, sliceAmount);
                if (measure) {
                    emit CandidatePathMeasurement(
                        keccak256("deposit"),
                        gasStart - gasleft(),
                        abi.encodeCall(controller.deposit, (slices[i].contributionId, sliceAmount)).length
                    );
                }
                bytes32[] memory sliceProof = _sliceSiblings(sliceLeaves, i, controller.SLICE_NODE_DOMAIN());
                bytes memory lockCall =
                    abi.encodeCall(controller.registerContributionSlice, (digest, slices[i], sliceProof));
                gasStart = gasleft();
                controller.registerContributionSlice(digest, slices[i], sliceProof);
                if (measure) {
                    emit CandidatePathMeasurement(keccak256("register-lock"), gasStart - gasleft(), lockCall.length);
                }
                vm.stopPrank();
            }

            vm.prank(address(0xCA11));
            bytes memory activationCall = abi.encodeCall(controller.activate, (digest));
            gasStart = gasleft();
            controller.activate(digest);
            if (measure) {
                emit CandidatePathMeasurement(
                    keccak256("atomic-activation"), gasStart - gasleft(), activationCall.length
                );
            }

            CandidateSettlement.Operation memory activated = settlement.operation(OPERATION);
            assertEq(uint256(activated.status), uint256(CandidateSettlement.Status.Activated));
            assertEq(activated.amount, activatedAmount);
            assertEq(activated.outstandingLiability, activatedAmount);
            assertEq(token.balanceOf(address(controller)), 0);
            assertEq(token.balanceOf(address(settlement)), activatedAmount);
            assertEq(token.allowance(address(controller), address(settlement)), 0);
            assertEq(settlement.totalCustodiedLiability(address(token)), activatedAmount);

            assertEq(activated.entitlementTableRoot, context.entitlementTableRoot);
            assertEq(activated.allocationClaimRoot, context.allocationClaimRoot);
            assertEq(
                uint256(activated.immutableMinimumProofMode),
                requireAllocationProof
                    ? uint256(CandidateSettlement.ProofMode.Required)
                    : uint256(CandidateSettlement.ProofMode.Requested)
            );
            assertEq(tableRoot, context.entitlementTableRoot);
            assertEq(claimRoot, context.allocationClaimRoot);

            if (raiseLiveProofModeAfterActivation) {
                proofModeSource.setMode(uint8(CandidateSettlement.ProofMode.Required));
                bytes32[] memory noAllocationProof = new bytes32[](0);
                bytes32[] memory noProofTablePath = _siblings(tableLeaves, 0, settlement.TABLE_NODE_DOMAIN());
                vm.expectRevert(CandidateSettlement.InvalidAllocationProof.selector);
                settlement.withdraw(
                    OPERATION,
                    openings[0],
                    noProofTablePath,
                    false,
                    noAllocationProof,
                    CandidateSettlement.ProofMode.Requested
                );
                assertFalse(settlement.consumed(OPERATION, 0));
                assertEq(settlement.operation(OPERATION).outstandingLiability, activatedAmount);
            }

            for (uint256 i; i < entitlementCount; ++i) {
                uint256 claimIndex = reverseClaims ? entitlementCount - 1 - i : i;
                bytes32[] memory tableSiblings = _siblings(tableLeaves, claimIndex, settlement.TABLE_NODE_DOMAIN());
                bytes32[] memory claimSiblings = _siblings(claimLeaves, claimIndex, settlement.CLAIM_NODE_DOMAIN());
                bool provideAllocationProof = requireAllocationProof || raiseLiveProofModeAfterActivation;
                bytes memory withdrawalCall = abi.encodeCall(
                    settlement.withdraw,
                    (
                        OPERATION,
                        openings[claimIndex],
                        tableSiblings,
                        provideAllocationProof,
                        provideAllocationProof ? claimSiblings : new bytes32[](0),
                        CandidateSettlement.ProofMode.Requested
                    )
                );
                vm.prank(address(0xCA11));
                gasStart = gasleft();
                settlement.withdraw(
                    OPERATION,
                    openings[claimIndex],
                    tableSiblings,
                    provideAllocationProof,
                    provideAllocationProof ? claimSiblings : new bytes32[](0),
                    CandidateSettlement.ProofMode.Requested
                );
                if (measure) {
                    emit CandidatePathMeasurement(
                        keccak256("beneficiary-withdrawal"), gasStart - gasleft(), withdrawalCall.length
                    );
                }
                assertEq(token.balanceOf(openings[claimIndex].beneficiary), openings[claimIndex].amount);
                assertEq(
                    settlement.totalCustodiedLiability(address(token)),
                    settlement.operation(OPERATION).outstandingLiability
                );
            }
            assertEq(settlement.totalCustodiedLiability(address(token)), 0);
            assertEq(settlement.operation(OPERATION).outstandingLiability, 0);
            assertEq(uint256(settlement.operation(OPERATION).status), uint256(CandidateSettlement.Status.Closed));
        }

        function _context(
            address controller,
            address settlement,
            address token,
            bytes32 slicesRoot,
            uint64 expiry,
            bytes32 tableRoot,
            bytes32 claimRoot,
            uint256 entitlementCount,
            uint256 contributionCount,
            uint256 activatedAmount,
            bool requireAllocationProof
        ) private view returns (BucketAdmissionV2Candidate.ProposalContext memory c) {
            c.chainId = block.chainid;
            c.controller = controller;
            c.settlement = settlement;
            c.operationId = OPERATION;
            c.reservePolicyRoot = RESERVE_POLICY;
            c.chainInstanceRoot = GENESIS;
            c.token = token;
            c.sourceAssetIdHash = keccak256("candidate-asset-id");
            c.baseUnitScale = 18;
            c.economicProfileId = keccak256("bucket-economic.candidate.v1");
            c.allocatorPolicyId = keccak256("portable-pro-rata-allocation.v1");
            c.entitlementProfileId = keccak256("prf.pro-rata-entitlement.deployment-scoped.v2");
            c.admissionProfileId = keccak256("bucket-admission.candidate.v7");
            c.deploymentProfileId = keccak256("bucket-execution.candidate.v1");
            c.deploymentId = keccak256(bytes(DEPLOYMENT_IDENTITY));
            c.allocationId = keccak256("bucket-integration-allocation");
            c.policyProfile = POLICY_PROFILE;
            c.economicAllocationRoot = keccak256("bucket-integration-economic-root");
            c.exactVerificationInputRoot = keccak256("bucket-integration-input-root");
            c.allocatorRequestRoot = keccak256("bucket-integration-request-root");
            c.allocatorResultRoot = keccak256("bucket-integration-result-root");
            c.beneficiaryMapRoot = keccak256("bucket-integration-beneficiary-root");
            c.entitlementTableRoot = tableRoot;
            c.allocationClaimRoot = claimRoot;
            c.entitlementCount = entitlementCount;
            c.exactEntitlementSum = activatedAmount;
            c.activatedTotal = activatedAmount;
            c.minimumProofMode = requireAllocationProof ? 1 : 0;
            c.contributionSlicesRoot = slicesRoot;
            c.contributionCount = contributionCount;
            c.lockCount = contributionCount;
            c.lockedTotal = activatedAmount;
            c.consentPolicyId = CONSENT_POLICY;
            c.activationProofPolicyId = ACTIVATION_POLICY;
            c.proposalNonce = 1;
            c.validAfter = uint64(block.timestamp);
            c.expiresAt = expiry;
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

        function _leaf(
            CandidateSettlement settlement,
            BucketIntegrationToken token,
            CandidateSettlement.Opening memory opening,
            bool includeSalt,
            CandidateSettlement.ProofMode mode
        ) private view returns (bytes32) {
            if (includeSalt) {
                return keccak256(
                    abi.encode(
                        settlement.PROFILE_ID(),
                        settlement.TABLE_LEAF_DOMAIN(),
                        block.chainid,
                        GENESIS,
                        address(settlement),
                        address(token),
                        OPERATION,
                        keccak256("bucket-integration-economic-root"),
                        opening.index,
                        opening.claimIdentity,
                        opening.beneficiary,
                        opening.amount,
                        POLICY_PROFILE,
                        uint8(mode),
                        opening.salt
                    )
                );
            }
            return keccak256(
                abi.encode(
                    settlement.PROFILE_ID(),
                    settlement.CLAIM_LEAF_DOMAIN(),
                    block.chainid,
                    GENESIS,
                    address(settlement),
                    address(token),
                    OPERATION,
                    keccak256("bucket-integration-economic-root"),
                    opening.index,
                    opening.claimIdentity,
                    opening.beneficiary,
                    opening.amount,
                    POLICY_PROFILE,
                    uint8(mode)
                )
            );
        }

        function _membersRoot(bytes32[] memory leaves, bytes32 nodeDomain) private pure returns (bytes32) {
            bytes32[] memory level = leaves;
            uint256 width = level.length;
            while (width > 1) {
                uint256 nextWidth = (width + 1) >> 1;
                bytes32[] memory next = new bytes32[](nextWidth);
                for (uint256 i; i < width; i += 2) {
                    bytes32 right = i + 1 < width ? level[i + 1] : level[i];
                    next[i >> 1] = keccak256(abi.encodePacked(nodeDomain, level[i], right));
                }
                level = next;
                width = nextWidth;
            }
            return level[0];
        }

        function _fixtureOrTestEntitlement(
            uint256 entitlementCount,
            uint256 index,
            string memory fixture,
            uint256 activatedAmount
        ) private pure returns (address beneficiary, uint256 amount, string memory bucketId, bytes32 claimIdentity) {
            if (entitlementCount == 3) {
                string memory entitlementPath = string.concat(".entitlements[", vm.toString(index), "]");
                return (
                    vm.parseJsonAddress(fixture, string.concat(entitlementPath, ".beneficiary")),
                    vm.parseJsonUint(fixture, string.concat(entitlementPath, ".amount")),
                    vm.parseJsonString(fixture, string.concat(entitlementPath, ".bucket-id")),
                    vm.parseJsonBytes32(fixture, string.concat(entitlementPath, ".claim-id"))
                );
            }
            if (entitlementCount == 1) {
                return (
                    address(0xBEEF),
                    activatedAmount,
                    "only",
                    _candidateClaimId(OPERATION_IDENTITY, DEPLOYMENT_IDENTITY, "only")
                );
            }
            if (entitlementCount == 32) return _maximumFixtureEntitlement(fixture, index);
            require(entitlementCount == 2, "test supports one to three buckets");
            string memory bucketKey = index == 0 ? "left" : "right";
            return (
                address(uint160(0xBEEF + index)),
                index == 0 ? 5 : 6,
                bucketKey,
                _candidateClaimId(OPERATION_IDENTITY, DEPLOYMENT_IDENTITY, bucketKey)
            );
        }

        function _maximumFixtureEntitlement(string memory fixture, uint256 index)
            private
            pure
            returns (address beneficiary, uint256 amount, string memory bucketId, bytes32 claimIdentity)
        {
            string memory path = string.concat(".entitlements[", vm.toString(index), "]");
            beneficiary = vm.parseJsonAddress(fixture, string.concat(path, ".beneficiary"));
            amount = vm.parseJsonUint(fixture, string.concat(path, ".amount"));
            bucketId = vm.parseJsonString(fixture, string.concat(path, ".bucket-id"));
            claimIdentity = vm.parseJsonBytes32(fixture, string.concat(path, ".claim-id"));
            assertEq(
                bucketId,
                vm.parseJsonString(fixture, string.concat(".allocator-allocations[", vm.toString(index), "][0]")),
                "maximum bucket ID differs from allocator row"
            );
            assertEq(
                amount,
                vm.parseJsonUint(fixture, string.concat(".allocator-allocations[", vm.toString(index), "][1]")),
                "maximum entitlement differs from allocator amount"
            );
        }

        function _candidateClaimId(string memory operation, string memory deployment, string memory bucketId)
            private
            pure
            returns (bytes32)
        {
            bytes memory operationBytes = bytes(operation);
            bytes memory deploymentBytes = bytes(deployment);
            bytes memory bucketBytes = bytes(bucketId);
            return sha256(
                abi.encodePacked(
                    "prf.bucket-claim-id.candidate.v1",
                    bytes8(uint64(operationBytes.length)),
                    operationBytes,
                    bytes8(uint64(deploymentBytes.length)),
                    deploymentBytes,
                    bytes8(uint64(bucketBytes.length)),
                    bucketBytes
                )
            );
        }

        function _rootEnvelope(
            bytes32 rootDomain,
            bytes32 membersRoot,
            uint256 entitlementCount,
            uint256 activatedAmount
        ) private pure returns (bytes32) {
            return keccak256(abi.encode(rootDomain, membersRoot, entitlementCount, activatedAmount));
        }

        function _sliceSiblings(bytes32[] memory leaves, uint256 index, bytes32 nodeDomain)
            private
            pure
            returns (bytes32[] memory siblings)
        {
            uint256 depth;
            for (uint256 depthWidth = leaves.length; depthWidth > 1; depthWidth = (depthWidth + 1) >> 1) {
                ++depth;
            }
            siblings = new bytes32[](depth);
            bytes32[] memory level = leaves;
            uint256 width = leaves.length;
            uint256 cursor = index;
            for (uint256 d; d < depth; ++d) {
                uint256 siblingIndex = cursor ^ 1;
                siblings[d] = siblingIndex < width ? level[siblingIndex] : level[cursor];
                uint256 nextWidth = (width + 1) >> 1;
                bytes32[] memory next = new bytes32[](nextWidth);
                for (uint256 i; i < width; i += 2) {
                    bytes32 right = i + 1 < width ? level[i + 1] : level[i];
                    next[i >> 1] = keccak256(abi.encode(nodeDomain, level[i], right));
                }
                level = next;
                width = nextWidth;
                cursor >>= 1;
            }
        }

        function _siblings(bytes32[] memory leaves, uint256 index, bytes32 nodeDomain)
            private
            pure
            returns (bytes32[] memory siblings)
        {
            uint256 depth;
            for (uint256 depthWidth = leaves.length; depthWidth > 1; depthWidth = (depthWidth + 1) >> 1) {
                ++depth;
            }
            siblings = new bytes32[](depth);
            bytes32[] memory level = leaves;
            uint256 width = leaves.length;
            uint256 cursor = index;
            for (uint256 d; d < depth; ++d) {
                uint256 siblingIndex = cursor ^ 1;
                siblings[d] = siblingIndex < width ? level[siblingIndex] : level[cursor];
                uint256 nextWidth = (width + 1) >> 1;
                bytes32[] memory next = new bytes32[](nextWidth);
                for (uint256 i; i < width; i += 2) {
                    bytes32 right = i + 1 < width ? level[i + 1] : level[i];
                    next[i >> 1] = keccak256(abi.encodePacked(nodeDomain, level[i], right));
                }
                level = next;
                width = nextWidth;
                cursor >>= 1;
            }
        }
    }
