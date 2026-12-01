// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Test} from "forge-std/Test.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";

import {IPrfRegistry} from "../src/interfaces/IPrfRegistry.sol";
import {IPrfOperations} from "../src/interfaces/IPrfOperations.sol";
import {IPrfStatementAdmission} from "../src/interfaces/IPrfStatementAdmission.sol";
import {IPrfCheckpointTransitionAuthorizer} from "../src/interfaces/IPrfCheckpointTransitionAuthorizer.sol";
import {IPrfChainInstanceGenesis} from "../src/interfaces/IPrfChainInstanceGenesis.sol";
import {IPrfOperationPolicyEvaluator} from "../src/interfaces/IPrfOperationPolicyEvaluator.sol";
import {IPrfConfigurationExecutor} from "../src/interfaces/IPrfConfigurationExecutor.sol";
import {IPrfVerifierRegistry} from "../src/interfaces/IPrfVerifierRegistry.sol";
import {IPrfNetworkCheckpoint} from "../src/interfaces/IPrfNetworkCheckpoint.sol";
import {PrfChainInstanceGenesis} from "../src/core/PrfChainInstanceGenesis.sol";
import {PrfLocalAuthorityAdapter} from "../src/core/PrfLocalAuthorityAdapter.sol";
import {PrfVerifierRegistry} from "../src/core/PrfVerifierRegistry.sol";
import {PrfStatementAdmission} from "../src/core/PrfStatementAdmission.sol";
import {PrfRegistry} from "../src/core/PrfRegistry.sol";
import {PrfOperations} from "../src/core/PrfOperations.sol";
import {PrfNetworkCheckpoint} from "../src/core/PrfNetworkCheckpoint.sol";
import {ProductionProRataAllocatorV1} from "../src/applications/pro-rata/ProductionProRataAllocatorV1.sol";
import {
    PrfRealizedExecutionVerifierAdapter
} from "../src/verification/adapters/PrfRealizedExecutionVerifierAdapter.sol";
import {ISP1Verifier} from "../src/verification/interfaces/ISP1Verifier.sol";

contract VerticalSliceVerifier is ISP1Verifier {
    error InvalidSyntheticProof();

    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external pure override {
        bytes32 expected = keccak256(abi.encodePacked("prf-vertical-slice-synthetic-proof.v1", programVKey, publicValues));
        if (proofBytes.length != 32 || abi.decode(proofBytes, (bytes32)) != expected) revert InvalidSyntheticProof();
    }
}

