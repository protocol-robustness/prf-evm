# PRF EVM Network Foundation v1

Status: **Draft freeze; implementation gate not satisfied**  
Issue: PRO-227  
EVM source pin at kickoff: `4e42e2b66813f1341631d40144228f8a42b720da`  
PRF source pin at kickoff: `06d9ed6bf676014750f8797ac9e8941904eb3910`  
Companion: `PRF_NETWORK_FOUNDATION_V1_MATRIX.json`

This is the proposed interface, authority, identity, replay, availability,
migration, and qualification freeze for the seven-day pilot. It is a review
candidate, not an approved protocol. No implementation or deployment is
authorized until an independent reviewer accepts the exact freeze root in the
companion matrix. Design approval does not approve testnet deployment or
production security claims.

Freeze-root calculation: SHA-256 of UTF-8
`PRF_NETWORK_FOUNDATION_V1_FREEZE_V1\n<spec-sha256>\n<matrix-json>`, where
`spec-sha256` hashes this file's exact bytes and `matrix-json` is the
UTF-8 compact JSON serialization of the companion matrix with its
`freezeRoot` field omitted and keys sorted lexicographically. The matrix records
that algorithm and the resulting digest so another reviewer can reproduce it.

## Scope and reuse

Add `PrfRegistry`, `PrfOperations`, and `PrfNetworkCheckpoint`. Definitions and
evidence remain content addressed off-chain. The registry stores immutable
roots and owner-scoped canonical selections; operations records permissionless
submissions and policy-authorized dispositions; checkpoints bind finalized
event ranges and reconstructed DAG state to witness certificates.

Reuse `PrfChainInstanceGenesis`, `PrfEvidenceAnchor`, `PrfVerifierRegistry`,
`PrfStatementAdmission`, `PrfAssuredOperationConsumer`, and current authority
adapters. Keep proof admission, application consumption, domain acceptance,
checkpoint certification, and observed currentness as distinct claims. A
checkpoint does not admit a proof, ratify research, or authorize capital
movement. Reuse PRF PRO-92/93/94 checkpoint and observation semantics; do not
duplicate the PRF evidence DAG, research-ratification evaluator, or existing
hash domains.

## Authority boundaries

| Action | Authority | Establishes |
|---|---|---|
| Publish a definition/revision | Any caller | Discoverability only |
| Select canonical revision | Scope owner or authorized successor | Prospective choice in that scope |
| Submit operation | Any caller | Domain-bound pending record |
| Record terminal disposition | Evaluator named by pinned policy; anyone may relay valid authorization | Decision over exact operation/evidence roots |
| Endorse checkpoint | Distinct eligible witness under predecessor snapshot | Endorsement of exact digest |
| Change policy/membership | Outgoing authority by explicit transition | Prospective authority for next checkpoint |
| Relay transactions | Any keeper/direct caller | No decision authority |
| Accept research/execute application | Existing domain policy/application authority | Only its domain claim |

There is no global identity registry. Publication/submission are permissionless;
canonical selection, disposition, research acceptance, certification, and
execution remain separate. A publisher, keeper, RPC endpoint, label, or opaque
root cannot grant itself authority.

## Interface freeze proposal

`IPrfRegistry.Definition`: `bytes32 scopeId, definitionId, kind, contentRoot,
policyRoot, predecessorRoot; uint64 version; address owner`. Functions:
`publish(Definition)`, `selectCanonical(scopeId, definitionId, revisionRoot)`,
`definition(revisionRoot)`, `canonicalRevision(scopeId, definitionId)`,
`isPublished(revisionRoot)`. Events: `DefinitionPublished(scopeId indexed,
definitionId indexed, revisionRoot indexed, publisher, kind, contentRoot,
policyRoot, predecessorRoot, version)` and `CanonicalRevisionSelected(scopeId
indexed, definitionId indexed, revisionRoot indexed, owner, previousRoot,
version)`. Roots commit to all fields; identical publication is idempotent,
changed bytes at a reused root revert. Successors name the exact prior root and
increment version once. Canonical selection is owner-authorized, names a
published revision, and extends current canonical state. Publication never
selects implicitly. Owner succession is prospective and policy-authorized.

