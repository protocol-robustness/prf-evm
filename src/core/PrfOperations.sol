// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IPrfOperations} from "../interfaces/IPrfOperations.sol";
import {IPrfRegistry} from "../interfaces/IPrfRegistry.sol";
import {IPrfChainInstanceGenesis} from "../interfaces/IPrfChainInstanceGenesis.sol";
import {IPrfOperationPolicyEvaluator} from "../interfaces/IPrfOperationPolicyEvaluator.sol";

/// @title PrfOperations
/// @notice Records permissionless, policy-pinned operations and one terminal
///         disposition. It has no callback, custody, or arbitrary execution path.
contract PrfOperations is ERC165, IPrfOperations {
    bytes internal constant OPERATION_DOMAIN = "prf.operation.v1";
    bytes internal constant DISPOSITION_DOMAIN = "prf.operation-disposition.v1";
    bytes internal constant EXPIRY_DOMAIN = "prf.operation-expiry.v1";
    bytes32 public constant USE_CASE_KIND = keccak256("use-case");

    IPrfRegistry public immutable registry;
    IPrfChainInstanceGenesis public immutable genesis;
    IPrfOperationPolicyEvaluator public immutable policyEvaluator;

    mapping(bytes32 operationId => Submission) private _submissions;
    mapping(bytes32 scopeId => mapping(bytes32 submitter => mapping(uint64 nonce => bool))) public override nonceUsed;

    constructor(
        IPrfRegistry registry_,
        IPrfChainInstanceGenesis genesis_,
        IPrfOperationPolicyEvaluator policyEvaluator_
    ) {
        if (
            address(registry_) == address(0) || address(genesis_) == address(0)
                || address(policyEvaluator_) == address(0)
        ) revert ZeroValue();
        registry = registry_;
        genesis = genesis_;
        policyEvaluator = policyEvaluator_;
    }

    function submit(
        bytes32 scopeId,
        bytes32 useCaseRevisionRoot,
        bytes32 policyRoot,
        bytes32 inputRoot,
        bytes32 evidenceRoot,
        bytes32 submitter,
        uint64 nonce,
        uint64 validUntil
    ) external override returns (bytes32 operationId) {
        _requireValidGenesis();
        if (
            scopeId == bytes32(0) || useCaseRevisionRoot == bytes32(0) || policyRoot == bytes32(0)
                || inputRoot == bytes32(0) || evidenceRoot == bytes32(0) || submitter == bytes32(0)
        ) revert ZeroValue();
        bytes32 caller = bytes32(uint256(uint160(msg.sender)));
        if (caller != submitter) revert SubmitterMismatch(caller, submitter);
        if (validUntil <= block.timestamp) revert SubmissionExpired(validUntil);

        IPrfRegistry.Definition memory definition_ = registry.definition(useCaseRevisionRoot);
        if (
            !registry.isPublished(useCaseRevisionRoot) || definition_.scopeId != scopeId
                || registry.canonicalRevision(scopeId, definition_.definitionId) != useCaseRevisionRoot
        ) revert InactiveRevision(useCaseRevisionRoot);
        if (definition_.kind != USE_CASE_KIND) revert WrongDefinitionKind(USE_CASE_KIND, definition_.kind);
        if (definition_.policyRoot != policyRoot) {
            revert PolicyRootMismatch(definition_.policyRoot, policyRoot);
        }
        if (nonceUsed[scopeId][submitter][nonce]) {
            revert NonceAlreadyUsed(scopeId, submitter, nonce);
        }

        operationId = computeOperationId(
            scopeId, useCaseRevisionRoot, policyRoot, inputRoot, evidenceRoot, submitter, nonce, validUntil
        );
        nonceUsed[scopeId][submitter][nonce] = true;
        _submissions[operationId] = Submission({
            operationId: operationId,
            scopeId: scopeId,
            useCaseRevisionRoot: useCaseRevisionRoot,
            policyRoot: policyRoot,
            inputRoot: inputRoot,
            evidenceRoot: evidenceRoot,
            submitter: submitter,
            nonce: nonce,
            validUntil: validUntil,
            disposition: Disposition.None,
            dispositionRoot: bytes32(0)
        });
        emit OperationSubmitted(
            operationId, scopeId, useCaseRevisionRoot, policyRoot, inputRoot, evidenceRoot, submitter, nonce, validUntil
        );
    }

    function recordDisposition(
        bytes32 operationId,
        Disposition disposition,
        bytes32 dispositionRoot,
        bytes calldata authorization
    ) external override {
        if (disposition != Disposition.Accepted && disposition != Disposition.Rejected) {
            revert InvalidDisposition(disposition);
        }
        Submission storage value = _pending(operationId);
        if (block.timestamp >= value.validUntil) revert SubmissionExpired(value.validUntil);
        _recordAuthorized(value, disposition, dispositionRoot, authorization);
    }

    function expire(bytes32 operationId) external override {
        Submission storage value = _pending(operationId);
        if (block.timestamp < value.validUntil) revert NotExpired(value.validUntil);
        bytes32 expiryRoot =
            sha256(abi.encodePacked(EXPIRY_DOMAIN, operationId, value.policyRoot, uint256(value.validUntil)));
        value.disposition = Disposition.Expired;
        value.dispositionRoot = expiryRoot;
        emit OperationDispositionRecorded(operationId, Disposition.Expired, expiryRoot, value.policyRoot);
    }

    function cancel(bytes32 operationId, bytes calldata authorization) external override {
        Submission storage value = _pending(operationId);
        if (block.timestamp >= value.validUntil) revert SubmissionExpired(value.validUntil);
        bytes32 dispositionRoot = sha256(
            abi.encodePacked("prf.operation-cancel.v1", value.operationId, value.policyRoot, value.evidenceRoot)
        );
        _recordAuthorized(value, Disposition.Cancelled, dispositionRoot, authorization);
    }

    function submission(bytes32 operationId) external view override returns (Submission memory) {
        return _submissions[operationId];
    }

    function computeOperationId(
        bytes32 scopeId,
        bytes32 useCaseRevisionRoot,
        bytes32 policyRoot,
        bytes32 inputRoot,
        bytes32 evidenceRoot,
        bytes32 submitter,
        uint64 nonce,
        uint64 validUntil
    ) public view returns (bytes32) {
        return computeOperationIdFor(
            address(this),
            genesis.chainInstanceGenesisRoot(),
            block.chainid,
            scopeId,
            useCaseRevisionRoot,
            policyRoot,
            inputRoot,
            evidenceRoot,
            submitter,
            nonce,
            validUntil
        );
    }

    function computeOperationIdFor(
        address operationsAddress,
        bytes32 genesisRoot,
        uint256 chainId,
        bytes32 scopeId,
        bytes32 useCaseRevisionRoot,
        bytes32 policyRoot,
        bytes32 inputRoot,
        bytes32 evidenceRoot,
        bytes32 submitter,
        uint64 nonce,
        uint64 validUntil
    ) public pure returns (bytes32) {
        return sha256(
            abi.encodePacked(
                OPERATION_DOMAIN,
                genesisRoot,
                chainId,
                bytes20(operationsAddress),
                scopeId,
                useCaseRevisionRoot,
                policyRoot,
                inputRoot,
                evidenceRoot,
                submitter,
                uint256(nonce),
                uint256(validUntil)
            )
        );
    }

    function dispositionAuthorizationRoot(bytes32 operationId, Disposition disposition, bytes32 dispositionRoot)
        external
        view
        returns (bytes32)
    {
        Submission storage value = _submissions[operationId];
        if (value.operationId == bytes32(0)) revert UnknownOperation(operationId);
        return _dispositionAuthorizationRoot(value, disposition, dispositionRoot);
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC165, IERC165) returns (bool) {
        return interfaceId == type(IPrfOperations).interfaceId || super.supportsInterface(interfaceId);
    }

    function _pending(bytes32 operationId) private view returns (Submission storage value) {
        value = _submissions[operationId];
        if (value.operationId == bytes32(0)) revert UnknownOperation(operationId);
        if (value.disposition != Disposition.None) {
            revert AlreadyDisposed(operationId, value.disposition);
        }
    }

    function _recordAuthorized(
        Submission storage value,
        Disposition disposition,
        bytes32 dispositionRoot,
        bytes calldata authorization
    ) private {
        if (dispositionRoot == bytes32(0)) revert ZeroValue();
        bytes32 authRoot = _dispositionAuthorizationRoot(value, disposition, dispositionRoot);
        if (!policyEvaluator.isAuthorized(value.policyRoot, authRoot, authorization)) {
            revert InvalidAuthorization(authRoot);
        }
        value.disposition = disposition;
        value.dispositionRoot = dispositionRoot;
        emit OperationDispositionRecorded(value.operationId, disposition, dispositionRoot, value.policyRoot);
    }

    function _dispositionAuthorizationRoot(Submission storage value, Disposition disposition, bytes32 dispositionRoot)
        private
        view
        returns (bytes32)
    {
        if (disposition == Disposition.None || dispositionRoot == bytes32(0) || disposition == Disposition.Expired) {
            revert InvalidDisposition(disposition);
        }
        return computeDispositionAuthorizationRootFor(value.operationId, value.policyRoot, disposition, dispositionRoot);
    }

    function computeDispositionAuthorizationRootFor(
        bytes32 operationId,
        bytes32 policyRoot,
        Disposition disposition,
        bytes32 dispositionRoot
    ) public pure returns (bytes32) {
        return sha256(
            abi.encodePacked(DISPOSITION_DOMAIN, operationId, policyRoot, uint8(disposition), dispositionRoot)
        );
    }

    function _requireValidGenesis() private view {
        if (
            !genesis.isSealedState() || genesis.chainInstanceGenesisRoot() == bytes32(0)
                || genesis.executionChainId() != block.chainid
        ) revert InvalidGenesis();
    }
}
