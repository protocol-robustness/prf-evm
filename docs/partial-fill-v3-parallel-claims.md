# Partial-fill V3 multi-claim qualification

This qualification checks that the fixed 35/21/14 entitlement table can be
claimed in any order without changing recipients, total payouts, custody, or the
existing ratification and protected-refund lifecycle. It does not change
`ProductionProRataAllocatorV2` or add concurrency machinery.

## Reproduce

From the repository root, with the checked-out Foundry dependencies:

```sh
scripts/qualify-partial-fill-orders.sh
```

The runner executes six isolated Foundry tests for `ABC`, `ACB`, `BAC`, `BCA`,
`CAB`, and `CBA`, plus the competing-claim, failed-transfer/retry,
cross-entitlement reentrancy, recipient-substitution, and premature-finalization
cases. `PARTIAL_FILL_STAGE=2` selects the deployed proof/admission/ratification
fixture. It also runs the complete stage-2 suite. The runner validates each test result and writes the raw Foundry log,
per-order state projections, an observed-transfer accounting journal, transfer reconciliations, and a hash manifest to
`evidence/partial-fill-v3-parallel-claims/`.

The permutation tests assert after each successful withdrawal that reserve,
allocator, and beneficiary balances conserve the original 80 units; claimed
amount plus outstanding liability remains 70; and the reserve retains its
restricted 10 units. They then close the allocator through the existing
ratification controller, finalize the reserve, and verify the 10-unit refund
goes to the recorded Carol address. The normalized terminal projection omits
claim order and must have the same root for all six sequences. A separate
execution identity is derived for each tested order.

The adversarial sequence rejects an Alice transfer with the exact mock-token
reason `controlled transfer rejection`, confirms no claim state changed,
settles Bob and Carol, retries Alice, and finalizes. Other tests check the
exact duplicate-consumption, recipient-substitution, and reentrancy errors and
that rejected calls leave the recorded state unchanged. Existing admission,
assurance, ratification, funding, activation, and refund code paths are used;
no authority or schema changes are made.

## Evidence limits

Foundry invokes these claims as calls inside a test execution. They are not
independently signed transactions or separate receipts, and this qualification
does not claim same-block transaction inclusion, transaction indices, or
Anvil ordering. The existing controlled fixture does not expose a deployment
and claim-submission harness on Anvil for this scenario. Its emitted execution
identities distinguish tested call histories; they are not chain transaction
identifiers. The transfer reconciliation is from the ERC-20 events and state
observed by the local Foundry execution. It is not a new PRF double-entry
accounting journal.

The fixed fixture covers three entitlements and local chain ID 31337. It does
not establish public-chain operation, wallet integration, transaction
throughput, or general behavior for larger claimant tables.
