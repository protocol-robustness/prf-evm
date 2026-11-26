// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {BucketAdmissionV2Candidate} from "./BucketAdmissionV2Candidate.sol";

interface IERC20ExactCandidate {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IProRataSettlementV2Candidate {
    function PROFILE_ID() external view returns (bytes32);
    enum Status {
        None,
        Created,
        Funded,
        Activated,
        Claims,
        Closed,
        Cancelled
    }

    enum ProofMode {
        Requested,
        Required
    }

    struct Operation {
        Status status;
        bytes32 allocationBindingRoot;
        bytes32 entitlementTableRoot;
        bytes32 allocationClaimRoot;
        bytes32 policyProfile;
        address token;
        address fundingSource;
        uint256 amount;
        uint256 entitlementCount;
        uint256 claimedAmount;
        uint256 claimedCount;
        uint256 outstandingLiability;
        ProofMode immutableMinimumProofMode;
    }

    function operationAuthority() external view returns (address);
    function chainInstanceGenesisRoot() external view returns (bytes32);
    function totalCustodiedLiability(address token) external view returns (uint256);
    function operation(bytes32 operationId) external view returns (Operation memory);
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
    ) external;
    function fund(bytes32 operationId) external;
    function activate(bytes32 operationId) external;
}

/// @notice Candidate single-chain custody controller for refundable deposits and bucket activation.
/// @dev Unadopted and not deployment-qualified. Constructor bounds are provisional; this contract must
///      not be deployed for custody until the admission, entitlement and deployment profiles are adopted.
contract DepositorBucketControllerV1Candidate {
    bytes32 public constant PROFILE_ID = keccak256("prf.depositor-bucket-controller.candidate.v5");
    bytes32 public constant PROPOSAL_DOMAIN = keccak256("prf.depositor-bucket-proposal.candidate.v5");
    bytes32 public constant CREDIT_KEY_DOMAIN = keccak256("prf.depositor-bucket-credit-key.candidate.v1");
    bytes32 public constant AUTHORIZE_LOCK_AND_ACTIVATION =
        keccak256("prf.depositor-bucket-action.authorize-lock-and-activation.candidate.v1");
    bytes32 public constant SLICE_LEAF_DOMAIN = keccak256("prf.depositor-bucket-contribution-slice.candidate.v1");
    bytes32 public constant SLICE_NODE_DOMAIN = keccak256("prf.depositor-bucket-contribution-node.candidate.v1");
    bytes32 public constant SLICE_ROOT_DOMAIN = keccak256("prf.depositor-bucket-contribution-root.candidate.v1");
    uint256 public constant MAX_CONTRIBUTIONS = 16;

    enum ProposalState {
        None,
        Admitted,
        Active,
        Cancelled,
        Expired
    }

    struct ContributionSliceV1 {
        bytes32 contributionId;
        address depositor;
        address token;
        address controller;
        uint16 sliceIndex;
        uint256 amountToLock;
        uint64 expectedContributionRevision;
        uint64 consentNonce;
        uint64 consentExpiry;
    }

    struct Credit {
        address owner;
        uint256 deposited;
        uint256 refunded;
        uint256 consumed;
        uint256 lockedAmount;
        bytes32 lockProposal;
        uint64 revision;
        uint64 nextConsentNonce;
    }

    struct Proposal {
        ProposalState state;
        bytes32 admissionStatementDigest;
        bytes32 operationId;
        uint256 proposalNonce;
        bytes32 contributionSlicesRoot;
        bytes32 economicAllocationRoot;
        bytes32 entitlementTableRoot;
        bytes32 allocationClaimRoot;
        bytes32 policyProfile;
        uint256 amount;
        uint256 entitlementCount;
        uint256 contributionCount;
        uint256 lockCount;
        uint256 lockedTotal;
        uint256 registeredCount;
        uint256 registeredAmount;
        uint8 minimumProofMode;
        uint64 validAfter;
        uint64 expiresAt;
    }

    IERC20ExactCandidate public immutable token;
    IProRataSettlementV2Candidate public immutable settlement;
    BucketAdmissionV2Candidate public immutable admission;
    address public immutable activationSafe;
    bytes32 public immutable reservePolicyRoot;
    bytes32 public immutable consentPolicyId;
    bytes32 public immutable activationProofPolicyId;
    bytes32 public immutable tokenCodeHash;
    bytes32 public immutable activationSafeCodeHash;
    bytes32 public immutable settlementCodeHash;
    bytes32 public immutable admissionCodeHash;
    uint64 public immutable maximumLockDuration;
    uint16 public immutable maximumEntitlementCount;
    uint32 public immutable maximumProofBytes;

    // Scope public salts by depositor so an unrelated account cannot squat a
    // victim's contribution identifier before its first deposit.
    mapping(bytes32 ownerScopedCreditKey => Credit) private _credits;
    mapping(bytes32 proposalDigest => Proposal) private _proposals;
    mapping(bytes32 proposalDigest => mapping(uint256 word => uint256 bits)) private _registeredSliceWords;
    mapping(bytes32 proposalDigest => mapping(uint16 index => bytes32 contributionId)) private _sliceContribution;
    mapping(bytes32 proposalDigest => mapping(uint16 index => uint256 amount)) private _sliceAmount;
    mapping(bytes32 digest => bool used) public usedProposalDigest;
    mapping(bytes32 operationId => bool used) public usedOperationId;
    mapping(uint256 nonce => bool used) public usedProposalNonce;

    uint256 public totalCreditedLiability;
    bool private _entered;

    error Unauthorized(address caller);
    error InvalidConfiguration();
    error ProofTooLarge(uint256 actual, uint256 maximum);
    error InvalidProposal();
    error InvalidProposalState(ProposalState state);
    error InvalidContribution();
    error ContributionAlreadyActivated(bytes32 contributionId);
    error ConsentRevisionOverflow();
    error ConsentNonceOverflow();
    error InvalidContributionSlice();
    error InvalidSliceProof();
    error DuplicateSlice(uint16 index);
    error StaleContributionRevision(uint64 expected, uint64 actual);
    error InvalidConsentNonce(uint64 expected, uint64 actual);
    error ContributionAlreadyLocked(bytes32 contributionId);
    error InsufficientAvailableCredit(uint256 available, uint256 requested);
    error ProposalLocksIncomplete(uint256 registered, uint256 expected);
    error ProposalAmountMismatch(uint256 registered, uint256 expected);
    error ExpiredProposal(uint64 expiresAt);
    error NotExpired(uint64 expiresAt);
    error InvalidTokenTransfer();
    error UnsupportedAllowanceState(uint256 allowance);
    error TokenDeficit(uint256 balance, uint256 liabilities);
    error ReentrantCall();
    error SettlementMismatch();

    event Deposited(bytes32 indexed contributionId, address indexed owner, uint256 amount, uint64 revision);
    event Refunded(bytes32 indexed contributionId, address indexed owner, uint256 amount, uint64 revision);
    event ProposalAdmitted(bytes32 indexed proposalDigest, bytes32 indexed operationId, bytes32 admissionDigest);
    event ContributionLocked(
        bytes32 indexed proposalDigest,
        uint16 indexed sliceIndex,
        bytes32 indexed contributionId,
        address depositor,
        uint256 amount,
        uint64 revision,
        uint64 consentNonce
    );
    event ProposalCancelled(bytes32 indexed proposalDigest);
    event ProposalExpired(bytes32 indexed proposalDigest);
    event TerminalLockReleased(bytes32 indexed contributionId, bytes32 indexed proposalDigest, uint256 amount);
    event ProposalActivated(
        bytes32 indexed proposalDigest, bytes32 indexed operationId, uint256 amount, bytes32 entitlementTableRoot
    );

    modifier nonReentrant() {
        if (_entered) revert ReentrantCall();
        _entered = true;
        _;
        _entered = false;
    }

    constructor(
        IERC20ExactCandidate token_,
        IProRataSettlementV2Candidate settlement_,
        BucketAdmissionV2Candidate admission_,
        address activationSafe_,
        bytes32 reservePolicyRoot_,
        bytes32 consentPolicyId_,
        bytes32 activationProofPolicyId_,
        bytes32 tokenCodeHash_,
        bytes32 activationSafeCodeHash_,
        bytes32 settlementCodeHash_,
        bytes32 admissionCodeHash_,
        uint64 maximumLockDuration_,
        uint16 maximumEntitlementCount_,
        uint32 maximumProofBytes_
    ) {
        if (
            address(token_).code.length == 0 || address(settlement_).code.length == 0
                || address(admission_).code.length == 0 || activationSafe_ == address(0)
                || activationSafe_.code.length == 0 || activationSafeCodeHash_ == bytes32(0)
                || activationSafe_.codehash != activationSafeCodeHash_ || reservePolicyRoot_ == bytes32(0)
                || consentPolicyId_ == bytes32(0) || activationProofPolicyId_ == bytes32(0)
                || tokenCodeHash_ == bytes32(0) || address(token_).codehash != tokenCodeHash_
                || settlementCodeHash_ == bytes32(0) || admissionCodeHash_ == bytes32(0)
                || address(settlement_).codehash != settlementCodeHash_
                || address(admission_).codehash != admissionCodeHash_ || maximumLockDuration_ == 0
                || maximumEntitlementCount_ == 0 || maximumProofBytes_ == 0
                || settlement_.PROFILE_ID() != admission_.ENTITLEMENT_PROFILE_ID()
                || settlement_.operationAuthority() != address(this)
        ) revert InvalidConfiguration();
        token = token_;
        settlement = settlement_;
        admission = admission_;
        activationSafe = activationSafe_;
        reservePolicyRoot = reservePolicyRoot_;
        consentPolicyId = consentPolicyId_;
        activationProofPolicyId = activationProofPolicyId_;
        tokenCodeHash = tokenCodeHash_;
        activationSafeCodeHash = activationSafeCodeHash_;
        settlementCodeHash = settlementCodeHash_;
        admissionCodeHash = admissionCodeHash_;
        maximumLockDuration = maximumLockDuration_;
        maximumEntitlementCount = maximumEntitlementCount_;
        maximumProofBytes = maximumProofBytes_;
    }

    /// @notice Credit exact ERC-20 units to a non-transferable contribution owned by the caller.
    function deposit(bytes32 contributionId, uint256 amount) external nonReentrant {
        if (contributionId == bytes32(0) || amount == 0) revert InvalidContribution();
        bytes32 creditKey = _creditKey(msg.sender, contributionId);
        Credit storage credit = _credits[creditKey];
        if (credit.owner == address(0)) credit.owner = msg.sender;
        if (credit.owner != msg.sender) revert Unauthorized(msg.sender);
        if (credit.consumed != 0) revert ContributionAlreadyActivated(contributionId);
        _requireRevisionAvailable(credit);
        _syncExpiredLock(creditKey, credit);

        uint256 beforeBalance = token.balanceOf(address(this));
        if (!token.transferFrom(msg.sender, address(this), amount)) revert InvalidTokenTransfer();
        uint256 afterBalance = token.balanceOf(address(this));
        if (afterBalance < beforeBalance || afterBalance - beforeBalance != amount) revert InvalidTokenTransfer();

        credit.deposited += amount;
        credit.revision++;
        totalCreditedLiability += amount;
        _assertSolvent();
        emit Deposited(contributionId, msg.sender, amount, credit.revision);
    }

    /// @notice Partially or fully refund only unlocked credit to its recorded depositor.
    function refund(bytes32 contributionId, uint256 amount) external nonReentrant {
        bytes32 creditKey = _creditKey(msg.sender, contributionId);
        Credit storage credit = _credits[creditKey];
        if (credit.owner == address(0) || msg.sender != credit.owner || amount == 0) revert Unauthorized(msg.sender);
        _requireRevisionAvailable(credit);
        _syncExpiredLock(creditKey, credit);
        uint256 available = _available(credit);
        if (amount > available) revert InsufficientAvailableCredit(available, amount);

        credit.refunded += amount;
        credit.revision++;
        totalCreditedLiability -= amount;
        _transferExact(credit.owner, amount);
        _assertSolvent();
        emit Refunded(contributionId, credit.owner, amount, credit.revision);
    }

    /// @notice Register an exact proof-verified allocation proposal without moving depositor assets.
    function admitProposal(
        BucketAdmissionV2Candidate.ProposalContext calldata context,
        bytes calldata proof,
        bytes calldata publicValues
    ) external nonReentrant returns (bytes32 proposalDigest) {
        if (msg.sender != activationSafe) revert Unauthorized(msg.sender);
        if (proof.length > maximumProofBytes) {
            revert ProofTooLarge(proof.length, maximumProofBytes);
        }
        if (
            context.controller != address(this) || context.settlement != address(settlement)
                || context.token != address(token) || context.reservePolicyRoot != reservePolicyRoot
                || context.consentPolicyId != consentPolicyId
                || context.activationProofPolicyId != activationProofPolicyId
                || context.maximumLockDuration > maximumLockDuration || context.contributionCount > MAX_CONTRIBUTIONS
                || context.lockCount != context.contributionCount || context.entitlementCount > maximumEntitlementCount
                || context.chainInstanceRoot != settlement.chainInstanceGenesisRoot()
        ) revert InvalidProposal();

        bytes32 admissionDigest = admission.verifyAdmission(proof, publicValues, context);
        proposalDigest = keccak256(
            abi.encode(PROPOSAL_DOMAIN, AUTHORIZE_LOCK_AND_ACTIVATION, activationSafe, context, admissionDigest)
        );
        if (usedProposalDigest[proposalDigest] || usedOperationId[context.operationId]) revert InvalidProposal();
        if (usedProposalNonce[context.proposalNonce]) revert InvalidProposal();
        usedProposalDigest[proposalDigest] = true;
        usedOperationId[context.operationId] = true;
        usedProposalNonce[context.proposalNonce] = true;
        _proposals[proposalDigest] = Proposal({
            state: ProposalState.Admitted,
            admissionStatementDigest: admissionDigest,
            operationId: context.operationId,
            proposalNonce: context.proposalNonce,
            contributionSlicesRoot: context.contributionSlicesRoot,
            economicAllocationRoot: context.economicAllocationRoot,
            entitlementTableRoot: context.entitlementTableRoot,
            allocationClaimRoot: context.allocationClaimRoot,
            policyProfile: context.policyProfile,
            amount: context.activatedTotal,
            entitlementCount: context.entitlementCount,
            contributionCount: context.contributionCount,
            lockCount: context.lockCount,
            lockedTotal: context.lockedTotal,
            registeredCount: 0,
            registeredAmount: 0,
            minimumProofMode: context.minimumProofMode,
            validAfter: context.validAfter,
            expiresAt: context.expiresAt
        });
        emit ProposalAdmitted(proposalDigest, context.operationId, admissionDigest);
    }

    /// @notice A depositor's direct call is the consent to this exact slice and proposal.
    function registerContributionSlice(
        bytes32 proposalDigest,
        ContributionSliceV1 calldata slice,
        bytes32[] calldata siblings
    ) external {
        Proposal storage proposal = _proposals[proposalDigest];
        if (proposal.state != ProposalState.Admitted) revert InvalidProposalState(proposal.state);
        if (block.timestamp < proposal.validAfter) revert InvalidProposal();
        if (block.timestamp >= proposal.expiresAt) revert ExpiredProposal(proposal.expiresAt);
        if (
            slice.sliceIndex >= proposal.contributionCount || slice.depositor != msg.sender
                || slice.token != address(token) || slice.controller != address(this) || slice.amountToLock == 0
                || block.timestamp >= slice.consentExpiry || slice.consentExpiry != proposal.expiresAt
        ) revert InvalidContributionSlice();
        if (!_verifySlice(proposal, slice, siblings)) revert InvalidSliceProof();
        if (_sliceRegistered(proposalDigest, slice.sliceIndex)) revert DuplicateSlice(slice.sliceIndex);

        bytes32 creditKey = _creditKey(slice.depositor, slice.contributionId);
        Credit storage credit = _credits[creditKey];
        _syncExpiredLock(creditKey, credit);
        if (credit.owner == address(0) || credit.owner != msg.sender) revert Unauthorized(msg.sender);
        if (credit.consumed != 0) revert ContributionAlreadyActivated(slice.contributionId);
        if (credit.revision != slice.expectedContributionRevision) {
            revert StaleContributionRevision(slice.expectedContributionRevision, credit.revision);
        }
        if (credit.nextConsentNonce != slice.consentNonce) {
            revert InvalidConsentNonce(slice.consentNonce, credit.nextConsentNonce);
        }
        if (credit.nextConsentNonce == type(uint64).max) revert ConsentNonceOverflow();
        if (credit.lockProposal != bytes32(0)) revert ContributionAlreadyLocked(slice.contributionId);
        uint256 available = _available(credit);
        if (slice.amountToLock > available) revert InsufficientAvailableCredit(available, slice.amountToLock);

        credit.lockProposal = proposalDigest;
        credit.lockedAmount = slice.amountToLock;
        credit.nextConsentNonce++;
        _markSliceRegistered(proposalDigest, slice.sliceIndex);
        _sliceContribution[proposalDigest][slice.sliceIndex] = creditKey;
        _sliceAmount[proposalDigest][slice.sliceIndex] = slice.amountToLock;
        proposal.registeredCount++;
        proposal.registeredAmount += slice.amountToLock;
        emit ContributionLocked(
            proposalDigest,
            slice.sliceIndex,
            slice.contributionId,
            msg.sender,
            slice.amountToLock,
            slice.expectedContributionRevision,
            slice.consentNonce
        );
    }

    /// @notice Only the configured activation Safe may cancel before activation.
    function cancelProposal(bytes32 proposalDigest) external {
        if (msg.sender != activationSafe) revert Unauthorized(msg.sender);
        Proposal storage proposal = _proposals[proposalDigest];
        if (proposal.state != ProposalState.Admitted) revert InvalidProposalState(proposal.state);
        proposal.state = ProposalState.Cancelled;
        _releaseAdmissionIdentifiers(proposal);
        emit ProposalCancelled(proposalDigest);
    }

    /// @notice Permissionless proposal expiry; depositor refunds need not wait for this cleanup call.
    function expireProposal(bytes32 proposalDigest) external {
        Proposal storage proposal = _proposals[proposalDigest];
        if (proposal.state != ProposalState.Admitted) revert InvalidProposalState(proposal.state);
        if (block.timestamp < proposal.expiresAt) revert NotExpired(proposal.expiresAt);
        proposal.state = ProposalState.Expired;
        _releaseAdmissionIdentifiers(proposal);
        emit ProposalExpired(proposalDigest);
    }

    /// @dev Failed proposals must not permanently consume identifiers that were
    ///      never activated. The proposal digest itself remains consumed to prevent replay.
    function _releaseAdmissionIdentifiers(Proposal storage proposal) private {
        usedOperationId[proposal.operationId] = false;
        usedProposalNonce[proposal.proposalNonce] = false;
    }

    /// @notice Anyone can release one terminal proposal lock; refund also performs this lazily.
    function releaseExpiredLock(address owner, bytes32 contributionId) external {
        bytes32 creditKey = _creditKey(owner, contributionId);
        Credit storage credit = _credits[creditKey];
        if (!_syncExpiredLock(creditKey, credit)) revert InvalidContribution();
    }

    /// @notice Permissionless atomic activation after every exact slice has been consented and locked.
    function activate(bytes32 proposalDigest) external nonReentrant {
        Proposal storage proposal = _proposals[proposalDigest];
        if (proposal.state != ProposalState.Admitted) revert InvalidProposalState(proposal.state);
        if (block.timestamp < proposal.validAfter || block.timestamp >= proposal.expiresAt) {
            revert ExpiredProposal(proposal.expiresAt);
        }
        if (proposal.registeredCount != proposal.lockCount) {
            revert ProposalLocksIncomplete(proposal.registeredCount, proposal.lockCount);
        }
        if (proposal.registeredAmount != proposal.lockedTotal || proposal.lockedTotal != proposal.amount) {
            revert ProposalAmountMismatch(proposal.registeredAmount, proposal.amount);
        }
        _assertSolvent();
        if (token.allowance(address(this), address(settlement)) != 0) {
            revert UnsupportedAllowanceState(token.allowance(address(this), address(settlement)));
        }
        IProRataSettlementV2Candidate.Operation memory beforeOperation = settlement.operation(proposal.operationId);
        if (beforeOperation.status != IProRataSettlementV2Candidate.Status.None) revert SettlementMismatch();
        uint256 controllerBefore = token.balanceOf(address(this));
        uint256 settlementBefore = token.balanceOf(address(settlement));
        uint256 settlementLiabilityBefore = settlement.totalCustodiedLiability(address(token));

        proposal.state = ProposalState.Active;
        totalCreditedLiability -= proposal.amount;
        for (uint16 i; i < proposal.contributionCount; i++) {
            if (!_sliceRegistered(proposalDigest, i)) revert ProposalLocksIncomplete(i, proposal.lockCount);
            bytes32 contributionId = _sliceContribution[proposalDigest][i];
            Credit storage credit = _credits[contributionId];
            uint256 amount = _sliceAmount[proposalDigest][i];
            if (credit.lockProposal != proposalDigest || credit.lockedAmount != amount || amount == 0) {
                revert InvalidContributionSlice();
            }
            credit.consumed += amount;
            credit.lockedAmount = 0;
            credit.lockProposal = bytes32(0);
        }

        settlement.createOperation(
            proposal.operationId,
            proposal.economicAllocationRoot,
            proposal.entitlementTableRoot,
            proposal.allocationClaimRoot,
            proposal.policyProfile,
            token,
            proposal.amount,
            proposal.entitlementCount,
            proposal.minimumProofMode == 0
                ? IProRataSettlementV2Candidate.ProofMode.Requested
                : IProRataSettlementV2Candidate.ProofMode.Required
        );
        if (!token.approve(address(settlement), proposal.amount)) revert InvalidTokenTransfer();
        settlement.fund(proposal.operationId);
        if (!token.approve(address(settlement), 0)) revert InvalidTokenTransfer();
        if (token.allowance(address(this), address(settlement)) != 0) {
            revert UnsupportedAllowanceState(token.allowance(address(this), address(settlement)));
        }
        settlement.activate(proposal.operationId);

        IProRataSettlementV2Candidate.Operation memory operation = settlement.operation(proposal.operationId);
        uint256 controllerAfter = token.balanceOf(address(this));
        uint256 settlementAfter = token.balanceOf(address(settlement));
        if (
            operation.status != IProRataSettlementV2Candidate.Status.Activated
                || operation.allocationBindingRoot != proposal.economicAllocationRoot
                || operation.entitlementTableRoot != proposal.entitlementTableRoot
                || operation.allocationClaimRoot != proposal.allocationClaimRoot
                || operation.policyProfile != proposal.policyProfile || operation.token != address(token)
                || operation.amount != proposal.amount || operation.entitlementCount != proposal.entitlementCount
                || operation.outstandingLiability != proposal.amount || controllerBefore < controllerAfter
                || controllerBefore - controllerAfter != proposal.amount || settlementAfter < settlementBefore
                || settlementAfter - settlementBefore != proposal.amount
                || settlement.totalCustodiedLiability(address(token)) != settlementLiabilityBefore + proposal.amount
        ) revert SettlementMismatch();
        _assertSolvent();
        emit ProposalActivated(proposalDigest, proposal.operationId, proposal.amount, proposal.entitlementTableRoot);
    }

    function contribution(bytes32 contributionId) external view returns (Credit memory credit, uint256 available) {
        credit = _credits[_creditKey(msg.sender, contributionId)];
        available = _availableAt(credit, block.timestamp);
    }

    /// @notice Reads a credit by depositor and public contribution salt.
    function contributionOf(address owner, bytes32 contributionId)
        external
        view
        returns (Credit memory credit, uint256 available)
    {
        credit = _credits[_creditKey(owner, contributionId)];
        available = _availableAt(credit, block.timestamp);
    }

    function _creditKey(address owner, bytes32 contributionId) private view returns (bytes32) {
        return keccak256(abi.encode(CREDIT_KEY_DOMAIN, address(this), owner, contributionId));
    }

    /// @notice Returns the storage identity used for a depositor-scoped credit.
    function creditKeyFor(address owner, bytes32 contributionId) external view returns (bytes32) {
        return _creditKey(owner, contributionId);
    }

    function getProposal(bytes32 proposalDigest) external view returns (Proposal memory) {
        return _proposals[proposalDigest];
    }

    function sliceRegistered(bytes32 proposalDigest, uint16 index) external view returns (bool) {
        return _sliceRegistered(proposalDigest, index);
    }

    function contributionSliceLeaf(ContributionSliceV1 calldata slice) external pure returns (bytes32) {
        return _sliceLeaf(slice);
    }

    function contributionSlicesRoot(bytes32[] calldata leaves, uint256 total) external pure returns (bytes32) {
        if (leaves.length == 0 || leaves.length > MAX_CONTRIBUTIONS || total == 0) revert InvalidProposal();
        bytes32[] memory level = leaves;
        uint256 width = level.length;
        while (width > 1) {
            uint256 nextWidth = (width + 1) >> 1;
            bytes32[] memory next = new bytes32[](nextWidth);
            for (uint256 i; i < width; i += 2) {
                bytes32 right = i + 1 < width ? level[i + 1] : level[i];
                next[i >> 1] = keccak256(abi.encode(SLICE_NODE_DOMAIN, level[i], right));
            }
            level = next;
            width = nextWidth;
        }
        return keccak256(abi.encode(SLICE_ROOT_DOMAIN, level[0], leaves.length, total));
    }

    function _verifySlice(
        Proposal storage proposalData,
        ContributionSliceV1 calldata slice,
        bytes32[] calldata siblings
    ) private view returns (bool) {
        uint256 count = proposalData.contributionCount;
        uint256 expectedDepth;
        for (uint256 depthWidth = count; depthWidth > 1; depthWidth = (depthWidth + 1) >> 1) {
            expectedDepth++;
        }
        if (siblings.length != expectedDepth) return false;
        bytes32 node = _sliceLeaf(slice);
        uint256 index = slice.sliceIndex;
        uint256 width = count;
        for (uint256 i; i < siblings.length; i++) {
            bytes32 sibling = siblings[i];
            if ((index ^ 1) >= width && sibling != node) return false;
            node = index & 1 == 0
                ? keccak256(abi.encode(SLICE_NODE_DOMAIN, node, sibling))
                : keccak256(abi.encode(SLICE_NODE_DOMAIN, sibling, node));
            index >>= 1;
            width = (width + 1) >> 1;
        }
        return keccak256(abi.encode(SLICE_ROOT_DOMAIN, node, count, proposalData.lockedTotal))
            == proposalData.contributionSlicesRoot;
    }

    function _sliceLeaf(ContributionSliceV1 calldata slice) private pure returns (bytes32) {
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

    function _sliceRegistered(bytes32 proposalDigest, uint16 index) private view returns (bool) {
        return (_registeredSliceWords[proposalDigest][uint256(index) >> 8] & (uint256(1) << (index & 255))) != 0;
    }

    function _markSliceRegistered(bytes32 proposalDigest, uint16 index) private {
        _registeredSliceWords[proposalDigest][uint256(index) >> 8] |= uint256(1) << (index & 255);
    }

    function _syncExpiredLock(bytes32 contributionId, Credit storage credit) private returns (bool released) {
        bytes32 digest = credit.lockProposal;
        if (digest == bytes32(0)) return false;
        Proposal storage lockProposal = _proposals[digest];
        if (lockProposal.state == ProposalState.Admitted && block.timestamp < lockProposal.expiresAt) return false;
        uint256 amount = credit.lockedAmount;
        credit.lockProposal = bytes32(0);
        credit.lockedAmount = 0;
        emit TerminalLockReleased(contributionId, digest, amount);
        return true;
    }

    function _available(Credit storage credit) private view returns (uint256) {
        uint256 locked = credit.lockedAmount;
        if (locked != 0) {
            Proposal storage lockProposal = _proposals[credit.lockProposal];
            if (lockProposal.state != ProposalState.Admitted || block.timestamp >= lockProposal.expiresAt) {
                locked = 0;
            }
        }
        return credit.deposited - credit.refunded - credit.consumed - locked;
    }

    function _availableAt(Credit memory credit, uint256 timestamp) private view returns (uint256) {
        uint256 locked = credit.lockedAmount;
        if (locked != 0) {
            Proposal storage lockProposal = _proposals[credit.lockProposal];
            if (lockProposal.state != ProposalState.Admitted || timestamp >= lockProposal.expiresAt) locked = 0;
        }
        return credit.deposited - credit.refunded - credit.consumed - locked;
    }

    function _assertSolvent() private view {
        uint256 balance = token.balanceOf(address(this));
        if (balance < totalCreditedLiability) revert TokenDeficit(balance, totalCreditedLiability);
    }

    function _requireRevisionAvailable(Credit storage credit) private view {
        if (credit.revision == type(uint64).max) revert ConsentRevisionOverflow();
    }

    function _transferExact(address recipient, uint256 amount) private {
        uint256 beforeBalance = token.balanceOf(address(this));
        uint256 recipientBefore = token.balanceOf(recipient);
        if (!token.transfer(recipient, amount)) revert InvalidTokenTransfer();
        uint256 afterBalance = token.balanceOf(address(this));
        uint256 recipientAfter = token.balanceOf(recipient);
        if (
            beforeBalance < afterBalance || beforeBalance - afterBalance != amount || recipientAfter < recipientBefore
                || recipientAfter - recipientBefore != amount
        ) revert InvalidTokenTransfer();
    }
}
