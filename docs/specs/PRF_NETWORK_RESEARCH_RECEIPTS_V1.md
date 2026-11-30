# Network research acceptance and applicability receipts

This module composes independently verified evidence references. It does not
implement researcher signature verification, policy authority, EVM event
replay, evidence DAG verification, checkpoint certification, or availability
verification. Callers must supply the pinned PRF ratification verifier and
receipt verifiers; the receipt remains pending if any callback or required
receipt is missing or fails.

The source inventory for integration is:

| Claim | Existing source | Receipt boundary |
|---|---|---|
| Publication and definition root | `PrfRegistry.DefinitionPublished` | Defines a use-case target; publication is not acceptance. |
| Registry acceptance and policy activation | Frozen policy/authority adapters and `PrfNetworkCheckpoint` transition authorization | Must bind the exact target and policy version; policy activation applies to a checkpoint successor. |
| Proof admission | `IPrfStatementAdmission.AdmissionReceipt` | Verifies proof admission under captured configuration; not research acceptance. |
| Operation lifecycle | `IPrfOperations.OperationSubmitted` and `OperationDispositionRecorded` | Binds disposition to operation, evidence, and policy; not proof of application execution. |
| Research ratification | Existing `prf/research-ratification-evidence-export.v1` and `research-ratification.v1` verifier | Verify exact target, policy, contributions, signer eligibility and authority history with the pinned PRF implementation. Preserve challenge and dissent roots. |
| Checkpoint and observer sync | `IPrfNetworkCheckpoint` certificates plus independently reconstructed event history | A certificate or RPC cursor alone does not establish complete history or current applicability. |
| Artifact availability | `prf/artifact-retrieval-receipt.v1` | Records a specific retrieval observation; does not promise continuing availability. |

The current ratification demo pins framework commit
`2af2720448b3673caa3848d932486be3bc9d55bd` in its `service/deps.edn`; its
export verifier says included key bindings are fixture configured unless an
external authority chain establishes them, and it does not fetch scientific
evidence content. The PRO-94 network observer example pins framework commit
`fa13bf6ec38d41db8b4d9b387ec9173d0c58a2ed` in its `deps.edn` and explicitly
describes its local source processes as sharing one host/operator. These are
source reuse references, not independently qualified production services.

## Acceptance composition

`scripts/research-acceptance-receipts.mjs` accepts signed contribution records
only when they share the exact target and current use-case policy root, each
researcher contributes once, contribution roots match the PRF verifier's
reconstructed set, and referenced evidence is present. Challenge and dissent
references are carried forward. A `permissionless-finding` can be emitted from
a non-accepted ratification result; it grants no authority. A
`policy-scoped-accepted` outcome requires the PRF verifier to report an
accepted ratification and verified policy authority, a current policy root, an
exact checkpoint receipt, a `current-observed` applicability assessment for
that target and policy at that checkpoint, and successful verification of all
publication, registry, activation, admission, disposition, ratification,
checkpoint, availability, sync, and acceptance-policy receipt roots. Missing,
stale, or unsupported predicates remain unresolved; booleans supplied by the
producer do not satisfy the verifier callbacks.

The verifier callbacks are deliberate trust boundaries. Tests exercise their
contract with deterministic test doubles; they do not independently reproduce
the ratification verifier or the other receipt systems. An integration must
pin their implementations and independently reconstruct callback results
before using a `policy-scoped-accepted` receipt.

## Applicability and recovery

`buildApplicabilityAssessment` represents the statuses
`historical-valid`, `current-observed`, `requires-requalification`,
`invalidated`, `stale-or-unknown`, and `conflicting`. It retains historical
receipt roots and binds dependency changes, checkpoint, head observations,
impacted/unaffected claims, predecessor assessment, and recovery evidence.
`current-observed` requires two verifier-approved source observations from two
configured independence groups for the same checkpoint. `invalidated` requires
observed dependency-change roots. Recovery requires a predecessor and explicit
recovery-evidence roots; a repair statement alone does not clear invalidation.
The assessment-policy callback must independently authorize the selected
outcome and verify recovery evidence. No canonical hash encoding or policy
authority is assigned by this helper; an approved cross-language schema and
policy root must be published before these draft assessment objects can be
treated as canonical receipts.