contract VerticalSliceConfigurationExecutor is IPrfConfigurationExecutor {
    bytes32 public immutable override chainInstanceGenesisRoot;
    bytes32 public immutable override currentConfigurationRoot;
    bytes32 public immutable override currentVerifierRegistryRoot;
    uint64 public immutable override currentEpoch;

    constructor(bytes32 genesisRoot_, bytes32 configurationRoot_, bytes32 registryRoot_, uint64 epoch_) {
        chainInstanceGenesisRoot = genesisRoot_;
        currentConfigurationRoot = configurationRoot_;
        currentVerifierRegistryRoot = registryRoot_;
        currentEpoch = epoch_;
    }

    function consumedDecisionRoots(bytes32) external pure override returns (bool) {
        return false;
    }

    function applyConfiguration(bytes32, bytes32, bytes32, uint64, uint8, bytes32, bytes32[] calldata)
        external
        pure
        override
    {}

    function supportsInterface(bytes4 interfaceId) external pure override returns (bool) {
        return interfaceId == type(IPrfConfigurationExecutor).interfaceId || interfaceId == 0x01ffc9a7;
    }
}

    contract VerticalSliceOperationPolicy is IPrfOperationPolicyEvaluator {
        bytes32 public policyRoot;
        bytes32 public authorizationRoot;

        function allow(bytes32 policyRoot_, bytes32 authorizationRoot_) external {
            policyRoot = policyRoot_;
            authorizationRoot = authorizationRoot_;
        }

        function isAuthorized(bytes32 policyRoot_, bytes32 authorizationRoot_, bytes calldata)
            external
            view
            override
            returns (bool)
        {
            return policyRoot_ == policyRoot && authorizationRoot_ == authorizationRoot;
        }
    }

    contract VerticalSliceCheckpointPolicy is IPrfCheckpointTransitionAuthorizer {
        address public immutable signer;

        constructor(address signer_) {
            signer = signer_;
        }

        function quorum(bytes32, bytes32, uint64) external pure override returns (uint8, uint8, uint8) {
            return (1, 0, 1);
        }

        function isEligible(bytes32, bytes32, address candidate, uint64) external view override returns (bool) {
            return candidate == signer;
        }

        function isAuthorized(bytes32, bytes32, bytes32, bytes calldata authorization)
            external
            pure
            override
            returns (bool)
        {
            return authorization.length > 0;
        }
    }

    contract PrfNetworkVerticalSliceTest is Test {
        bytes32 private constant SCOPE = keccak256("synthetic-prorata-scope");
        bytes32 private constant DEF_ID = keccak256("synthetic-prorata-definition");
        bytes32 private constant POLICY = keccak256("synthetic-prorata-policy-v1");
        bytes32 private constant POLICY_V2 = keccak256("synthetic-prorata-policy-v2");
        bytes32 private constant INITIAL_MEMBERSHIP = keccak256("synthetic-membership-v1");
        bytes32 private constant INITIAL_CHECKPOINT = keccak256("synthetic-checkpoint-genesis");
        bytes32 private constant CONFIGURATION = keccak256("synthetic-configuration");
        bytes32 private constant STATEMENT = keccak256("synthetic-allocation-statement");
        bytes32 private constant OPERATION_DOMAIN = keccak256("prf.realized-allocation-execution.operation-binding.v1");
        bytes32 private constant LEAF_DOMAIN = keccak256("prf.realized-allocation-execution.claim-leaf.v1");
        bytes32 private constant NODE_DOMAIN = keccak256("prf.realized-allocation-execution.claim-node.v1");
        uint256 private constant SIGNER_KEY = 0xA11CE;
        address private constant ALICE = address(0xA11CE01);
        address private constant BOB = address(0xB0B02);

        event SyntheticVerticalSliceRoots(
            bytes32 indexed definitionRoot,
            bytes32 indexed operationId,
            bytes32 dispositionRoot,
            bytes32 allocationRoot,
            bytes32 checkpointRoot
        );

        function test_SyntheticProRataOperationAndCheckpointVerticalSlice() public {
            bytes32 protocolGenesis = keccak256("synthetic-protocol-genesis");
            bytes32 authorityState = keccak256("synthetic-authority-state");
            bytes32 chainGenesisRoot = keccak256("synthetic-vertical-slice-genesis-v1");
            PrfLocalAuthorityAdapter authority =
                new PrfLocalAuthorityAdapter(protocolGenesis, address(this), authorityState);
            PrfChainInstanceGenesis genesis = new PrfChainInstanceGenesis(
                protocolGenesis,
                block.chainid,
                block.chainid,
                address(authority),
                authorityState,
                CONFIGURATION,
                address(this)
            );
            genesis.sealGenesis(chainGenesisRoot, address(genesis).codehash, address(authority).codehash);
            PrfRegistry registry = new PrfRegistry();
            IPrfRegistry.Definition memory definition_ = IPrfRegistry.Definition({
                scopeId: SCOPE,
                definitionId: DEF_ID,
                kind: keccak256("use-case"),
                contentRoot: keccak256("synthetic-use-case-content-v1"),
                policyRoot: POLICY,
                predecessorRoot: bytes32(0),
                version: 1,
                owner: address(this)
            });
            bytes32 definitionRoot = registry.publish(definition_);
            registry.selectCanonical(SCOPE, DEF_ID, definitionRoot);

            VerticalSliceOperationPolicy operationPolicy = new VerticalSliceOperationPolicy();
            PrfOperations operations = new PrfOperations(
                IPrfRegistry(address(registry)), IPrfChainInstanceGenesis(address(genesis)), operationPolicy
            );
            bytes32 inputRoot = keccak256("synthetic-equal-split-input");
            bytes32 evidenceRoot = keccak256("synthetic-source-model-evidence");
            address submitter = address(0x5157);
            vm.prank(submitter);
            bytes32 operationId = operations.submit(
                SCOPE,
                definitionRoot,
                POLICY,
                inputRoot,
                evidenceRoot,
                bytes32(uint256(uint160(submitter))),
                0,
                uint64(block.timestamp + 1 days)
            );
            bytes32 acceptedDispositionRoot =
                sha256(abi.encodePacked("synthetic-policy-accepted-disposition-v1", operationId, POLICY, evidenceRoot));
            bytes32 acceptedAuthorizationRoot = operations.computeDispositionAuthorizationRootFor(
                operationId, POLICY, IPrfOperations.Disposition.Accepted, acceptedDispositionRoot
            );
            operationPolicy.allow(POLICY, acceptedAuthorizationRoot);
            operations.recordDisposition(
                operationId, IPrfOperations.Disposition.Accepted, acceptedDispositionRoot, "synthetic-policy-proof"
            );
            assertEq(uint8(operations.submission(operationId).disposition), uint8(IPrfOperations.Disposition.Accepted));

            vm.prank(submitter);
            bytes32 rejectedOperationId = operations.submit(
                SCOPE,
                definitionRoot,
                POLICY,
                keccak256("synthetic-rejected-input"),
                evidenceRoot,
                bytes32(uint256(uint160(submitter))),
                1,
                uint64(block.timestamp + 1 days)
            );
            bytes32 rejectedDispositionRoot =
                sha256(abi.encodePacked("synthetic-policy-rejected-disposition-v1", rejectedOperationId));
            operationPolicy.allow(
                POLICY,
                operations.computeDispositionAuthorizationRootFor(
                    rejectedOperationId, POLICY, IPrfOperations.Disposition.Rejected, rejectedDispositionRoot
                )
            );
            operations.recordDisposition(
                rejectedOperationId,
                IPrfOperations.Disposition.Rejected,
                rejectedDispositionRoot,
                "synthetic-policy-proof"
            );
            assertEq(
                uint8(operations.submission(rejectedOperationId).disposition),
                uint8(IPrfOperations.Disposition.Rejected)
            );

            vm.prank(submitter);
            bytes32 pendingOperationId = operations.submit(
                SCOPE,
                definitionRoot,
                POLICY,
                keccak256("synthetic-pending-input"),
                evidenceRoot,
                bytes32(uint256(uint160(submitter))),
                2,
                uint64(block.timestamp + 1 days)
            );
            assertEq(
                uint8(operations.submission(pendingOperationId).disposition), uint8(IPrfOperations.Disposition.None)
            );

            ERC20Mock token = new ERC20Mock();
            VerticalSliceVerifier verifier = new VerticalSliceVerifier();
            PrfRealizedExecutionVerifierAdapter adapter = new PrfRealizedExecutionVerifierAdapter(
                ISP1Verifier(address(verifier)), keccak256("synthetic-vkey"), sha256("synthetic-elf")
            );
            PrfVerifierRegistry verifierRegistry = new PrfVerifierRegistry(address(this));
            bytes32 verifierId = keccak256("realized-allocation-execution.v1");
            bytes32 verifierVKey = adapter.programVKey();
            bytes32 elfSha256 = adapter.programElfSha256();
            string memory programId = "synthetic-realized-allocation-proof.v1";
            bytes32 statementSchema = adapter.statementSchemaVersion();
            bytes32 publicValuesSchema = adapter.publicValuesSchema();
            bytes32[] memory verifierIds = new bytes32[](1);
            address[] memory verifierAdapters = new address[](1);
            bytes32[] memory verifierVKeys = new bytes32[](1);
            bytes32[] memory verifierElfHashes = new bytes32[](1);
            string[] memory verifierProgramIds = new string[](1);
            bytes32[] memory verifierSchemas = new bytes32[](1);
            bytes32[] memory verifierPublicValuesSchemas = new bytes32[](1);
            bool[] memory verifierActives = new bool[](1);
            verifierIds[0] = verifierId;
            verifierAdapters[0] = address(adapter);
            verifierVKeys[0] = verifierVKey;
            verifierElfHashes[0] = elfSha256;
            verifierProgramIds[0] = programId;
            verifierSchemas[0] = statementSchema;
            verifierPublicValuesSchemas[0] = publicValuesSchema;
            verifierActives[0] = true;
            bytes32 verifierRoot = verifierRegistry.computeCanonicalRoot(
                verifierIds,
                verifierAdapters,
                verifierVKeys,
                verifierElfHashes,
                verifierProgramIds,
                verifierSchemas,
                verifierPublicValuesSchemas,
                verifierActives
            );
            verifierRegistry.registerVerifier(
                verifierRoot,
                verifierId,
                address(adapter),
                verifierVKey,
                elfSha256,
                programId,
                statementSchema,
                publicValuesSchema
            );
            verifierRegistry.sealRegistry(verifierRoot);
            VerticalSliceConfigurationExecutor configurationExecutor =
                new VerticalSliceConfigurationExecutor(
                genesis.chainInstanceGenesisRoot(), CONFIGURATION, verifierRoot, 0
            );
            PrfStatementAdmission admission = new PrfStatementAdmission(
                IPrfChainInstanceGenesis(address(genesis)),
                IPrfConfigurationExecutor(address(configurationExecutor)),
                verifierRegistry,
                CONFIGURATION,
                0
            );
            ProductionProRataAllocatorV1 allocator =
                new ProductionProRataAllocatorV1(IPrfStatementAdmission(address(admission)), address(this));
            uint256 availableAmount = 100;
            bytes32 aliceLeaf = _claimLeaf(
                address(allocator), address(token), operationId, availableAmount, keccak256("claim-alice"), ALICE, 50
            );
            bytes32 bobLeaf = _claimLeaf(
                address(allocator), address(token), operationId, availableAmount, keccak256("claim-bob"), BOB, 50
            );
            bytes32 allocationRoot = keccak256(abi.encode(NODE_DOMAIN, aliceLeaf, bobLeaf));
            bytes32 operationBinding = keccak256(
                abi.encode(
                    OPERATION_DOMAIN, block.chainid, address(allocator), address(token), operationId, availableAmount
                )
            );
            bytes memory publicValues = abi.encode(
                adapter.PUBLIC_VALUES_DOMAIN(),
                STATEMENT,
                operationBinding,
                allocationRoot,
                address(token),
                address(allocator),
                block.chainid,
                operationId,
                availableAmount,
                2,
                availableAmount,
                0
            );
            bytes memory syntheticProof = abi.encode(keccak256(
                abi.encodePacked("prf-vertical-slice-synthetic-proof.v1", verifierVKey, publicValues)
            ));
            vm.expectRevert(PrfStatementAdmission.ProofVerificationFailed.selector);
            admission.admitStatement(verifierId, STATEMENT, abi.encode(bytes32(uint256(1))), publicValues);
            bytes memory alteredPublicValues = abi.encodePacked(publicValues);
            alteredPublicValues[383] = bytes1(uint8(alteredPublicValues[383]) ^ 1);
            vm.expectRevert(PrfStatementAdmission.ProofVerificationFailed.selector);
            admission.admitStatement(verifierId, STATEMENT, syntheticProof, alteredPublicValues);
            assertEq(admission.admittedCount(), 0);
            bytes32 receiptId = admission.admitStatement(verifierId, STATEMENT, syntheticProof, publicValues);
            assertEq(admission.admittedCount(), 1);
            allocator.create(operationId, STATEMENT, CONFIGURATION, 0, token, availableAmount, address(0xDEAD));
            token.mint(address(this), availableAmount);
            token.approve(address(allocator), availableAmount);
            allocator.fund(operationId);
            allocator.activate(operationId, receiptId, publicValues);

            bytes32[] memory aliceProof = new bytes32[](1);
            aliceProof[0] = bobLeaf;
            bool[] memory aliceSiblingIsLeft = new bool[](1);
            allocator.claim(operationId, abi.encodePacked("claim-alice"), ALICE, 50, aliceProof, aliceSiblingIsLeft);
            bytes32[] memory bobProof = new bytes32[](1);
            bobProof[0] = aliceLeaf;
            bool[] memory bobSiblingIsLeft = new bool[](1);
            bobSiblingIsLeft[0] = true;
            allocator.claim(operationId, abi.encodePacked("claim-bob"), BOB, 50, bobProof, bobSiblingIsLeft);
            allocator.close(operationId);
            assertEq(token.balanceOf(ALICE), 50);
            assertEq(token.balanceOf(BOB), 50);
            assertEq(uint8(allocator.operation(operationId).state), uint8(ProductionProRataAllocatorV1.State.Closed));

            // The pinned root is now revised; the completed historical operation remains addressable.
            IPrfRegistry.Definition memory successor = definition_;
            successor.contentRoot = keccak256("synthetic-use-case-content-v2");
            successor.policyRoot = POLICY_V2;
            successor.predecessorRoot = definitionRoot;
            successor.version = 2;
            bytes32 successorRoot = registry.publish(successor);
            registry.selectCanonical(SCOPE, DEF_ID, successorRoot);
            assertEq(registry.canonicalRevision(SCOPE, DEF_ID), successorRoot);
            assertEq(operations.submission(operationId).useCaseRevisionRoot, definitionRoot);
            assertEq(operations.submission(operationId).policyRoot, POLICY);
            vm.expectRevert(abi.encodeWithSelector(IPrfOperations.InactiveRevision.selector, definitionRoot));
            vm.prank(submitter);
            operations.submit(
                SCOPE,
                definitionRoot,
                POLICY,
                keccak256("synthetic-stale-v1-input"),
                evidenceRoot,
                bytes32(uint256(uint160(submitter))),
                3,
                uint64(block.timestamp + 1 days)
            );
            vm.prank(submitter);
            bytes32 revisedOperationId = operations.submit(
                SCOPE,
                successorRoot,
                POLICY_V2,
                keccak256("synthetic-v2-input"),
                evidenceRoot,
                bytes32(uint256(uint160(submitter))),
                4,
                uint64(block.timestamp + 1 days)
            );
            assertEq(operations.submission(revisedOperationId).policyRoot, POLICY_V2);

            VerticalSliceCheckpointPolicy checkpointPolicy = new VerticalSliceCheckpointPolicy(vm.addr(SIGNER_KEY));
            PrfNetworkCheckpoint checkpoints = new PrfNetworkCheckpoint(
                IPrfChainInstanceGenesis(address(genesis)),
                IPrfCheckpointTransitionAuthorizer(address(checkpointPolicy)),
                INITIAL_CHECKPOINT,
                POLICY,
                INITIAL_MEMBERSHIP,
                0
            );
            bytes32[] memory frontier = new bytes32[](1);
            frontier[0] = allocationRoot;
            bytes32 eventManifestRoot = keccak256(
                abi.encode(
                    definitionRoot,
                    operationId,
                    acceptedDispositionRoot,
                    rejectedOperationId,
                    rejectedDispositionRoot,
                    pendingOperationId,
                    successorRoot,
                    revisedOperationId
                )
            );
            bytes32 syntheticStateRoot = keccak256(
                abi.encode(
                    definitionRoot,
                    operationId,
                    acceptedDispositionRoot,
                    rejectedOperationId,
                    rejectedDispositionRoot,
                    pendingOperationId,
                    revisedOperationId,
                    allocationRoot,
                    token.balanceOf(ALICE),
                    token.balanceOf(BOB),
                    uint8(allocator.operation(operationId).state)
                )
            );
            IPrfNetworkCheckpoint.Checkpoint memory cp = IPrfNetworkCheckpoint.Checkpoint({
                networkGenesisRoot: genesis.chainInstanceGenesisRoot(),
                predecessorRoot: INITIAL_CHECKPOINT,
                eventManifestRoot: eventManifestRoot,
                dagStateRoot: syntheticStateRoot,
                policyRoot: POLICY,
                membershipRoot: INITIAL_MEMBERSHIP,
                resultingPolicyRoot: POLICY_V2,
                resultingMembershipRoot: INITIAL_MEMBERSHIP,
                frontierRoots: frontier,
                epoch: 0,
                resultingEpoch: 1,
                sequence: 1,
                eventCount: 12,
                proposerId: "synthetic-local-node",
                claimedTime: "2026-11-30T00:00:00Z"
            });
            // This single-member local profile authorizes the successor policy;
            // it does not imply the production witness threshold or independent replay.
            checkpoints.authorizeAuthorityTransition(
                INITIAL_CHECKPOINT,
                eventManifestRoot,
                1,
                1,
                POLICY_V2,
                INITIAL_MEMBERSHIP,
                abi.encode(keccak256("synthetic-owner-approved-policy-v2"))
            );
            bytes32 checkpointRoot = checkpoints.computeCheckpointRoot(cp);
            bytes32 digest = checkpoints.checkpointAuthorizationDigest(cp, checkpointRoot);
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_KEY, digest);
            bytes[] memory signatures = new bytes[](1);
            signatures[0] = abi.encodePacked(r, s, v);
            bytes32 certifiedRoot = checkpoints.propose(cp, signatures);
            assertEq(certifiedRoot, checkpointRoot);
            (bytes32 head, uint64 sequence) = checkpoints.canonicalHead();
            assertEq(head, certifiedRoot);
            assertEq(sequence, 1);
            emit SyntheticVerticalSliceRoots(
                definitionRoot, operationId, acceptedDispositionRoot, allocationRoot, certifiedRoot
            );
        }

        function _claimLeaf(
            address allocator,
            address token,
            bytes32 operationId,
            uint256 amount,
            bytes32 claimId,
            address recipient,
            uint256 allocation
        ) private view returns (bytes32) {
            bytes32 binding = keccak256(
                abi.encode(OPERATION_DOMAIN, block.chainid, allocator, token, operationId, amount)
            );
            return keccak256(abi.encode(LEAF_DOMAIN, binding, claimId, recipient, allocation));
        }
    }