`IPrfOperations.Disposition`: `None, Accepted, Rejected, Expired, Cancelled`.
`Submission`: `bytes32 operationId, scopeId, useCaseRevisionRoot, policyRoot,
inputRoot, evidenceRoot, submitter; uint64 nonce, validUntil; Disposition
disposition; bytes32 dispositionRoot`. Functions: `submit(scopeId,
useCaseRevisionRoot, policyRoot, inputRoot, evidenceRoot, submitter, nonce,
validUntil) returns operationId`, `recordDisposition(operationId, disposition,
dispositionRoot, authorization)`, `expire(operationId)`,
`cancel(operationId, authorization)`, `submission(operationId)`,
`nonceUsed(scopeId, submitter, nonce)`. Events: `OperationSubmitted(operationId
indexed, scopeId indexed, useCaseRevisionRoot indexed, policyRoot, inputRoot,
evidenceRoot, submitter, nonce, validUntil)` and
`OperationDispositionRecorded(operationId indexed, disposition,
dispositionRoot, policyRoot)`. Operation identity commits to genesis, chain,
contract, scope, revision, policy, roots, submitter and nonce under
`prf.operation.v1`. Submission is permissionless; reused `(scope, submitter,
nonce)` cannot create another effect. Disposition is write-once and requires
authorization under the pinned policy. Expiry is permissionless after its bound.
No generic callback, custody, token transfer, or arbitrary execution exists.

`IPrfNetworkCheckpoint.Checkpoint` mirrors the complete PRF
`network-checkpoint.v1` body: `bytes32 networkGenesisRoot, predecessorRoot,
eventManifestRoot, dagStateRoot, policyRoot, membershipRoot,
resultingPolicyRoot, resultingMembershipRoot; bytes32[] frontierRoots; uint64
epoch, resultingEpoch, sequence, eventCount; string proposerId, claimedTime`.
Zero `predecessorRoot` represents nil only for the trusted sequence-zero
bootstrap; empty `claimedTime` represents nil. `propose(Checkpoint, signatures) returns
checkpointRoot`, `checkpoint(checkpointRoot)`, `canonicalHead() returns (root,
sequence)`, `signerEndorsement(checkpointRoot, signer)`. Events:
`CheckpointCertified(checkpointRoot indexed, predecessorRoot indexed, sequence
indexed, epoch, eventManifestRoot, eventCount, dagStateRoot, frontierManifestRoot,
policyRoot, membershipRoot, resultingPolicyRoot, resultingMembershipRoot)` and
`CheckpointConflict(predecessorRoot indexed, firstRoot indexed, competingRoot
indexed, sequence)`. `CheckpointConflictResolved(predecessorRoot indexed,
selectedRoot indexed)` records explicit policy-authorized fork resolution.
`authorizeAuthorityTransition` binds the outgoing policy authorization to the
predecessor, event manifest, sequence, resulting epoch, policy, and membership
roots; a transition is effective only after that checkpoint certifies.

The checkpoint root is the PRF `prf.network-checkpoint.v1` SHA-256 root over the
exact canonical body, including every sorted frontier root and proposer ID.
EIP-712
endorsement domain binds schema, chain ID, verifying contract, and genesis; its
struct binds exact root, sequence, epoch, predecessor, policy, and membership.
Signer set and threshold come from predecessor snapshots. Duplicate signers,
wrong domain, invalid signatures, stale/skipped sequence, unauthorized
transition, or insufficient eligible threshold reject. Conflicting certified
successors are retained; no timestamp, arrival-order, or highest-sequence fork
choice is allowed. Resolution is policy-authorized and preserves both roots.
Certification is a threshold statement, not correctness, Byzantine finality,
or global latestness. Record membership `n`, threshold `q`, fault bound `f`,
signer-lock assumptions, and whether `2q - n > f`; otherwise report
`conflict-safety-unproven`.

Membership snapshots bind each principal to key IDs, public keys, eligible
roles, and effective epoch intervals. Private keys remain with the witness
operator; the contract and public bootstrap publish no secret key material.
Before returning a signature, a witness durably records its anti-equivocation
lock for `(genesis, epoch, sequence, predecessor, policy, membership)`; a
different root for the same scope is refused. If durable lock persistence is
unavailable, the witness emits no signature. Key replacement or revocation is
authorized by the outgoing policy, committed in resulting membership, and is
effective only for the next checkpoint. Historical certificates are evaluated
against the membership snapshot governing their sequence. Bootstrap trust is
out of band: clients pin the genesis and initial authority roots plus source
identities/independence groups; packet-supplied roots cannot create trust.
Keepers only relay already-authorized transactions and cannot choose policies,
dispositions, signers, or checkpoint roots.

