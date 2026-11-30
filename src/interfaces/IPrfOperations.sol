// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

interface IPrfOperations is IERC165 {
    enum Disposition {
        None,
        Accepted,
        Rejected,
        Expired,
        Cancelled
    }

    struct Submission {
        bytes32 operationId;
        bytes32 scopeId;
        bytes32 useCaseRevisionRoot;
        bytes32 policyRoot;
        bytes32 inputRoot;
        bytes32 evidenceRoot;
        bytes32 submitter;
        uint64 nonce;
        uint64 validUntil;
        Disposition disposition;
        bytes32 dispositionRoot;
    }

    error ZeroValue();
    error InvalidGenesis();
    error InactiveRevision(bytes32 revisionRoot);
    error WrongDefinitionKind(bytes32 expected, bytes32 actual);
    error PolicyRootMismatch(bytes32 expected, bytes32 actual);
    error SubmitterMismatch(bytes32 caller, bytes32 submitter);
    error SubmissionExpired(uint64 validUntil);
    error NonceAlreadyUsed(bytes32 scopeId, bytes32 submitter, uint64 nonce);
    error UnknownOperation(bytes32 operationId);
    error AlreadyDisposed(bytes32 operationId, Disposition disposition);
    error InvalidDisposition(Disposition disposition);
    error InvalidAuthorization(bytes32 authorizationRoot);
    error NotExpired(uint64 validUntil);

    function submit(
        bytes32 scopeId,
        bytes32 useCaseRevisionRoot,
        bytes32 policyRoot,
        bytes32 inputRoot,
        bytes32 evidenceRoot,
        bytes32 submitter,
        uint64 nonce,
        uint64 validUntil
    ) external returns (bytes32 operationId);

    function recordDisposition(
        bytes32 operationId,
        Disposition disposition,
        bytes32 dispositionRoot,
        bytes calldata authorization
    ) external;

    function expire(bytes32 operationId) external;
    function cancel(bytes32 operationId, bytes calldata authorization) external;
    function submission(bytes32 operationId) external view returns (Submission memory);
    function nonceUsed(bytes32 scopeId, bytes32 submitter, uint64 nonce) external view returns (bool);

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
        bytes32 indexed operationId, Disposition disposition, bytes32 dispositionRoot, bytes32 policyRoot
    );
}
