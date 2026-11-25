# Bucket admission V2 candidate public values

This adapter is part of the unadopted depositor-bucket research path. The proposed
economic rights and remaining implementation gates are documented in
[`depositor-bucket-economic-rights-v1-candidate.md`](depositor-bucket-economic-rights-v1-candidate.md).

The candidate admission adapter requires public values schema
`prf/bucket-admission-public-values.candidate.v6` (448 bytes). Its final word,
`proposalContextRoot`, must be emitted by the SP1 program as
`keccak256(abi.encode(keccak256("prf/bucket-admission-proposal-context.candidate.v3"), context))`.

The root commits to the complete `ProposalContext`, including the contribution
slice root and counts, locked total, consent and activation policy IDs, proposal
nonce, validity window, maximum lock duration, operation ID, and allocation
roots. The adapter recomputes the root from the submitted context and rejects a
proof whose public value commits to a different context. The same root is used
in the returned admission statement digest.

## Cross-language context encoding

The V6 final word is `keccak256(abi.encode(CONTEXT_DOMAIN, context))`, where
`context` fields are encoded in the exact order and type below. All fields are
static ABI values: each occupies one 32-byte word. `address`, `uint8`, and
`uint64` values use standard ABI left-padding; `bytes32` values occupy the
whole word. The encoded preimage is 39 words (1 domain + 38 context fields,
1248 bytes). A producer must match this ABI encoding byte-for-byte; packed
encoding, JSON serialization, and hashing only a subset are incompatible.

| Word | Field | Solidity type |
|---:|---|---|
| 0 | `CONTEXT_DOMAIN` | `bytes32` |
| 1 | `chainId` | `uint256` |
| 2 | `controller` | `address` |
| 3 | `settlement` | `address` |
| 4 | `operationId` | `bytes32` |
| 5 | `reservePolicyRoot` | `bytes32` |
| 6 | `chainInstanceRoot` | `bytes32` |
| 7 | `token` | `address` |
| 8 | `sourceAssetIdHash` | `bytes32` |
| 9 | `baseUnitScale` | `uint8` |
| 10 | `economicProfileId` | `bytes32` |
| 11 | `allocatorPolicyId` | `bytes32` |
| 12 | `entitlementProfileId` | `bytes32` |
| 13 | `admissionProfileId` | `bytes32` |
| 14 | `deploymentProfileId` | `bytes32` |
| 15 | `deploymentId` | `bytes32` |
| 16 | `allocationId` | `bytes32` |
| 17 | `policyProfile` | `bytes32` |
| 18 | `economicAllocationRoot` | `bytes32` |
| 19 | `exactVerificationInputRoot` | `bytes32` |
| 20 | `allocatorRequestRoot` | `bytes32` |
| 21 | `allocatorResultRoot` | `bytes32` |
| 22 | `beneficiaryMapRoot` | `bytes32` |
| 23 | `entitlementTableRoot` | `bytes32` |
| 24 | `allocationClaimRoot` | `bytes32` |
| 25 | `entitlementCount` | `uint256` |
| 26 | `exactEntitlementSum` | `uint256` |
| 27 | `activatedTotal` | `uint256` |
| 28 | `minimumProofMode` | `uint8` |
| 29 | `contributionSlicesRoot` | `bytes32` |
| 30 | `contributionCount` | `uint256` |
| 31 | `lockCount` | `uint256` |
| 32 | `lockedTotal` | `uint256` |
| 33 | `consentPolicyId` | `bytes32` |
| 34 | `activationProofPolicyId` | `bytes32` |
| 35 | `proposalNonce` | `uint256` |
| 36 | `validAfter` | `uint64` |
| 37 | `expiresAt` | `uint64` |
| 38 | `maximumLockDuration` | `uint64` |

The EVM [golden test](../test/BucketAdmissionV2Candidate.t.sol)
`testProposalContextV6GoldenHash` uses the concrete context in its `_context`
helper and expects
`0xc74e5d5a7650ae129acc81c992514879468a57dd7ca8640cc53fbc0f27b1e2d6`.
The EVM test and Rust parity module reproduce this root. The coprocessor guest
has a V3 branch that parses this context and emits its root as word 13. The
coprocessor host runner now executes `valid-v3.json` and matches the recorded
14-word expected output, including this context root. This is host-execution
evidence only; it does not constitute proof verification or on-chain verifier
qualification. See the [V3 candidate record](https://github.com/protocol-robustness/prf-coprocessor/blob/main/exact-verifier-sp1-program/BUCKET-ADMISSION-CANDIDATE-V3.md).

The contribution-slice Merkle encoding also has a cross-language vector in
`testContributionSlicesRootV1GoldenVector`: two ordered slices with amounts 5
and 7 produce total 12 and root
`0xcb1b21b8bb606b31b0adb93f4b59af17585908d8f17ae4d538ca0c3e24e42c63`.
The matching Rust candidate primitive is
`core/src/bucket_admission_v6.rs` in prf-coprocessor, and the guest branch
rebuilds that root from its ordered slice input. This vector checks ABI hashing
and root construction only; it does not establish signature authentication,
registered on-chain consent or proof qualification.

The context hash proves only that the public value matches the EVM-supplied
context. The SP1 V3 branch additionally checks that opened contribution slices
reconstruct `contributionSlicesRoot`, their amounts sum to `lockedTotal`, and
this total equals the activated amount and computed beneficiary entitlement
sum. The context binds the exact beneficiary and entitlement roots to those
slices. Cross-language V3 fixtures now reconstruct the allocator result,
beneficiary projection, entitlement commitments and EVM proposal context,
including a 32-row case. Local guest execution matches the expected 448-byte
statement and the EVM envelope matches its ABI encoding. These are candidate
parity results: no SP1 proof has been generated and independently verified for
this statement, and no independent proof review is complete. The guest does not
authenticate depositor consent; the controller requires each named depositor's
direct slice registration.

Admission requires a transaction from the deployment-bound Safe. The Safe
identity is included in the proposal digest; the Safe can cancel a pending
proposal, and anyone can expire it at its immutable deadline. Admission itself
does not lock depositor credit: each slice still requires a direct call from
its recorded depositor. The Safe admission, Safe governance profile and exact
proposal binding remain unadopted candidate behavior.

The candidate profile is now `bucket-admission.candidate.v7`; the controller
profile and proposal digest domain are version 4. Proofs for earlier candidate
schemas do not satisfy the new public-values length and context commitment.

The proof-producing program is not included in this repository. A compatible
SP1 program and verifying key must compute and prove this final public value
before this candidate can be used with real proofs. The Solidity tests use mock
verifiers and establish the adapter's binding behavior; they do not qualify a
real SP1 program or verifying key.