## Canonical data and event completeness

Use pinned PRF canonical encoding and domains `prf.registry-definition.v1`,
`prf.operation.v1`, `prf.operation-disposition.v1`,
`prf.network-checkpoint.v1`, `prf.checkpoint-event-manifest.v1`, and
`prf.checkpoint-certificate.v1`. Roots are SHA-256 over exact domain plus
canonical bytes. EIP-712 authenticates the root and does not replace it. Reject
unknown fields, non-canonical encodings, duplicate leaves, and overflow; publish
cross-language byte, address, and integer vectors.

Event identity binds chain ID, contract, transaction hash, log index, and
payload root. Each manifest covers the complete finalized event range since its
predecessor, including pending, rejected, expired, and cancelled operation
events. Observers verify network, inclusion, configured finality, range
boundaries, and every required artifact. A count, root, or reachability alone
does not prove completeness. Missing inputs yield incomplete/unknown. Reorged
unfinalized events leave candidates; certified history is never silently
rewritten. Byte-identical retries are idempotent; changed-content identity reuse
and repeated dispositions reject. Sequence increments once. Old authority
authorizes a transition; resulting roots apply only to the next checkpoint.

## Receipt inventory, applicability, qualification

| Claim/event | Existing artifact or interface | Reuse and limitation |
|---|---|---|
| Research claim analysis and ratification | `prf/research-ratification-artifact.v1` in PRF; `prf/research-ratification.v1` result | Reconstruct exact target, policy, signed contributions, dissent/challenges, claim, and trust-root references. Its verifier intentionally reports trust roots, authority, and history completeness as unverified until separately established. It cannot grant authority or rewards. |
| Signed researcher position | `researcher-decision.v2`, wrapped by `prf/research-contribution.v1` | Reuse exact target/round/policy binding and signature/key checks. Preserve dissent; do not accept legacy v1 as new authority. |
| Evidence lineage | Existing PRF evidence execution-node DAG and semantic CAS | Reuse node hashes, parent/bootstrap roots, deterministic replay, immutable root resolution. DAG reachability alone is not completeness. |
| Proof admission | `IPrfStatementAdmission.AdmissionReceipt` and `StatementAdmitted` | Existing receipt captures genesis/configuration/epoch/verifier/program/statement/public-values digest. It proves proof admission under captured inputs, not policy acceptance or current applicability. |
| EVM evidence anchor | `IPrfEvidenceAnchor.EvidenceCommitment` and `EvidenceAnchored` | Reuse subject, statement, evidence, verification-policy, verifier roots and sequence. EVM block/time are observations, not a PRF canonical root or finality proof. |
| Application consumption | `PrfAssuredOperationConsumer.OperationCreated` / `OperationApplied`; pro-rata prepared/consumed/funded events | Reuse immutable operation context and one-time consumption. These do not represent generic network submission or research ratification. |
| Certified head observation | `head-observation.v1` in PRO-94 | Reuse nonce/freshness-bound authenticated source reports and exact source identities. Currentness is only among the configured queried sources. |
| Artifact retrieval | No shared durable schema found in the pinned EVM/PRF sources | Introduce minimal `prf/artifact-retrieval-receipt.v1`: artifact root, CID, byte length/digest, node identity/key, request nonce, retrieval time, response status, and verifier result. It records an observation only; no permanent-availability guarantee. |
| Current applicability / invalidation | No accepted generic schema found; PRO-119 is related but not frozen | Introduce minimal `prf/applicability-assessment.v1` only after policy review: subject and historical receipt roots, assessment policy root, observed dependency-change roots, as-of checkpoint/head-observation roots, impacted and unaffected claim roots, outcome, predecessor assessment root, and recovery-evidence roots. Preserve prior assessments; a repair claim alone never clears invalidation. |
| Operation lifecycle | No generic network operation schema exists in this EVM repository | `PrfOperations` is new and must emit all pending/accepted/rejected/expired/cancelled transitions with complete event discovery and exact policy/evidence references. |

