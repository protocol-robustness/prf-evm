# Depositor bucket economic rights profile V1 (candidate)

**Status: candidate specification for development; not an adopted protocol semantic or deployment qualification.** This profile describes the intended rights for the depositor-bucket Solidity candidate. It does not change the authority model of the existing reserve-controlled allocator path.

The implementation reference is `DepositorBucketControllerV1Candidate` with `BucketAdmissionV2Candidate` and the existing `ProRataEntitlementSettlementV2` deployment-scoped V2 profile. The controller checks that the proof context's entitlement profile matches the settlement profile. Beneficiary withdrawal keeps the settlement's live proof-mode source behavior; if that source raises requirements to a proof a claimant cannot provide, the claim can become unavailable. The profile remains a candidate and is not semantically adopted or deployment-qualified.

## Core rule

Each deposit creates a non-transferable credit owned by the depositing address. The credit remains withdrawable by that address except for the exact amount it explicitly locks to a specific admitted proposal. A lock is temporary and expires at the proposal's committed expiry. Successful permissionless activation consumes only the locked amounts and atomically moves the corresponding capital into the committed beneficiary settlement.

The deployment-bound Safe approves the exact proposal by calling the controller. That approval does not lock credit: only the named depositor's direct slice-registration call can do that. No reserve owner, Safe owner acting outside Safe governance, Governor, operator, or relayer can redirect a refund or change the terms after admission.

## Rights by lifecycle state

| State | Depositor rights | Other actors |
|---|---|---|
| Credited, unlocked | Owner may partially or fully refund available credit directly to the recorded owner; owner may separately consent to an exact slice | Only the deployment-bound Safe may register an eligible proposal; admission alone cannot lock credit |
| Proposal admitted, slice not consented | Credit remains fully available to its owner | The Safe may cancel; anyone may trigger expiry after the committed deadline; no actor can register the depositor's slice |
| Slice consented and locked | Owner may refund all unlocked remainder; the locked amount is unavailable until Safe cancellation, expiry, or activation | Only the deployment-bound Safe may cancel; anyone may activate once all required slices and proof conditions are satisfied |
| Proposal cancelled or expired | Each affected depositor can recover their own locked credit; release may occur lazily during refund or through permissionless lock cleanup | No actor may receive the depositor's refund or reactivate that proposal |
| Proposal activated | Locked credit is consumed and cannot be refunded by the depositor; it funds the exact committed settlement | Anyone may execute activation after all conditions pass; claims go to committed beneficiaries under settlement rules |

Activation and expiry/cancellation are mutually exclusive terminal outcomes. EVM transaction atomicity means that a failed settlement call rolls back the proposal transition, credit consumption, and funding transfer together.

## Consent and proposal binding

A depositor's consent covers one contribution slice in one proposal. The committed slice must bind at least:

- contribution ID, depositor, token, controller, and slice index;
- exact amount to lock;
- expected contribution revision and per-credit consent nonce;
- proposal expiry and the proposal context, including operation, policy, roots, and activation conditions.

The current candidate records consent through a direct call from the depositor address. A smart account can call as the depositor; relayed EIP-712 consent is not part of this profile unless separately specified and implemented with domain separation, nonce, deadline, and replay checks.

Each required slice must be registered before activation. Unlocked remainder is not part of that consent and remains independently refundable. Credit cannot be assigned to a different owner or refund destination through the candidate API.

## Permissionless transitions

- Only the deployment-bound Safe may submit an eligible proof-backed proposal. The controller includes that immutable Safe identity in the proposal digest.
- Only the recorded depositor may register that depositor's slice.
- Only the deployment-bound Safe may cancel a pending proposal before activation.
- Anyone may expire a proposal after its committed expiry.
- Anyone may release an expired or terminal lock and refund remains permissionless to the depositor.
- Anyone may activate after the committed time window, all required consents, exact totals, proof checks, and settlement preconditions are satisfied.
- Beneficiary claims must not require reserve, Safe, or governance approval; claims must pay the committed destination. Any destination change requires beneficiary authorization.

Permissionless execution does not let an executor choose or alter the economic result.

## Required invariants

1. **No unauthorized allocation:** a proposal cannot consume credit without that owner's consent to its exact slice.
2. **No forced commitment:** proposal admission, proof submission, or administrator action cannot reduce a depositor's available credit.
3. **No indefinite lock:** any non-activated lock becomes refundable at its committed expiry; cancellation makes it refundable immediately.
4. **No discretionary confiscation:** refunds are payable only to the credit owner and cannot be redirected by a reserve or proposal coordinator.
5. **Exact commitment:** activation consumes precisely the consented slices and binds the resulting amount, policy, beneficiary mapping, entitlement table, and claim root.
6. **Mutually exclusive outcomes:** a slice cannot be both refunded and consumed; a proposal cannot both activate and expire/cancel.
7. **Conservation:** token balance covers all outstanding depositor credits before activation and all outstanding settlement liabilities after atomic funding.
8. **Permissionless exercise:** eligible activation, expiry, lock cleanup, and beneficiary claims do not depend on a designated intermediary remaining available.
9. **Pinned active semantics:** authority or verifier changes cannot alter an admitted proposal's accepted terms; any upgrade or migration affecting active rights requires explicit participant opt-in.

