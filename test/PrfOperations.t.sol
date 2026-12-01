// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IPrfOperations} from "../src/interfaces/IPrfOperations.sol";
import {IPrfRegistry} from "../src/interfaces/IPrfRegistry.sol";
import {IPrfChainInstanceGenesis} from "../src/interfaces/IPrfChainInstanceGenesis.sol";
import {PrfRegistry} from "../src/core/PrfRegistry.sol";
import {PrfOperations} from "../src/core/PrfOperations.sol";
import {IPrfOperationPolicyEvaluator} from "../src/interfaces/IPrfOperationPolicyEvaluator.sol";

contract MockOperationsGenesis {
    bytes32 public constant chainInstanceGenesisRoot = keccak256("network-genesis");

    function isSealedState() external pure returns (bool) {
        return true;
    }

    function executionChainId() external view returns (uint256) {
        return block.chainid;
    }
}

contract ConfigurableOperationsGenesis {
    bytes32 public immutable chainInstanceGenesisRoot;
    bool private _sealed;
    uint256 private _executionChainId;

    constructor(bytes32 root_, bool sealed_, uint256 executionChainId_) {
        chainInstanceGenesisRoot = root_;
        _sealed = sealed_;
        _executionChainId = executionChainId_;
    }

    function isSealedState() external view returns (bool) {
        return _sealed;
    }

    function executionChainId() external view returns (uint256) {
        return _executionChainId;
    }
}

contract MockOperationPolicy is IPrfOperationPolicyEvaluator {
    bytes32 public expectedPolicyRoot;
    bytes32 public expectedAuthorizationRoot;
    bool public accept;

    function setExpected(bytes32 policyRoot, bytes32 authorizationRoot, bool accept_) external {
        expectedPolicyRoot = policyRoot;
        expectedAuthorizationRoot = authorizationRoot;
        accept = accept_;
    }

    function isAuthorized(bytes32 policyRoot, bytes32 authorizationRoot, bytes calldata) external view returns (bool) {
        return accept && policyRoot == expectedPolicyRoot && authorizationRoot == expectedAuthorizationRoot;
    }
}

