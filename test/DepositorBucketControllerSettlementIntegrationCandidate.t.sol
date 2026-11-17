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
    ProRataEntitlementSettlementV2 as CandidateSettlement,
    IProRataSettlementToken
} from "./fixtures/pro-rata-entitlement-settlement-v2-candidate/ProRataEntitlementSettlementV2.sol";
import {
    IProRataProofModeSource
} from "./fixtures/pro-rata-entitlement-settlement-v2-candidate/IProRataProofModeSource.sol";
import {
    IPrfChainInstanceGenesis
} from "./fixtures/pro-rata-entitlement-settlement-v2-candidate/IPrfChainInstanceGenesis.sol";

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

    contract BucketIntegrationModeSource is IProRataProofModeSource {
        function currentEntitlementProofMode() external pure override returns (uint8) {
            return 0;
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
        bytes32 private constant OPERATION = keccak256("bucket-real-settlement-integration-v1");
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

        function testCandidateControllerAtomicallyActivatesAndSettlesOneRealBucket() external {
            _runCandidateActivation(1, 1, false);
        }

        function testCandidateControllerAtomicallyActivatesAndSettlesTwoBucketsInEitherOrder() external {
            _runCandidateActivation(2, 1, false);
            _runCandidateActivation(2, 1, true);
        }

        function testCandidateControllerActivatesMultipleDepositorsIntoMultipleBuckets() external {
            _runCandidateActivation(3, 2, true);
        }

        function _runCandidateActivation(uint256 entitlementCount, uint256 contributionCount, bool reverseClaims)
            private
        {
            BucketIntegrationToken token = new BucketIntegrationToken();
            uint256 nonce = vm.getNonce(address(this));
            address predictedController = vm.computeCreateAddress(address(this), nonce + 5);
            BucketIntegrationGenesis genesis = new BucketIntegrationGenesis(GENESIS);
            BucketIntegrationModeSource proofModeSource = new BucketIntegrationModeSource();
            CandidateSettlement settlement =
                new CandidateSettlement(predictedController, genesis, GENESIS, proofModeSource);
            BucketIntegrationVerifier verifier = new BucketIntegrationVerifier(VKEY, keccak256(PROOF));
            BucketAdmissionV2Candidate admission =
                new BucketAdmissionV2Candidate(ISP1Verifier(address(verifier)), address(verifier).codehash, VKEY, ELF);
            DepositorBucketControllerV1Candidate controller = new DepositorBucketControllerV1Candidate(
                IERC20ExactCandidate(address(token)),
                IProRataSettlementV2Candidate(address(settlement)),
                admission,
                RESERVE_POLICY,
                CONSENT_POLICY,
                ACTIVATION_POLICY,
                address(token).codehash,
                address(settlement).codehash,
                address(admission).codehash,
                1_000,
                3,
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
                    amountToLock: contributionCount == 1 ? AMOUNT : (i == 0 ? 5 : 6),
                    expectedContributionRevision: 1,
                    consentNonce: 0,
                    consentExpiry: expiry
                });
                sliceLeaves[i] = controller.contributionSliceLeaf(slices[i]);
            }
            bytes32 slicesRoot = controller.contributionSlicesRoot(sliceLeaves, AMOUNT);

            CandidateSettlement.Opening[] memory openings = new CandidateSettlement.Opening[](entitlementCount);
            bytes32[] memory tableLeaves = new bytes32[](entitlementCount);
            bytes32[] memory claimLeaves = new bytes32[](entitlementCount);
            string memory fixture = entitlementCount == 3 ? vm.readFile(BUCKET_FIXTURE) : "";
            uint256 independentlySummedEntitlements;
            for (uint256 i; i < entitlementCount; ++i) {
                (address beneficiary, uint256 entitlementAmount, string memory bucketId) =
                    _fixtureOrTestEntitlement(entitlementCount, i, fixture);
                if (entitlementCount == 3) {
                    assertEq(
                        bucketId,
                        i == 0 ? "a" : (i == 1 ? "b" : "c"),
                        "portable vector rows must remain in canonical entitlement order"
                    );
                    uint256 allocatorAmount =
                        vm.parseJsonUint(fixture, string.concat(".allocator-allocations[", vm.toString(i), "][1]"));
                    assertEq(entitlementAmount, allocatorAmount, "projection amount differs from allocator result");
                    independentlySummedEntitlements += entitlementAmount;
                }
                openings[i] = CandidateSettlement.Opening({
                    index: i,
                    claimIdentity: keccak256(abi.encode("bucket-integration-claim", OPERATION, bucketId)),
                    beneficiary: beneficiary,
                    amount: entitlementAmount,
                    salt: keccak256(abi.encode("bucket-integration-salt", i))
                });
                tableLeaves[i] = _leaf(settlement, token, openings[i], true);
                claimLeaves[i] = _leaf(settlement, token, openings[i], false);
            }
            if (entitlementCount == 3) {
                uint256 fixtureTotal = vm.parseJsonUint(fixture, ".exact-total");
                assertTrue(vm.parseJsonBool(fixture, ".activation-accepted"));
                assertEq(fixtureTotal, AMOUNT, "integration amount must match portable vector");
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
            bytes32 tableRoot = _rootEnvelope(
                TABLE_ROOT_DOMAIN, _membersRoot(tableLeaves, settlement.TABLE_NODE_DOMAIN()), entitlementCount
            );
            bytes32 claimRoot = _rootEnvelope(
                CLAIM_ROOT_DOMAIN, _membersRoot(claimLeaves, settlement.CLAIM_NODE_DOMAIN()), entitlementCount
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
                contributionCount
            );
            BucketAdmissionV2Candidate.PublicValues memory publicValues = _publicValues(context);
            bytes32 digest = controller.admitProposal(context, PROOF, abi.encode(publicValues));

            for (uint256 i; i < contributionCount; ++i) {
                address depositor = slices[i].depositor;
                uint256 sliceAmount = slices[i].amountToLock;
                token.mint(depositor, sliceAmount);
                vm.startPrank(depositor);
                token.approve(address(controller), sliceAmount);
                controller.deposit(slices[i].contributionId, sliceAmount);
                bytes32[] memory sliceProof = new bytes32[](contributionCount == 1 ? 0 : 1);
                if (contributionCount == 2) sliceProof[0] = sliceLeaves[1 - i];
                controller.registerContributionSlice(digest, slices[i], sliceProof);
                vm.stopPrank();
            }

            vm.prank(address(0xCA11));
            controller.activate(digest);

            CandidateSettlement.Operation memory activated = settlement.operation(OPERATION);
            assertEq(uint256(activated.status), uint256(CandidateSettlement.Status.Activated));
            assertEq(activated.amount, AMOUNT);
            assertEq(activated.outstandingLiability, AMOUNT);
            assertEq(token.balanceOf(address(controller)), 0);
            assertEq(token.balanceOf(address(settlement)), AMOUNT);
            assertEq(token.allowance(address(controller), address(settlement)), 0);
            assertEq(settlement.totalCustodiedLiability(address(token)), AMOUNT);

            assertEq(activated.entitlementTableRoot, context.entitlementTableRoot);
            assertEq(activated.allocationClaimRoot, context.allocationClaimRoot);
            assertEq(tableRoot, context.entitlementTableRoot);
            assertEq(claimRoot, context.allocationClaimRoot);

            for (uint256 i; i < entitlementCount; ++i) {
                uint256 claimIndex = reverseClaims ? entitlementCount - 1 - i : i;
                bytes32[] memory tableSiblings = _siblings(tableLeaves, claimIndex, settlement.TABLE_NODE_DOMAIN());
                settlement.withdraw(
                    OPERATION,
                    openings[claimIndex],
                    tableSiblings,
                    false,
                    new bytes32[](0),
                    CandidateSettlement.ProofMode.Requested
                );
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
            uint256 contributionCount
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
            c.entitlementProfileId = keccak256("deployment-scoped-claim-v2.candidate.v2");
            c.admissionProfileId = keccak256("bucket-admission.candidate.v7");
            c.deploymentProfileId = keccak256("bucket-execution.candidate.v1");
            c.deploymentId = keccak256("bucket-integration-deployment");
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
            c.exactEntitlementSum = AMOUNT;
            c.activatedTotal = AMOUNT;
            c.minimumProofMode = 0;
            c.contributionSlicesRoot = slicesRoot;
            c.contributionCount = contributionCount;
            c.lockCount = contributionCount;
            c.lockedTotal = AMOUNT;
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
            bool includeSalt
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
                        uint8(CandidateSettlement.ProofMode.Requested),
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
                    uint8(CandidateSettlement.ProofMode.Requested)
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

        function _fixtureOrTestEntitlement(uint256 entitlementCount, uint256 index, string memory fixture)
            private
            pure
            returns (address beneficiary, uint256 amount, string memory bucketId)
        {
            if (entitlementCount == 3) {
                string memory entitlementPath = string.concat(".entitlements[", vm.toString(index), "]");
                return (
                    vm.parseJsonAddress(fixture, string.concat(entitlementPath, ".beneficiary")),
                    vm.parseJsonUint(fixture, string.concat(entitlementPath, ".amount")),
                    vm.parseJsonString(fixture, string.concat(entitlementPath, ".bucket-id"))
                );
            }
            if (entitlementCount == 1) return (address(0xBEEF), AMOUNT, "only");
            require(entitlementCount == 2, "test supports one to three buckets");
            return (address(uint160(0xBEEF + index)), index == 0 ? 5 : 6, index == 0 ? "left" : "right");
        }

        function _rootEnvelope(bytes32 rootDomain, bytes32 membersRoot, uint256 entitlementCount)
            private
            pure
            returns (bytes32)
        {
            return keccak256(abi.encode(rootDomain, membersRoot, entitlementCount, AMOUNT));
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
