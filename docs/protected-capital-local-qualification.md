# Protected-capital successor: local qualification review

Reviewed 2026-10-10. The deployment-derived vector-A local scenarios are
qualified through both economic branches below. The whole NOW tranche is not
production-complete: remaining acceptance gaps are listed explicitly.

## Recorded economic outcomes

| Branch | Persistent transition | Exact custody/accounting | Retained evidence |
| --- | --- | --- | --- |
| Settlement | Proof → admission → assurance → funding (block 40) → activation (42) → withdrawals/closure (43–46) | Reserve 80 → 10; allocator 0 → 70 → 0; activated liability 0 → 70 → 0; claimed amount/count 70/3 | `evidence/gate-e-20261010-current-00d90/` |
| Refund | Separate proof → admission → assurance → funding (53) → cancel-and-refund (55) | Reserve 80 → 10 → 80; allocator 0 → 70 → 0; liability remains 0; controller CancelledRefunded, allocator Cancelled | `evidence/gate-e-20261010-refund-00d90/` |

Protected capital remains 10 throughout. The settlement operation is Closed;
the separate refund operation is terminally cancelled. Historical prepared and
allocation roots are retained. Refund does not revoke activated entitlements.

Settlement receipts record 35 under Requested without a claim proof, 21 under
Required with a valid proof and caller minimum Required, and 14 under Requested
with an invalid optional proof. The latter proof observation is forensic;
entitlement authorization and the canonical economic identity remain unchanged.
Mode changes used the deployed configuration authority/executor. The local
example authority is controlled by the funded Anvil test signer; it does not
qualify a production governor deployment or governance configuration.

The proof programs use VKey
`0x00d90efa52d17e54670a4248f001e4da443a938f12c55d0d414c125ba68087b9`
and ELF SHA-256
`0x636330de8e7af3485aba50bd3ca4b5e024cc4f977a2bf0f2c005f711e5ffacf8`.
Public values have the successor schema and exactly nine words / 288 bytes.
Each deployment has its own operation, witness and proof. The converter enforces
this relationship; the vector-A regression proof cannot substitute for either
operation's deployment-derived proof.

## Evidence and validation

Cross-record checks in this review verified the funding → activation → withdrawal
and funding → refund file-hash links, distinct operation IDs, exact conservation,
proof identity and byte length, and retained DAG edge/hash references.
Execution DAGs were built and validated with the existing core
`resolver-sim.forensic.execution-dag` machinery. File hashes and DAG hashes are
forensic identities, not PRF economic roots.

Actual RPC calldata, destinations and receipt order establish transaction
classification. Four Forge funding broadcast labels disagreed with the live
transactions in the settlement run; both labels and actual classifications are
retained. Do not infer funding identity from a broadcast label alone.

Three original withdrawals rejected on read-only replay after closure. Duplicate
refund and activation after refund rejected at the controller's terminal-state
check. These are failed eth_call observations, not mined failed transactions.
RPC captures are unsigned and are not cryptographic state proofs. Accounting
observations are pinned to blocks and should not be described as independent
transaction-level state proofs. Public broadcast records are retained; private
Foundry cache material is not included.

Relevant successful validations already run for this slice:

- New refund fixture on the original pre-funding fork block 50:
  `GateEEntitlementDeploymentDerivedRealProofTest`, 4/4 passed.
- Withdrawal/governance suites: 7/7 passed.
- Representation/lifecycle/operator suites: 21/21 passed; refund preparation
  reran the overlapping lifecycle/operator subset, 17/17 passed.
- Script compilation, simulations, format/whitespace checks, and persistent
  on-chain readback succeeded.
- Broader core `bb backstop` completed with one fmt-check finding. Its exit code
  was zero despite the finding; it is not a clean pass. No Clojure source was
  changed by these local operator/evidence changes. Existing lint warnings and
  formatting findings are outside this slice; no repository-wide green claim.

These suites overlap; their counts must not be added as a distinct-test total.

## Remaining NOW acceptance gaps

1. **Deployment identity alignment.**
   The former VKey/ELF mismatch is resolved in the current protocol-deployments
   successor profile: `config/pro-rata-v2-entitlement/architecture.edn`, its
   deployment plan and local assertions now pin VKey
   `00d90efa52d17e54670a4248f001e4da443a938f12c55d0d414c125ba68087b9` and ELF
   SHA-256 `636330de8e7af3485aba50bd3ca4b5e024cc4f977a2bf0f2c005f711e5ffacf8`,
   matching the qualified Gate E successor. Structural plan validation passes.
   This closes the static profile mismatch only; the Gate E evidence still
   predates the approved C1 deployment, so W6 requires a fresh deployment-derived
   proof and capital run with the current pinned bundle.

2. **General application witness materialization.**
   The activation/settlement scripts deliberately use vector-A claims and
   amounts 35/21/14. They validate the full witness and admitted roots but are
   not a general source-authenticated Shortfall demand/beneficiary/opening
   workflow. Define and implement that operator path before general real use.
   Keep pro-rata arithmetic in its existing deterministic primitive.

