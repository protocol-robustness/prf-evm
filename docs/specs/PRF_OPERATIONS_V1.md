# PRF operations v1 implementation profile

`PrfOperations` implements the frozen `IPrfOperations` lifecycle. It accepts
only a published, currently canonical registry revision of kind
`keccak256("use-case")`, and requires the supplied policy root to equal the
revision's immutable policy root. The `bytes32 submitter` is the canonical
zero-left-padded address identity; the caller must match it. The nonce is
one-use per `(scopeId, submitter)` even if a later request changes its inputs.

## Roots

Operation ID is raw SHA-256 over these packed fields, without a terminator or
additional framing:

```text
UTF8("prf.operation.v1")
|| chainInstanceGenesisRoot[32]
|| chainId[uint256, 32-byte big-endian]
|| operationsContract[address, 20 bytes]
|| scopeId[32] || useCaseRevisionRoot[32] || policyRoot[32]
|| inputRoot[32] || evidenceRoot[32] || submitter[32]
|| nonce[uint256, 32-byte big-endian]
|| validUntil[uint256, 32-byte big-endian]
```

The submit path requires sealed genesis and the declared execution chain to
match the current chain. `test/fixtures/prf-operation-v1-vector.json` pins both
the operation ID and the policy authorization root; Foundry and PRF's Clojure
hash implementation reproduce the values.

For `Accepted`, `Rejected`, and `Cancelled`, the policy authorization root is
raw SHA-256 of
`UTF8("prf.operation-disposition.v1") || operationId[32] || policyRoot[32] ||
disposition[uint8] || dispositionRoot[32]`. The immutable policy evaluator
receives this root and the submitted authorization bytes. The operation
contract neither interprets policy nor grants authority to the relay caller.
Cancellation's disposition root is deterministic from
`prf.operation-cancel.v1`, operation ID, policy root, and evidence root.

Expiry is permissionless at `block.timestamp >= validUntil`. Its terminal
disposition root is raw SHA-256 of
`UTF8("prf.operation-expiry.v1") || operationId[32] || policyRoot[32] ||
validUntil[uint256, 32-byte big-endian]`. Every submitted operation emits one
`OperationSubmitted` event while pending and exactly one
`OperationDispositionRecorded` terminal event. Checkpoint event manifests
commit to those events later; no checkpoint root is embedded in a disposition,
so the roots are acyclic. `inputRoot` is the exact existing
`AssuredOperationEnvelope.v1` root when that envelope is the operation input.
This contract records intent and disposition only; it does not execute that
envelope or imply proof admission, application acceptance, or custody.