## Candidate implementation review

The current controller candidate provides depositor-scoped credits: the public contribution salt is combined with the depositor and controller address for storage, so another depositor cannot squat the same salt. It also provides partial refunds, deployment-bound Safe admission and cancellation, direct per-slice depositor consent, per-credit consent nonces, committed expiry, permissionless expiry and activation, exact token-delta checks, and atomic settlement activation. Its contract, Safe, token, settlement and proof identities are constructor-pinned. A contribution ID with any activated amount cannot be deposited into or locked again; an unconsumed remainder stays refundable.

The following remain qualification gates or design questions; do not describe the candidate as satisfying the full profile until each is resolved and evidenced:

- **Statement/profile qualification:** the coprocessor repository now contains a candidate V3 input path and 14-word/448-byte V6 guest statement. Its Rust parity tests cover the EVM proposal-context hash, contribution-slice root and deployment-scoped V2 entitlement roots. The SP1 host runner executes `valid-v3.json` and checks a recorded expected output. This is candidate host-execution evidence only: no SP1 proof has been independently verified for this profile, and no production verifier/program identity or deployment binding has been qualified. The guest checks the supplied contribution slices against the committed slice root, count and total; it does not prove on-chain depositor ownership or consent, or that every required consent is represented by a registered slice.
- **Consent-to-entitlement link:** confirm the proof statement establishes the exact consented slice set and its relationship to the exact beneficiary mapping and settlement entitlement table, rather than separately committing roots without a demonstrated semantic link.
- The Safe-approved admission reserves its operation ID and proposal nonce before depositors register slices. A Safe cancellation or permissionless expiry releases those identifiers while leaving the old proposal digest terminal. The Safe's current governance is observed when the Safe transaction executes; selected Safe deployment and governance assumptions remain qualification inputs.
- When cancellation or expiry releases an operation ID and proposal nonce, a later proposal may reuse them only with a newly admitted context and a different proposal digest. The old digest remains consumed and terminal. Off-chain proposal indexes must key attempts by `(controller, proposalDigest)` and must not treat `operationId` or `proposalNonce` as permanently unique across cancelled or expired attempts.
- The existing `ProRataEntitlementSettlementV2` withdrawal path reads live `currentEntitlementProofMode()` on every claim. The bucket integration candidate now exercises that deployment-scoped V2 settlement profile: the source can fail closed or raise the proof burden for active operations, which creates a beneficiary-claim liveness risk if required proofs are unavailable. This remains candidate evidence, not semantic adoption or deployment qualification.
- Confirm settlement claim behavior, destination binding, beneficiary-authorized destination changes, claim liveness, live proof-mode changes, and the lack of administrative override against the exact pinned settlement contract.
- The EVM controller and settlement implement only same-chain execution. The versioned route descriptor is application-level metadata maintained by `prf-capital-lifecycle`; it is not enforced by these contracts and provides no alternate-chain delivery or payout guarantee. Cross-chain adapters remain out of scope.
- Existing focused Foundry tests cover Safe-only admission/cancellation, direct-owner consent, stale contribution-revision and stale consent-nonce rejection, unauthorized slice registration/cancellation/refund, post-activation contribution-ID reuse rejection, revision overflow before token/accounting effects, withdrawal of uncommitted credit while another depositor's slice is locked, partial-refund credit conservation (including fuzzed amounts), expiry and lazy lock release, cancellation/activation rollback, exact-transfer rejection, token callback reentrancy, rejection of relayer attempts to redirect a committed beneficiary, live proof-mode elevation after activation, and permissionless beneficiary claims. These candidate tests do not establish independent proof correctness or full economic authorization; live proof-source unavailability remains a liveness risk.
- Remaining test work includes systematic stateful/property-based sequences across multiple deposits, concurrent proposals, partial refunds and locks; replay and deadline cases for any future relayed-signature consent; beneficiary destination-change authorization if that feature is added; and claim liveness under failures of the actual deployment's governance and proof dependencies. Preserve reproducible evidence tied to the exact candidate source and dependency versions.
- Review token assumptions, especially upgradeable tokens whose runtime code hash remains stable while transfer behavior changes.
- Establish an explicit versioned upgrade/migration rule for active proposals and liabilities. Immutable controller code alone does not pin mutable dependencies or downstream governance semantics.

## Exclusions

This candidate profile does not establish that external allocation inputs are complete or authentic, that a policy is socially fair, or that a proof program correctly models every real-world rule. Those claims require separate economic specifications, source evidence, proof qualification, and independent review. It does not qualify a live deployment or real-value custody.