3. **Properties and hostile token execution.**
   Focused successor withdrawal tests cover replay, substitution, fee-on-transfer
   rollback, mode switching and exact example accounting. No testFuzz_ or
   invariant_ functions were found in the audited successor entitlement,
   withdrawal or reserve suites. Reserve funding reentrancy coverage exists in
   `OnchainShortfallReserveV2.t.sol`; it does not establish withdrawal callback
   reentrancy coverage. Add successor consumption/conservation/lifecycle property
   tests and a withdrawal reentrancy regression, and review rebasing/token
   postcondition coverage. A nonReentrant modifier alone is not an adversarial
   execution test.

4. **Representation differential/scale qualification.**
   `EntitlementRepresentationGasBench` and docs/gate-e.md record 10, 100, 1,000
   and 10,000-entry constructor footprints and representative Requested
   withdrawals. Physical sharding/root equivalence is tested. This is not the
   full identical-withdrawal/rejection/conservation vector suite across both
   reference and immutable representations. Complete that differential coverage.
   The recorded immutable 10,000-entry all-at-once constructor costs 90,756,004
   local gas and cannot fit the current 30-million-gas Anvil block. Bound a
   supported size or qualify a staged physical deployment strategy. Raw EVM gas
   is not measured Base execution/DA cost.

5. **Operator resumption and beneficiary qualification.**
   First-run scripts are documented as separate transactions and deliberately
   reject partial or terminal operations. They do not yet provide a tested
   automatic resumption command. Preserve broadcast/state evidence when resuming.
   The semantic smart-account profile binds stable addresses; these ERC-20 local
   runs do not exercise actual wallet signer/validator rotation or recovery.
   Do not claim wallet integration from address/profile binding alone.

6. **Final documentation/release review.**
   Reconcile acceptance claims with these limitations, identify the unrelated
   formatting finding, and pin deployable artifacts and intended governance
   authority configuration. Base Sepolia remains a later deployment step.

The local lifecycle integration gate is closed for the demonstrated scenarios.
Bounded production use and the master NOW completion gate remain open until
these acceptance gaps are resolved or explicitly bounded with supporting tests.


## Formatting finding disposition

A read-only rerun of `bb fmt:check` in the core `agent-c` workspace completed
with exit code 1 and `24 file(s) formatted incorrectly`. Thus the earlier
backstop's one failed gate means 24 formatting findings, not one malformed
file. The formatter proposed whitespace/indentation changes in the research
infrastructure and its tests, plus the benchmark manifest smoke test. No
NOW entitlement derivation file was listed. The core working copy was clean
before and after the check; no Clojure source was edited or autoformatted.

Sample ownership/history checks found:

- `derived_coordinate.clj`: change `klxmwwqztzrk`, “Add rooted coordinate
  derivations and researcher evidence attribution”.
- `all_manifest_smoke_test.clj`: change `uztnupuyrmmn`, “Implemented the narrow
  diagnostic using the existing pull dispatcher—no new scheduler.”

Disposition: a separate core/research formatting cleanup. This is not a
Solidity local-qualification regression and does not require regenerating
ELF/VKey, witnesses or proofs. It remains unresolved for repository-wide green
validation. Do not rewrite other workspaces or silently apply a broad formatter
as part of the protected-capital change.

Exact affected-file inventory:

- `src/resolver_sim/research/derived_coordinate.clj`
- `src/resolver_sim/research/runner_transport.clj`
- `src/resolver_sim/research/accounting_proof_statement.clj`
- `src/resolver_sim/research/evidence_attribution.clj`
- `src/resolver_sim/research/accounting_implementation_comparison.clj`
- `src/resolver_sim/research/execution_environment.clj`
- `src/resolver_sim/research/native_accounting_batch.clj`
- `src/resolver_sim/research/participant_assurance.clj`
- `src/resolver_sim/research/runner_forensics.clj`
- `src/resolver_sim/research/observed_execution_work.clj`
- `src/resolver_sim/research/accounting_arithmetic_sp1_host.clj`
- `src/resolver_sim/research/native_accounting_work.clj`
- `src/resolver_sim/research/independent_accounting_impl.clj`
- `test/resolver_sim/benchmark/all_manifest_smoke_test.clj`
- `test/resolver_sim/research/remote_runner_fixture.clj`
- `test/resolver_sim/research/runner_load_boundary_test.clj`
- `test/resolver_sim/research/native_accounting_batch_test.clj`
- `test/resolver_sim/research/accounting_proof_statement_test.clj`
- `test/resolver_sim/research/native_accounting_performance.clj`
- `test/resolver_sim/research/runner_transport_test.clj`
- `test/resolver_sim/research/derived_coordinate_test.clj`
- `test/resolver_sim/research/native_accounting_process_test.clj`
- `test/resolver_sim/research/native_accounting_work_test.clj`
- `test/resolver_sim/research/accounting_arithmetic_sp1_host_test.clj`

Formatter output SHA-256 (forensic diagnostic): `f95bf5b5d8c6da5a927cfd68f3911c6cdd42e939a5b69fb20653bedcb15d1476`.