contract PrfOperationsTest is Test {
    address private constant OWNER = address(0xA11CE);
    bytes32 private constant SUBMITTER = bytes32(uint256(uint160(address(0xB0B))));
    bytes32 private constant SCOPE = keccak256("operations-scope");
    bytes32 private constant DEF_ID = keccak256("use-case");
    bytes32 private constant KIND = keccak256("use-case");
    bytes32 private constant POLICY = keccak256("policy-v1");
    bytes32 private constant INPUT = keccak256("inputs");
    bytes32 private constant EVIDENCE = keccak256("evidence");
    uint64 private constant VALID_UNTIL = 2_000_000_000;

    PrfRegistry private registry;
    PrfOperations private operations;
    MockOperationPolicy private policy;
    bytes32 private revisionRoot;

    event OperationSubmitted(
        bytes32 indexed operationId,
        bytes32 indexed scopeId,
        bytes32 indexed useCaseRevisionRoot,
        bytes32 policyRoot,
        bytes32 inputRoot,
        bytes32 evidenceRoot,
        bytes32 submitter,
        uint64 nonce,
        uint64 validUntil
    );
    event OperationDispositionRecorded(
        bytes32 indexed operationId, IPrfOperations.Disposition disposition, bytes32 dispositionRoot, bytes32 policyRoot
    );

    function setUp() public {
        registry = new PrfRegistry();
        policy = new MockOperationPolicy();
        operations = new PrfOperations(
            IPrfRegistry(address(registry)), IPrfChainInstanceGenesis(address(new MockOperationsGenesis())), policy
        );
        IPrfRegistry.Definition memory value = IPrfRegistry.Definition({
            scopeId: SCOPE,
            definitionId: DEF_ID,
            kind: KIND,
            contentRoot: keccak256("content-v1"),
            policyRoot: POLICY,
            predecessorRoot: bytes32(0),
            version: 1,
            owner: OWNER
        });
        revisionRoot = registry.publish(value);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEF_ID, revisionRoot);
    }

    function _submit(uint64 nonce, uint64 validUntil) private returns (bytes32 operationId) {
        vm.prank(address(uint160(uint256(SUBMITTER))));
        operationId = operations.submit(SCOPE, revisionRoot, POLICY, INPUT, EVIDENCE, SUBMITTER, nonce, validUntil);
    }

    function testCanonicalSubmissionIsDiscoverablePendingAndNonceBound() public {
        bytes32 expected =
            operations.computeOperationId(SCOPE, revisionRoot, POLICY, INPUT, EVIDENCE, SUBMITTER, 7, VALID_UNTIL);
        vm.expectEmit(true, true, true, true, address(operations));
        emit OperationSubmitted(expected, SCOPE, revisionRoot, POLICY, INPUT, EVIDENCE, SUBMITTER, 7, VALID_UNTIL);
        bytes32 operationId = _submit(7, VALID_UNTIL);

        IPrfOperations.Submission memory value = operations.submission(operationId);
        assertEq(value.operationId, expected);
        assertEq(value.scopeId, SCOPE);
        assertEq(value.useCaseRevisionRoot, revisionRoot);
        assertEq(value.policyRoot, POLICY);
        assertEq(value.inputRoot, INPUT);
        assertEq(value.evidenceRoot, EVIDENCE);
        assertEq(value.submitter, SUBMITTER);
        assertEq(value.nonce, 7);
        assertEq(uint8(value.disposition), uint8(IPrfOperations.Disposition.None));
        assertTrue(operations.nonceUsed(SCOPE, SUBMITTER, 7));
    }

    function testCrossLanguageOperationAndDispositionRootsMatchFixture() public {
        string memory vector = vm.readFile("test/fixtures/prf-operation-v1-vector.json");
        bytes32 operationRoot = operations.computeOperationIdFor(
            vm.parseJsonAddress(vector, ".operationsAddress"),
            vm.parseJsonBytes32(vector, ".genesisRoot"),
            vm.parseJsonUint(vector, ".chainId"),
            vm.parseJsonBytes32(vector, ".scopeId"),
            vm.parseJsonBytes32(vector, ".useCaseRevisionRoot"),
            vm.parseJsonBytes32(vector, ".policyRoot"),
            vm.parseJsonBytes32(vector, ".inputRoot"),
            vm.parseJsonBytes32(vector, ".evidenceRoot"),
            vm.parseJsonBytes32(vector, ".submitter"),
            uint64(vm.parseJsonUint(vector, ".nonce")),
            uint64(vm.parseJsonUint(vector, ".validUntil"))
        );
        assertEq(operationRoot, vm.parseJsonBytes32(vector, ".operationRoot"));
        assertEq(
            operations.computeDispositionAuthorizationRootFor(
                operationRoot,
                vm.parseJsonBytes32(vector, ".policyRoot"),
                IPrfOperations.Disposition.Accepted,
                vm.parseJsonBytes32(vector, ".dispositionRoot")
            ),
            vm.parseJsonBytes32(vector, ".dispositionAuthorizationRoot")
        );
    }

    function testNonceReplayAndForeignSubmitterAreRejected() public {
        _submit(3, VALID_UNTIL);
        vm.expectRevert(abi.encodeWithSelector(IPrfOperations.NonceAlreadyUsed.selector, SCOPE, SUBMITTER, 3));
        _submit(3, VALID_UNTIL);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPrfOperations.SubmitterMismatch.selector, bytes32(uint256(uint160(address(this)))), SUBMITTER
            )
        );
        operations.submit(SCOPE, revisionRoot, POLICY, INPUT, EVIDENCE, SUBMITTER, 4, VALID_UNTIL);
    }

    function testStaleOrSubstitutedPolicyIsRejectedAtSubmission() public {
        vm.expectRevert(
            abi.encodeWithSelector(IPrfOperations.PolicyRootMismatch.selector, POLICY, keccak256("policy-v2"))
        );
        vm.prank(address(uint160(uint256(SUBMITTER))));
        operations.submit(SCOPE, revisionRoot, keccak256("policy-v2"), INPUT, EVIDENCE, SUBMITTER, 1, VALID_UNTIL);

        IPrfRegistry.Definition memory successor = IPrfRegistry.Definition({
            scopeId: SCOPE,
            definitionId: DEF_ID,
            kind: KIND,
            contentRoot: keccak256("content-v2"),
            policyRoot: keccak256("policy-v2"),
            predecessorRoot: revisionRoot,
            version: 2,
            owner: OWNER
        });
        bytes32 nextRoot = registry.publish(successor);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEF_ID, nextRoot);
        vm.expectRevert(abi.encodeWithSelector(IPrfOperations.InactiveRevision.selector, revisionRoot));
        _submit(2, VALID_UNTIL);
    }

    function testUnsealedWrongChainAndZeroGenesisAreRejectedAtSubmission() public {
        IPrfChainInstanceGenesis wrongChainGenesis =
            IPrfChainInstanceGenesis(address(new ConfigurableOperationsGenesis(keccak256("genesis"), true, block.chainid + 1)));
        PrfOperations wrongChainOperations = new PrfOperations(
            IPrfRegistry(address(registry)), wrongChainGenesis, IPrfOperationPolicyEvaluator(address(policy))
        );
        vm.expectRevert(IPrfOperations.InvalidGenesis.selector);
        vm.prank(address(uint160(uint256(SUBMITTER))));
        wrongChainOperations.submit(SCOPE, revisionRoot, POLICY, INPUT, EVIDENCE, SUBMITTER, 20, VALID_UNTIL);

        IPrfChainInstanceGenesis unsealedGenesis =
            IPrfChainInstanceGenesis(address(new ConfigurableOperationsGenesis(keccak256("genesis"), false, block.chainid)));
        PrfOperations unsealedOperations = new PrfOperations(
            IPrfRegistry(address(registry)), unsealedGenesis, IPrfOperationPolicyEvaluator(address(policy))
        );
        vm.expectRevert(IPrfOperations.InvalidGenesis.selector);
        vm.prank(address(uint160(uint256(SUBMITTER))));
        unsealedOperations.submit(SCOPE, revisionRoot, POLICY, INPUT, EVIDENCE, SUBMITTER, 21, VALID_UNTIL);

        IPrfChainInstanceGenesis zeroRootGenesis =
            IPrfChainInstanceGenesis(address(new ConfigurableOperationsGenesis(bytes32(0), true, block.chainid)));
        PrfOperations zeroRootOperations = new PrfOperations(
            IPrfRegistry(address(registry)), zeroRootGenesis, IPrfOperationPolicyEvaluator(address(policy))
        );
        vm.expectRevert(IPrfOperations.InvalidGenesis.selector);
        vm.prank(address(uint160(uint256(SUBMITTER))));
        zeroRootOperations.submit(SCOPE, revisionRoot, POLICY, INPUT, EVIDENCE, SUBMITTER, 22, VALID_UNTIL);
    }

    function testAuthorizedDispositionIsWriteOnceAndBoundToPinnedPolicy() public {
        bytes32 operationId = _submit(8, VALID_UNTIL);
        bytes32 dispositionRoot = keccak256("accepted-evidence-disposition");
        bytes32 authRoot =
            operations.dispositionAuthorizationRoot(operationId, IPrfOperations.Disposition.Accepted, dispositionRoot);
        policy.setExpected(POLICY, authRoot, true);
        vm.expectEmit(true, false, false, true, address(operations));
        emit OperationDispositionRecorded(operationId, IPrfOperations.Disposition.Accepted, dispositionRoot, POLICY);
        operations.recordDisposition(operationId, IPrfOperations.Disposition.Accepted, dispositionRoot, hex"01");
        assertEq(uint8(operations.submission(operationId).disposition), uint8(IPrfOperations.Disposition.Accepted));
        vm.expectRevert(
            abi.encodeWithSelector(
                IPrfOperations.AlreadyDisposed.selector, operationId, IPrfOperations.Disposition.Accepted
            )
        );
        operations.recordDisposition(operationId, IPrfOperations.Disposition.Rejected, keccak256("x"), hex"01");
    }

    function testInvalidPolicyAuthorizationCannotRecordDisposition() public {
        bytes32 operationId = _submit(9, VALID_UNTIL);
        bytes32 root = keccak256("reject-evidence");
        bytes32 authRoot =
            operations.dispositionAuthorizationRoot(operationId, IPrfOperations.Disposition.Rejected, root);
        policy.setExpected(POLICY, authRoot, false);
        vm.expectRevert(abi.encodeWithSelector(IPrfOperations.InvalidAuthorization.selector, authRoot));
        operations.recordDisposition(operationId, IPrfOperations.Disposition.Rejected, root, hex"01");
    }

    function testRejectedDispositionEventBindsOperationEvidenceAndPolicy() public {
        bytes32 operationId = _submit(12, VALID_UNTIL);
        bytes32 dispositionRoot = keccak256("rejected-operation-evidence");
        bytes32 authRoot = operations.dispositionAuthorizationRoot(
            operationId, IPrfOperations.Disposition.Rejected, dispositionRoot
        );
        policy.setExpected(POLICY, authRoot, true);

        vm.expectEmit(true, false, false, true, address(operations));
        emit OperationDispositionRecorded(
            operationId, IPrfOperations.Disposition.Rejected, dispositionRoot, POLICY
        );
        operations.recordDisposition(
            operationId, IPrfOperations.Disposition.Rejected, dispositionRoot, hex"01"
        );
        assertEq(operations.submission(operationId).evidenceRoot, EVIDENCE);
    }

    function testPermissionlessExpiryHasDeterministicTerminalEvidence() public {
        uint64 expiry = uint64(block.timestamp + 10);
        bytes32 operationId = _submit(10, expiry);
        vm.expectRevert(abi.encodeWithSelector(IPrfOperations.NotExpired.selector, expiry));
        operations.expire(operationId);
        vm.warp(expiry);
        bytes32 expiryRoot = sha256(abi.encodePacked("prf.operation-expiry.v1", operationId, POLICY, uint256(expiry)));
        vm.expectEmit(true, false, false, true, address(operations));
        emit OperationDispositionRecorded(operationId, IPrfOperations.Disposition.Expired, expiryRoot, POLICY);
        operations.expire(operationId);
        IPrfOperations.Submission memory value = operations.submission(operationId);
        assertEq(uint8(value.disposition), uint8(IPrfOperations.Disposition.Expired));
        assertEq(value.dispositionRoot, expiryRoot);
    }

    function testCancellationRequiresPinnedPolicyAuthorization() public {
        bytes32 operationId = _submit(11, VALID_UNTIL);
        bytes32 root = sha256(abi.encodePacked("prf.operation-cancel.v1", operationId, POLICY, EVIDENCE));
        bytes32 authRoot =
            operations.dispositionAuthorizationRoot(operationId, IPrfOperations.Disposition.Cancelled, root);
        policy.setExpected(POLICY, authRoot, true);
        vm.expectEmit(true, false, false, true, address(operations));
        emit OperationDispositionRecorded(operationId, IPrfOperations.Disposition.Cancelled, root, POLICY);
        operations.cancel(operationId, hex"02");
        assertEq(uint8(operations.submission(operationId).disposition), uint8(IPrfOperations.Disposition.Cancelled));
    }
}