PRO-234 owns researcher acceptance and receipt composition; PRO-233 owns
checkpoint/event replay and head observation; PRO-231 owns retrieval evidence;
PRO-229 owns operation lifecycle. No layer may promote another layer's receipt
to a stronger claim. Assessment of present applicability must distinguish
historical validity, `current-observed`, `requires-requalification`,
`invalidated`, `stale-or-unknown`, and `conflicting`. Invalidation preserves the
historical result and records what changed; recovery is a new assessment with
explicit supporting evidence and policy authorization.

The existing canonical three-member evaluator remains the authority-profile
checker where a use-case policy explicitly selects that profile. Its 2-of-3
conformance result is not a generic researcher-ratification result, checkpoint
certificate, or BFT-safety claim. Research ratification independently evaluates
its exact target and named policy; it may reference the evaluator's verified
output but must not infer a quorum from a certificate label. Generic
`research-ratification.v1` has no implicit default threshold.

## Qualification and availability

Keep `locally-valid`, `certified`, `current-observed`, `stale-or-unknown`,
`conflicting`, and `invalid` distinct. `current-observed` requires reconstructed
successors and fresh authenticated matching responses from at least two sources
whose administrative/key independence is configured out of band. It establishes
agreement only among queried sources during the stated window, not global
latestness.

Receipts bind subject, revision, policy, inputs, evidence, evaluator, and
outcome. Retain research dissent; acceptance grants no execution authority.
Historical validity differs from current applicability. Policy, membership,
verifier, source, code, or chain changes trigger impact assessment and explicit
requalification/recovery; preserve historical receipts. A repair assertion is
not proof of repair.

Replicate content-addressed manifests and full DAG closure to two independently
administered nodes. Include root, CID, length, and digest. A fresh client must
retrieve and rehash with the origin offline. Missing/corrupt evidence fails
closed. Retrieval receipts establish retrieval at a time, not permanent
availability; no slashing is claimed. Pilot retention is at least 90 days after
publication and through 90 days after pilot closeout for every certified
checkpoint, referenced manifest/artifact, retrieval receipt, and conflict
record. Operators may retain longer; no claim is made after the stated window.

## Compatibility and deployment

Existing genesis, evidence anchor, verifier registry, statement admission,
assured-operation consumer, authority adapters, ABIs, storage layouts, events,
and hash domains remain unchanged. The three contracts are new deployments with
no in-place migration. Bootstrap pins chain profile, PRF genesis, addresses/code
hashes, policy/membership, storage, and source identities. Upgrades are out of
scope; changed code/authority requires a new deployment and explicit history
link. Rollback stops advancement and retains receipts/conflicts; resume from the
last independently verified checkpoint. Pilot is local qualification and a
proposed Base Sepolia deployment only after approved preflight; no mainnet,
real custody, or production settlement. Direct submission works without keeper.

## Required evidence and blockers

Negative vectors cover wrong chain/genesis/contract/domain; stale predecessor,
skipped sequence, unauthorized transition, competing successors; duplicate,
invalid, revoked and replayed signers; weak threshold/double signing; duplicate
publication/submission; nonce reuse with changed inputs; repeated disposition;
expired/cancelled/stale-policy operations; incomplete/reordered range; missing
event/leaf/ancestor/artifact; corrupt bytes/wrong DAG root; origin/replica
outage; and restart/reorg cursor recovery. Cross-language vectors cover every
artifact; the pro-rata pilot uses synthetic values only.

Required evidence: immutable source/dependency pins, ABI/storage reports, exact
commands/output, negative vectors, fresh-client retrieval with origin offline,
two-node independent reconstruction, reviewer signature over freeze root, and
separate testnet approval. Producer manifests or green tests alone do not
qualify.

| Open blocker | Required resolution |
|---|---|
| Independent policy-owner review | Sign exact freeze root; authoring is not review |
| Bootstrap trust | Pin genesis, initial policy/membership, independent sources and finality inputs |
| Signature mapping | Approve EIP-712 fields and cross-language vectors |
| Event completeness | Define trusted finalized cursor and completeness evidence |
| Owner succession | Specify authorization without global identity assumptions |
| Replication | Name two independent operators/endpoints and retention period |
| Base Sepolia | Approve preflight and operator; freeze grants no deployment authority |

Unresolved blockers require an explicit scope cut. This draft does not close
dependent Linear issues.
