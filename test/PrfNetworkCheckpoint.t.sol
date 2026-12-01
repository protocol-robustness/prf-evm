// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {PrfNetworkCheckpoint} from "../src/core/PrfNetworkCheckpoint.sol";
import {IPrfNetworkCheckpoint} from "../src/interfaces/IPrfNetworkCheckpoint.sol";
import {IPrfChainInstanceGenesis} from "../src/interfaces/IPrfChainInstanceGenesis.sol";
import {IPrfCheckpointTransitionAuthorizer} from "../src/interfaces/IPrfCheckpointTransitionAuthorizer.sol";

contract MockCheckpointGenesis {
    bytes32 public constant chainInstanceGenesisRoot =
        0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa;

    function isSealedState() external pure returns (bool) {
        return true;
    }

    function executionChainId() external view returns (uint256) {
        return block.chainid;
    }
}

contract MockCheckpointAuthority is IPrfCheckpointTransitionAuthorizer {
    uint8 public threshold = 2;
    uint8 public faultBound = 0;
    uint8 public memberCount = 3;
    bytes32 public authorizedRoot;
    mapping(address => bool) public eligible;

    function setEligible(address signer, bool value) external {
        eligible[signer] = value;
    }

    function setAuthorizedRoot(bytes32 value) external {
        authorizedRoot = value;
    }

    function setQuorum(uint8 threshold_, uint8 faultBound_, uint8 memberCount_) external {
        threshold = threshold_;
        faultBound = faultBound_;
        memberCount = memberCount_;
    }

    function quorum(bytes32, bytes32, uint64) external view returns (uint8, uint8, uint8) {
        return (threshold, faultBound, memberCount);
    }

    function isEligible(bytes32, bytes32, address signer, uint64) external view returns (bool) {
        return eligible[signer];
    }

    function isAuthorized(bytes32, bytes32, bytes32 root, bytes calldata) external view returns (bool) {
        return authorizedRoot == root;
    }
}

