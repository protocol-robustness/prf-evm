# PRF network foundation self-qualification inventory

This is the implementer's pre-review evidence map, not an independent
qualification. The freeze package (`PRF_NETWORK_FOUNDATION_V1.md` and its
matrix) remains bound to
`sha256:bc0ef134cf227f5fc99a78cd468b17c4ee3826d9c08996f31bb5daad09181c1d`.
No reviewer signature or Base Sepolia deployment receipt is present here.

| Linear item | Local implementation evidence | Self-review result |
|---|---|---|
| PRO-227, Day 1 freeze | Frozen spec/matrix and reproducible root; Linear issue remains unclosable without an authenticated agent setup | Authoring complete; independent signature and Linear closeout outstanding. |
| PRO-228, Day 2 registry | `PrfRegistry`, interface, shared Clojure/Solidity root vector, and registry tests | Local implementation and vector checks present. |
| PRO-229, Day 3 operations | `PrfOperations`, policy evaluator interface, lifecycle tests, and shared operation/disposition roots | Local operation suite passes (9/9), including unsealed, zero-root, and wrong-chain genesis rejection; cross-language operation and disposition roots match the shared vector. Independent policy evaluation and complete event-range evidence remain outside this local contract test. |
| PRO-230, Day 3–4 checkpoint | Canonical checkpoint codec/certificate/conflict contract, PRF root vector, frozen schema alignment, selected-branch head restoration, nested-conflict resolution, and independent off-chain root plus event/body/chain replay | Local checkpoint contract suite passes (9/9), including ancestor/descendant conflicts resolved in either order. Off-chain replay checks stored checkpoint bodies against certificate event fields and a trusted starting root; EVM event-range completeness, certificate signatures, historical signer eligibility, and independent signer qualification remain outstanding. |
| PRO-231, Day 4 availability | Raw CIDv1 block byte/CID verifier rejects non-canonical varints and checks root, length, digest, and multihash; strict CARv1 verifier checks manifest raw roots and exact block closure; canonical artifact manifest is bound into the verified bootstrap and ordered by locale-independent code-unit comparison; retrieval helper emits roots in the qualification gate's canonical `sha256:` form | Local availability tests pass (10/10); the CAR verifier also accepts an archive exported by the installed IPFS 0.9 node. UnixFS and linked DAG codecs, signed node identities, two independently hosted nodes, origin-offline retrieval, retention, and deployed corruption/missing tests remain outstanding. Incomplete. |
| PRO-232, Day 4 adapters | Admission now depends on `IPrfConfigurationExecutor`; the existing Sew executor remains covered; interface-only executor tests cover genesis/configuration/epoch/registry rejection | Fresh Foundry storage-layout output places `admittedCount` in slot 0 and `_admissionReceipts` in slot 1. Comparing the pre-adapter and current source shows the same mutable state declarations; `configurationExecutor` changed only immutable type and occupies no storage slot. Runtime code hash changes. This is a new deployment; no in-place migration is claimed. |
| PRO-233, Day 4–5 observer | Finalized raw log ingestion, block/code/genesis and JSON-RPC response-correlation checks, ordered dedupe, locale-independent event tie-breaking, bootstrap-fingerprinted cursor anchored to configured start block, persisted log validation, reorg fail-closed behavior, bounded loopback read API, standalone registry and operation replay, checkpoint event/body/chain replay CLI, and replica snapshot comparison | Observer/replay suites pass (16/16); definition roots match the shared Clojure/Solidity vector. Checkpoint replay checks body-to-root, event/body field consistency, and predecessor/sequence continuity from a supplied trusted root. The replica comparator binds two snapshots to one bootstrap and checks exact cursor/log equality. No complete finalized EVM event proof, ratification replay, policy reconstruction, checkpoint signatures/eligibility, authenticated replica identities, or separately hosted semantic witness replay. Incomplete. |
| PRO-234, Day 5 receipts | Receipt composition/applicability helper preserves dissent/challenges, rejects duplicate researcher or signing-key contributions, and can invoke the source-pinned Clojure ratification export verifier | Receipt and adapter contract suites pass (11/11). The exact configured PRF framework commit (`2af2720448b3673caa3848d932486be3bc9d55bd`) passes its signed-ratification and retained-artifact suites (9 tests, 28 assertions). In the shared workspace, the sibling `prf-ratification-demo` service (working tree based on `13eed890`, with uncommitted changes) passed its local API smoke and 45 Clojure tests/284 assertions. The actual EVM adapter accepted its export, returned `operationalAuthority: false` and `policyAuthorityVerified: false`, and rejected a mutated signature. This service and export fixture are not committed in `prf-evm`. No externally authoritative researcher-key/eligibility root, scientific evidence reconstruction, or approved canonical hash for the draft applicability artifact. Incomplete. |
| PRO-235, Day 5 bootstrap | Base Sepolia candidate validation uses an unambiguous finality mode, requires credential-free HTTPS endpoints with distinct origins/identities/groups, rejects zero contract addresses, checks RPC genesis/runtime code and matching JSON-RPC version/request IDs, writes a create-only public bootstrap, and provides a stateless raw-transaction relay | Local deployment-tool tests pass (6/6), including invalid-finality, duplicated-origin, zero-address, mismatched RPC ID, wrong RPC version, and incomplete relay response negatives. No authorized candidate, addresses, deployed code, source/storage operators, actual preflight, public bootstrap, or keeper service. Incomplete. |
| PRO-236, Day 6 vertical slice | Synthetic Foundry flow combines registry, operations, real statement-admission contract and verifier-registry binding, accepted/rejected/pending states, V1 allocator, policy successor, and checkpoint | Local vertical-slice suite passes (1/1). It remains one process with a no-op SP1 verifier, operation-policy/checkpoint-authority mocks, synthetic event/state roots, one-member authority, and no researcher ratification. Exact two-node reconstruction of allocation, evidence, acceptance, and checkpoint roots is not demonstrated. Incomplete. |
| PRO-237, Day 7 qualification | Targeted negatives cover checkpoint domain/sequence/conflicts/signers, registry owner/stale revision, operation policy/expiry, retrieval tamper/missing bytes, observer restart/reorg, and applicability invalidation structure. The fail-closed gate requires the full 11-role deployment closure with nonzero unique addresses, a complete artifact root list, two configured replica receipts per root, a distinct evidence root for each mandatory negative group, and an independent signature over the bundle root. The gate recomputes that root from canonical bundle contents, binding deployment and evidence fields plus reviewer identity/key; only root and signature bytes are excluded. The artifact-manifest verifier binds canonical contents to a caller-loaded trusted bootstrap root. | Qualification gate tests pass (8/8), including altered-bundle, altered-reviewer-key, incomplete/duplicate deployment closure, zero-address, and shared-negative-evidence-root negatives. No independently trusted bootstrap loader, independent reviewer, independently trusted public genesis, second node, primary-origin/storage outage, Base Sepolia observation, or immutable pilot qualification receipt. Incomplete; fail-closed disposition. |

## Commands run for this inventory

Local targeted suites are exposed as:

```sh
pnpm availability:test
pnpm network-observer:test
pnpm research-receipts:test
pnpm network-deployment:test
pnpm network-vertical-slice:test
pnpm network-qualification:test
forge test --match-path test/PrfNetworkCheckpoint.t.sol
forge test --match-path test/PrfOperations.t.sol
forge test --match-path test/PrfRegistry.t.sol
forge test --match-path test/PrfStatementAdmission.t.sol
forge inspect PrfStatementAdmission storage-layout --json
```

Passing these commands establishes local test results only. It does not make
the external deployment, availability, event completeness, two-node replay,
policy-owner review, or independent qualification requirements true. No Linear
status was changed. All commits remain local; nothing was pushed.
