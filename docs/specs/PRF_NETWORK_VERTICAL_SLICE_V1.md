# Synthetic PRF network vertical slice

Run the integration scenario with:

```sh
forge test --match-path test/PrfNetworkVerticalSlice.t.sol
```

The scenario runs locally with no real capital. It publishes and selects a
synthetic use-case definition, submits accepted, rejected, pending, and
successor-policy operations, activates the existing `ProductionProRataAllocatorV1`
with synthetic equal allocations, claims the two allocations from a mock
ERC-20, closes the allocator operation, and certifies a successor checkpoint.
The old operation remains bound to its original definition and policy after
the owner selects the successor definition.

## Evidence limit

This is contract integration coverage, not the PRO-236 two-node qualification:

- the real `PrfStatementAdmission` contract, verifier registry, configuration
  binding, and realized-execution adapter are exercised, but the SP1 verifier is
  a no-op test double and does not perform cryptographic proof verification;
- the operation authorization evaluator and checkpoint authority are test
  doubles; checkpoint quorum is one member and gives no BFT claim;
- allocation, event-manifest, and DAG-state roots are synthetic local values,
  not roots reconstructed from the PRF evidence DAG or complete EVM event range;
- the accepted disposition string is not a researcher-signed ratification;
- no separate observer process or second node reconstructed this scenario.

The test establishes that the existing EVM components can be composed in one
synthetic local flow and that accepted/rejected/pending dispositions plus policy
revision are representable. It does not establish the exact acceptance,
evidence, or checkpoint roots required for a two-node pilot. PRO-236 still
requires the pinned PRF ratification verifier, complete event replay, two
independent node processes from public bootstrap, cross-node root comparison,
and retained source pins/commands/receipts before qualification.