contract PrfNetworkCheckpointTest is Test {
    uint256 private constant KEY_A = 0xA11CE;
    uint256 private constant KEY_B = 0xB0B;
    bytes32 private constant GENESIS = 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa;
    bytes32 private constant INITIAL_CHECKPOINT = keccak256("trusted-sequence-zero-checkpoint");
    bytes32 private constant POLICY = keccak256("checkpoint-policy");
    bytes32 private constant MEMBERSHIP = keccak256("checkpoint-membership");

    event CheckpointCertified(
        bytes32 indexed checkpointRoot,
        bytes32 indexed predecessorRoot,
        uint64 indexed sequence,
        uint64 epoch,
        bytes32 eventManifestRoot,
        uint64 eventCount,
        bytes32 dagStateRoot,
        bytes32 frontierManifestRoot,
        bytes32 policyRoot,
        bytes32 membershipRoot,
        bytes32 resultingPolicyRoot,
        bytes32 resultingMembershipRoot
    );

    MockCheckpointAuthority private authority;
    PrfNetworkCheckpoint private checkpoints;

    function setUp() public {
        authority = new MockCheckpointAuthority();
        authority.setEligible(vm.addr(KEY_A), true);
        authority.setEligible(vm.addr(KEY_B), true);
        checkpoints = new PrfNetworkCheckpoint(
            IPrfChainInstanceGenesis(address(new MockCheckpointGenesis())),
            IPrfCheckpointTransitionAuthorizer(address(authority)),
            INITIAL_CHECKPOINT,
            POLICY,
            MEMBERSHIP,
            0
        );
    }

    function testCanonicalCheckpointRootMatchesPRFClojureVector() public {
        string memory vector = vm.readFile("test/fixtures/prf-network-checkpoint-v1-vector.json");
        bytes32[] memory frontier = new bytes32[](2);
        frontier[0] = vm.parseJsonBytes32(vector, ".frontierRoots[0]");
        frontier[1] = vm.parseJsonBytes32(vector, ".frontierRoots[1]");
        IPrfNetworkCheckpoint.Checkpoint memory cp = IPrfNetworkCheckpoint.Checkpoint({
            networkGenesisRoot: vm.parseJsonBytes32(vector, ".networkGenesisRoot"),
            predecessorRoot: vm.parseJsonBytes32(vector, ".predecessorRoot"),
            eventManifestRoot: vm.parseJsonBytes32(vector, ".eventManifestRoot"),
            dagStateRoot: vm.parseJsonBytes32(vector, ".dagStateRoot"),
            policyRoot: vm.parseJsonBytes32(vector, ".policyRoot"),
            membershipRoot: vm.parseJsonBytes32(vector, ".membershipRoot"),
            resultingPolicyRoot: vm.parseJsonBytes32(vector, ".resultingPolicyRoot"),
            resultingMembershipRoot: vm.parseJsonBytes32(vector, ".resultingMembershipRoot"),
            frontierRoots: frontier,
            epoch: uint64(vm.parseJsonUint(vector, ".epoch")),
            resultingEpoch: uint64(vm.parseJsonUint(vector, ".resultingEpoch")),
            sequence: uint64(vm.parseJsonUint(vector, ".sequence")),
            eventCount: uint64(vm.parseJsonUint(vector, ".eventCount")),
            proposerId: vm.parseJsonString(vector, ".proposerId"),
            claimedTime: vm.parseJsonString(vector, ".claimedTime")
        });
        assertEq(checkpoints.computeCheckpointRoot(cp), vm.parseJsonBytes32(vector, ".checkpointRoot"));
    }

    function _candidate(uint64 sequence, bytes32 predecessor, bytes32 stateRoot)
        private
        view
        returns (IPrfNetworkCheckpoint.Checkpoint memory cp)
    {
        bytes32[] memory frontier = new bytes32[](1);
        frontier[0] = keccak256(abi.encode("frontier", sequence, stateRoot));
        cp = IPrfNetworkCheckpoint.Checkpoint({
            networkGenesisRoot: GENESIS,
            predecessorRoot: predecessor,
            eventManifestRoot: keccak256(abi.encode("manifest", sequence, stateRoot)),
            dagStateRoot: stateRoot,
            policyRoot: POLICY,
            membershipRoot: MEMBERSHIP,
            resultingPolicyRoot: POLICY,
            resultingMembershipRoot: MEMBERSHIP,
            frontierRoots: frontier,
            epoch: 0,
            resultingEpoch: 0,
            sequence: sequence,
            eventCount: 1,
            proposerId: "witness:publisher",
            claimedTime: ""
        });
    }

    function _sign(IPrfNetworkCheckpoint.Checkpoint memory cp, uint256 key) private returns (bytes memory signature) {
        bytes32 root = checkpoints.computeCheckpointRoot(cp);
        bytes32 digest = checkpoints.checkpointAuthorizationDigest(cp, root);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        signature = abi.encodePacked(r, s, v);
    }

    function _twoSignatures(IPrfNetworkCheckpoint.Checkpoint memory cp) private returns (bytes[] memory signatures) {
        signatures = new bytes[](2);
        signatures[0] = _sign(cp, KEY_A);
        signatures[1] = _sign(cp, KEY_B);
    }

    function _createNestedConflicts()
        private
        returns (bytes32 branchRoot, bytes32 firstChildRoot, bytes32 competingChildRoot)
    {
        IPrfNetworkCheckpoint.Checkpoint memory branch =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("nested-branch-a"));
        branchRoot = checkpoints.propose(branch, _twoSignatures(branch));

        IPrfNetworkCheckpoint.Checkpoint memory firstChild =
            _candidate(2, branchRoot, keccak256("nested-child-a"));
        firstChildRoot = checkpoints.propose(firstChild, _twoSignatures(firstChild));

        IPrfNetworkCheckpoint.Checkpoint memory competingChild =
            _candidate(2, branchRoot, keccak256("nested-child-b"));
        competingChildRoot = checkpoints.computeCheckpointRoot(competingChild);
        checkpoints.propose(competingChild, _twoSignatures(competingChild));

        IPrfNetworkCheckpoint.Checkpoint memory competingBranch =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("nested-branch-b"));
        checkpoints.propose(competingBranch, _twoSignatures(competingBranch));
        (bytes32 head,) = checkpoints.canonicalHead();
        assertEq(head, bytes32(0));
    }

    function testCertifiedCheckpointExtendsPinnedGenesisAndPersistsEndorsements() public {
        IPrfNetworkCheckpoint.Checkpoint memory cp = _candidate(1, INITIAL_CHECKPOINT, keccak256("state-1"));
        bytes32 expectedRoot = checkpoints.computeCheckpointRoot(cp);
        vm.expectEmit(true, true, true, false, address(checkpoints));
        emit CheckpointCertified(
            expectedRoot,
            cp.predecessorRoot,
            cp.sequence,
            cp.epoch,
            cp.eventManifestRoot,
            cp.eventCount,
            cp.dagStateRoot,
            bytes32(0),
            cp.policyRoot,
            cp.membershipRoot,
            cp.resultingPolicyRoot,
            cp.resultingMembershipRoot
        );
        bytes32 root = checkpoints.propose(cp, _twoSignatures(cp));
        assertEq(checkpoints.computeCheckpointRoot(cp), root);
        assertTrue(checkpoints.signerEndorsement(root, vm.addr(KEY_A)));
        assertTrue(checkpoints.signerEndorsement(root, vm.addr(KEY_B)));
        (bytes32 head, uint64 sequence) = checkpoints.canonicalHead();
        assertEq(head, root);
        assertEq(sequence, 1);
        assertTrue(checkpoints.conflictSafetyProven(root));
    }

    function testWrongGenesisStaleSequenceAndDuplicateSignersFailClosed() public {
        IPrfNetworkCheckpoint.Checkpoint memory wrong =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("wrong-genesis-state"));
        wrong.networkGenesisRoot = keccak256("wrong-genesis");
        bytes[] memory wrongSignatures = _twoSignatures(wrong);
        vm.expectRevert(IPrfNetworkCheckpoint.WrongCheckpointDomain.selector);
        checkpoints.propose(wrong, wrongSignatures);

        IPrfNetworkCheckpoint.Checkpoint memory stale = _candidate(2, INITIAL_CHECKPOINT, keccak256("skipped-sequence"));
        bytes[] memory staleSignatures = _twoSignatures(stale);
        vm.expectRevert(abi.encodeWithSelector(IPrfNetworkCheckpoint.StaleCheckpoint.selector, 1, 2));
        checkpoints.propose(stale, staleSignatures);

        IPrfNetworkCheckpoint.Checkpoint memory cp =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("duplicate-signer-state"));
        bytes[] memory duplicate = new bytes[](2);
        duplicate[0] = _sign(cp, KEY_A);
        duplicate[1] = duplicate[0];
        vm.expectRevert(
            abi.encodeWithSelector(IPrfNetworkCheckpoint.DuplicateCheckpointSigner.selector, vm.addr(KEY_A))
        );
        checkpoints.propose(cp, duplicate);
    }

    function testSignatureFromAnotherChainDomainCannotBeReplayed() public {
        IPrfNetworkCheckpoint.Checkpoint memory cp =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("cross-chain-signature"));
        vm.chainId(31338);
        bytes[] memory foreignSignatures = _twoSignatures(cp);
        vm.chainId(31337);

        vm.expectRevert();
        checkpoints.propose(cp, foreignSignatures);
    }

    function testCompetingCertificatesArePreservedUntilAuthorizedResolution() public {
        IPrfNetworkCheckpoint.Checkpoint memory first =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("competing-state-a"));
        bytes32 firstRoot = checkpoints.propose(first, _twoSignatures(first));
        IPrfNetworkCheckpoint.Checkpoint memory second =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("competing-state-b"));
        bytes32 secondRoot = checkpoints.computeCheckpointRoot(second);
        checkpoints.propose(second, _twoSignatures(second));

        assertTrue(checkpoints.hasConflict(INITIAL_CHECKPOINT));
        assertEq(checkpoints.checkpoint(firstRoot).dagStateRoot, first.dagStateRoot);
        assertEq(checkpoints.checkpoint(secondRoot).dagStateRoot, second.dagStateRoot);
        (bytes32 head, uint64 sequence) = checkpoints.canonicalHead();
        assertEq(head, bytes32(0));
        assertEq(sequence, 0);

        bytes32 resolution =
            sha256(abi.encodePacked("prf.checkpoint-conflict-resolution.v1", INITIAL_CHECKPOINT, secondRoot));
        authority.setAuthorizedRoot(resolution);
        checkpoints.resolveConflict(INITIAL_CHECKPOINT, secondRoot, hex"01");
        assertFalse(checkpoints.hasConflict(INITIAL_CHECKPOINT));
        (head, sequence) = checkpoints.canonicalHead();
        assertEq(head, secondRoot);
        assertEq(sequence, 1);
    }

    function testResolvingOlderConflictRestoresTipOfSelectedBranch() public {
        IPrfNetworkCheckpoint.Checkpoint memory first =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("selected-branch-first"));
        bytes32 firstRoot = checkpoints.propose(first, _twoSignatures(first));
        IPrfNetworkCheckpoint.Checkpoint memory descendant =
            _candidate(2, firstRoot, keccak256("selected-branch-descendant"));
        bytes32 descendantRoot = checkpoints.propose(descendant, _twoSignatures(descendant));

        IPrfNetworkCheckpoint.Checkpoint memory competing =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("competing-branch-first"));
        bytes32 competingRoot = checkpoints.computeCheckpointRoot(competing);
        checkpoints.propose(competing, _twoSignatures(competing));

        bytes32 resolution =
            sha256(abi.encodePacked("prf.checkpoint-conflict-resolution.v1", INITIAL_CHECKPOINT, firstRoot));
        authority.setAuthorizedRoot(resolution);
        checkpoints.resolveConflict(INITIAL_CHECKPOINT, firstRoot, hex"03");

        (bytes32 head, uint64 sequence) = checkpoints.canonicalHead();
        assertEq(head, descendantRoot);
        assertEq(sequence, 2);
        assertEq(checkpoints.checkpoint(competingRoot).sequence, 1);
    }

    function testNestedConflictsKeepHeadClosedUntilBothDecisionsResolve() public {
        (bytes32 branchRoot,, bytes32 selectedChildRoot) = _createNestedConflicts();

        bytes32 childResolution =
            sha256(abi.encodePacked("prf.checkpoint-conflict-resolution.v1", branchRoot, selectedChildRoot));
        authority.setAuthorizedRoot(childResolution);
        checkpoints.resolveConflict(branchRoot, selectedChildRoot, hex"05");
        (bytes32 head, uint64 sequence) = checkpoints.canonicalHead();
        assertEq(head, bytes32(0));
        assertEq(sequence, 0);

        bytes32 branchResolution =
            sha256(abi.encodePacked("prf.checkpoint-conflict-resolution.v1", INITIAL_CHECKPOINT, branchRoot));
        authority.setAuthorizedRoot(branchResolution);
        checkpoints.resolveConflict(INITIAL_CHECKPOINT, branchRoot, hex"06");

        (head, sequence) = checkpoints.canonicalHead();
        assertEq(head, selectedChildRoot);
        assertEq(sequence, 2);
    }

    function testNestedConflictResolutionCanProceedFromAncestorToDescendant() public {
        (bytes32 branchRoot,, bytes32 selectedChildRoot) = _createNestedConflicts();

        bytes32 branchResolution =
            sha256(abi.encodePacked("prf.checkpoint-conflict-resolution.v1", INITIAL_CHECKPOINT, branchRoot));
        authority.setAuthorizedRoot(branchResolution);
        checkpoints.resolveConflict(INITIAL_CHECKPOINT, branchRoot, hex"07");
        (bytes32 head, uint64 sequence) = checkpoints.canonicalHead();
        assertEq(head, bytes32(0));
        assertEq(sequence, 0);

        bytes32 childResolution =
            sha256(abi.encodePacked("prf.checkpoint-conflict-resolution.v1", branchRoot, selectedChildRoot));
        authority.setAuthorizedRoot(childResolution);
        checkpoints.resolveConflict(branchRoot, selectedChildRoot, hex"08");

        (head, sequence) = checkpoints.canonicalHead();
        assertEq(head, selectedChildRoot);
        assertEq(sequence, 2);
    }

    function testPolicyAndMembershipRotationRequiresOutgoingAuthorityAndActivatesNextEpoch() public {
        bytes32 nextPolicy = keccak256("next-policy");
        bytes32 nextMembership = keccak256("next-membership");
        bytes32 manifest = keccak256("rotation-manifest");
        bytes32 transition = sha256(
            abi.encodePacked(
                "prf.checkpoint-authority-transition.v1",
                GENESIS,
                INITIAL_CHECKPOINT,
                manifest,
                uint256(1),
                uint256(1),
                nextPolicy,
                nextMembership
            )
        );
        authority.setAuthorizedRoot(transition);
        checkpoints.authorizeAuthorityTransition(
            INITIAL_CHECKPOINT, manifest, 1, 1, nextPolicy, nextMembership, hex"02"
        );

        IPrfNetworkCheckpoint.Checkpoint memory cp =
            _candidate(1, INITIAL_CHECKPOINT, keccak256("rotated-authority-state"));
        cp.eventManifestRoot = manifest;
        cp.resultingPolicyRoot = nextPolicy;
        cp.resultingMembershipRoot = nextMembership;
        cp.resultingEpoch = 1;
        bytes32 firstRoot = checkpoints.propose(cp, _twoSignatures(cp));
        assertEq(checkpoints.checkpoint(firstRoot).resultingPolicyRoot, nextPolicy);

        IPrfNetworkCheckpoint.Checkpoint memory next = _candidate(2, firstRoot, keccak256("next-epoch-state"));
        next.policyRoot = nextPolicy;
        next.membershipRoot = nextMembership;
        next.resultingPolicyRoot = nextPolicy;
        next.resultingMembershipRoot = nextMembership;
        next.epoch = 1;
        next.resultingEpoch = 1;
        bytes32 nextRoot = checkpoints.propose(next, _twoSignatures(next));
        assertEq(checkpoints.checkpoint(nextRoot).sequence, 2);
    }
}
