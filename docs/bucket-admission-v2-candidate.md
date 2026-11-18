# Bucket admission V2 candidate public values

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

Admission is permissionless. Anyone holding a valid proof and its matching
context can submit that exact proposal first; admission reserves its operation
ID and proposal nonce until a registered depositor cancels the proposal or it
expires. An admission with no registered depositor can only be cleared by
expiry. Context
binding prevents a caller from changing the committed context with a copied
proof, but it does not prevent front-running an identical valid admission or
temporary reservation of its identifiers. Depositor credit is not locked by
admission: each slice still requires a direct call from its recorded depositor. Reviewers
should treat the temporary reservation and timing control as explicit
permissionless-admission behavior, not as prevented by context binding.

The candidate profile is now `bucket-admission.candidate.v7`; the controller
profile and proposal digest domain are version 3. Proofs for earlier candidate
schemas do not satisfy the new public-values length and context commitment.

The proof-producing program is not included in this repository. A compatible
SP1 program and verifying key must compute and prove this final public value
before this candidate can be used with real proofs. The Solidity tests use mock
verifiers and establish the adapter's binding behavior; they do not qualify a
real SP1 program or verifying key.
