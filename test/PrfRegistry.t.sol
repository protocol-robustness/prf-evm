// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {PrfRegistry} from "../src/core/PrfRegistry.sol";
import {IPrfRegistry} from "../src/interfaces/IPrfRegistry.sol";

contract PrfRegistryTest is Test {
    address private constant OWNER = address(0xA11CE);
    address private constant NEXT_OWNER = address(0xB0B);
    address private constant PUBLISHER = address(0xCAFE);
    address private constant ATTACKER = address(0xBAD);

    bytes32 private constant SCOPE = keccak256("owner-scoped-use-case");
    bytes32 private constant DEFINITION_ID = keccak256("pro-rata-v1");
    bytes32 private constant KIND = keccak256("use-case");
    bytes32 private constant CONTENT_ROOT_1 = keccak256("definition-one");
    bytes32 private constant CONTENT_ROOT_2 = keccak256("definition-two");
    bytes32 private constant POLICY_ROOT_1 = keccak256("policy-one");
    bytes32 private constant POLICY_ROOT_2 = keccak256("policy-two");

    PrfRegistry private registry;

    event DefinitionPublished(
        bytes32 indexed scopeId,
        bytes32 indexed definitionId,
        bytes32 indexed revisionRoot,
        address publisher,
        bytes32 kind,
        bytes32 contentRoot,
        bytes32 policyRoot,
        bytes32 predecessorRoot,
        uint64 version
    );
    event DefinitionOwnerCommitted(
        bytes32 indexed scopeId, bytes32 indexed definitionId, bytes32 indexed revisionRoot, address owner
    );
    event CanonicalRevisionSelected(
        bytes32 indexed scopeId,
        bytes32 indexed definitionId,
        bytes32 indexed revisionRoot,
        address owner,
        bytes32 previousRoot,
        uint64 version
    );

    function setUp() public {
        registry = new PrfRegistry();
    }

    function _definition(
        address owner,
        bytes32 contentRoot,
        bytes32 policyRoot,
        bytes32 predecessorRoot,
        uint64 version
    ) private pure returns (IPrfRegistry.Definition memory) {
        return IPrfRegistry.Definition({
            scopeId: SCOPE,
            definitionId: DEFINITION_ID,
            kind: KIND,
            contentRoot: contentRoot,
            policyRoot: policyRoot,
            predecessorRoot: predecessorRoot,
            version: version,
            owner: owner
        });
    }

    function _publish(IPrfRegistry.Definition memory value) private returns (bytes32) {
        return registry.publish(value);
    }

    function testDefinitionRootMatchesSharedCrossLanguageVector() public {
        string memory vector = vm.readFile("test/fixtures/prf-registry-definition-v1-vector.json");
        IPrfRegistry.Definition memory value = IPrfRegistry.Definition({
            scopeId: vm.parseJsonBytes32(vector, ".scopeId"),
            definitionId: vm.parseJsonBytes32(vector, ".definitionId"),
            kind: vm.parseJsonBytes32(vector, ".kind"),
            contentRoot: vm.parseJsonBytes32(vector, ".contentRoot"),
            policyRoot: vm.parseJsonBytes32(vector, ".policyRoot"),
            predecessorRoot: vm.parseJsonBytes32(vector, ".predecessorRoot"),
            version: uint64(vm.parseJsonUint(vector, ".version")),
            owner: vm.parseJsonAddress(vector, ".owner")
        });

        assertEq(
            registry.computeRevisionRoot(value),
            vm.parseJsonBytes32(vector, ".revisionRoot"),
            "registry definition root differs from shared PRF vector"
        );
    }

    function testPublishIsPermissionlessAndDoesNotSelectOrAccept() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 root = registry.computeRevisionRoot(first);

        vm.expectEmit(true, true, true, true, address(registry));
        emit DefinitionPublished(
            SCOPE, DEFINITION_ID, root, PUBLISHER, KIND, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1
        );
        vm.expectEmit(true, true, true, true, address(registry));
        emit DefinitionOwnerCommitted(SCOPE, DEFINITION_ID, root, OWNER);
        vm.prank(PUBLISHER);
        assertEq(registry.publish(first), root);

        assertTrue(registry.isPublished(root));
        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), bytes32(0));
        assertEq(registry.scopeOwner(SCOPE), address(0));
    }

    function testExactDuplicatePublicationIsIdempotent() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 root = _publish(first);

        vm.recordLogs();
        vm.prank(ATTACKER);
        assertEq(registry.publish(first), root);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(logs.length, 0, "identical retry must not emit a second publication");
        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), bytes32(0));
    }

    function testChangedStoredDefinitionAtExistingRootFailsAsCollision() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 root = _publish(first);

        // Simulate corrupted storage after publication; a real SHA-256 collision is not needed to exercise the guard.
        bytes32 definitionSlot = keccak256(abi.encode(root, uint256(0)));
        vm.store(address(registry), bytes32(uint256(definitionSlot) + 3), keccak256("corrupted-content-root"));

        vm.expectRevert(abi.encodeWithSelector(IPrfRegistry.DefinitionRootCollision.selector, root));
        registry.publish(first);
    }

    function testOnlyScopeOwnerCanSelectCanonicalRevision() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 firstRoot = _publish(first);

        vm.expectEmit(true, true, true, true, address(registry));
        emit CanonicalRevisionSelected(SCOPE, DEFINITION_ID, firstRoot, OWNER, bytes32(0), 1);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, firstRoot);

        IPrfRegistry.Definition memory second = _definition(OWNER, CONTENT_ROOT_2, POLICY_ROOT_1, firstRoot, 2);
        bytes32 secondRoot = _publish(second);

        vm.expectRevert(abi.encodeWithSelector(IPrfRegistry.OnlyScopeOwner.selector, ATTACKER, OWNER));
        vm.prank(ATTACKER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, secondRoot);

        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), firstRoot);
    }

    function testStalePredecessorRejectsCanonicalUpdate() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 firstRoot = _publish(first);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, firstRoot);

        bytes32 staleRoot = keccak256("not-the-canonical-parent");
        IPrfRegistry.Definition memory stale = _definition(OWNER, CONTENT_ROOT_2, POLICY_ROOT_1, staleRoot, 2);
        bytes32 staleRevision = _publish(stale);

        vm.expectRevert(abi.encodeWithSelector(IPrfRegistry.StalePredecessor.selector, firstRoot, staleRoot));
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, staleRevision);

        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), firstRoot);
    }

    function testPolicySubstitutionCannotBeSelectedByAnotherOwner() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 firstRoot = _publish(first);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, firstRoot);

        IPrfRegistry.Definition memory substituted = _definition(ATTACKER, CONTENT_ROOT_2, POLICY_ROOT_2, firstRoot, 2);
        bytes32 substitutedRoot = _publish(substituted);

        vm.expectRevert(abi.encodeWithSelector(IPrfRegistry.OnlyScopeOwner.selector, ATTACKER, OWNER));
        vm.prank(ATTACKER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, substitutedRoot);

        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), firstRoot);
        assertEq(registry.definition(substitutedRoot).policyRoot, POLICY_ROOT_2);
    }

    function testVersionMustAdvanceExactlyOnce() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 firstRoot = _publish(first);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, firstRoot);

        IPrfRegistry.Definition memory skipped = _definition(OWNER, CONTENT_ROOT_2, POLICY_ROOT_1, firstRoot, 3);
        bytes32 skippedRoot = _publish(skipped);

        vm.expectRevert(abi.encodeWithSelector(IPrfRegistry.InvalidSuccessorVersion.selector, 2, 3));
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, skippedRoot);
    }

    function testHistoricalDefinitionsRemainReadableAfterSuccessorSelection() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 firstRoot = _publish(first);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, firstRoot);

        IPrfRegistry.Definition memory second = _definition(OWNER, CONTENT_ROOT_2, POLICY_ROOT_2, firstRoot, 2);
        bytes32 secondRoot = _publish(second);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, secondRoot);

        IPrfRegistry.Definition memory oldReadback = registry.definition(firstRoot);
        IPrfRegistry.Definition memory newReadback = registry.definition(secondRoot);
        assertEq(oldReadback.contentRoot, CONTENT_ROOT_1);
        assertEq(oldReadback.policyRoot, POLICY_ROOT_1);
        assertEq(oldReadback.predecessorRoot, bytes32(0));
        assertEq(oldReadback.version, 1);
        assertEq(oldReadback.owner, OWNER);
        assertEq(newReadback.contentRoot, CONTENT_ROOT_2);
        assertEq(newReadback.policyRoot, POLICY_ROOT_2);
        assertEq(newReadback.predecessorRoot, firstRoot);
        assertEq(newReadback.version, 2);
        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), secondRoot);
    }

    function testSameDefinitionIdInDifferentScopesHasIndependentOwnershipAndHistory() public {
        bytes32 otherScope = keccak256("another-owner-scope");
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 firstRoot = _publish(first);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, firstRoot);

        IPrfRegistry.Definition memory other = IPrfRegistry.Definition({
            scopeId: otherScope,
            definitionId: DEFINITION_ID,
            kind: KIND,
            contentRoot: CONTENT_ROOT_2,
            policyRoot: POLICY_ROOT_2,
            predecessorRoot: bytes32(0),
            version: 1,
            owner: NEXT_OWNER
        });
        bytes32 otherRoot = _publish(other);
        vm.prank(NEXT_OWNER);
        registry.selectCanonical(otherScope, DEFINITION_ID, otherRoot);

        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), firstRoot);
        assertEq(registry.canonicalRevision(otherScope, DEFINITION_ID), otherRoot);
        assertEq(registry.scopeOwner(SCOPE), OWNER);
        assertEq(registry.scopeOwner(otherScope), NEXT_OWNER);
    }

    function testOwnerHandoffIsAuthorizedByOutgoingOwnerAndTakesEffectProspectively() public {
        IPrfRegistry.Definition memory first = _definition(OWNER, CONTENT_ROOT_1, POLICY_ROOT_1, bytes32(0), 1);
        bytes32 firstRoot = _publish(first);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, firstRoot);

        IPrfRegistry.Definition memory successor = _definition(NEXT_OWNER, CONTENT_ROOT_2, POLICY_ROOT_1, firstRoot, 2);
        bytes32 successorRoot = _publish(successor);
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, successorRoot);

        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), successorRoot);
        assertEq(registry.scopeOwner(SCOPE), NEXT_OWNER);
        assertEq(registry.definition(firstRoot).owner, OWNER);

        IPrfRegistry.Definition memory next =
            _definition(NEXT_OWNER, keccak256("definition-three"), POLICY_ROOT_1, successorRoot, 3);
        bytes32 nextRoot = _publish(next);
        vm.expectRevert(abi.encodeWithSelector(IPrfRegistry.OnlyScopeOwner.selector, OWNER, NEXT_OWNER));
        vm.prank(OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, nextRoot);
        vm.prank(NEXT_OWNER);
        registry.selectCanonical(SCOPE, DEFINITION_ID, nextRoot);
        assertEq(registry.canonicalRevision(SCOPE, DEFINITION_ID), nextRoot);
    }
}
