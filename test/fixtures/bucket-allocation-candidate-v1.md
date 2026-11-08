# Provisional bucket projection fixture

`bucket-entitlement-projection-candidate-v1.json` is the JSON snapshot of the
`bucket-uneven-odd-v1` record in
`prf-capital-lifecycle/test-vectors/bucket-entitlement-projection-candidate-v1.jsonl`.
The source row and snapshot were compared as parsed JSON and had identical
fields when this snapshot was added. Snapshot SHA-256:
`63d46b2e1907ca3f47b07fd042737eb8e0f4a2b1924f723fca4f5f5ebf869c3d`.

The controller/settlement integration test reads the three entitlement rows
from this file, verifies each row against the allocator result, independently
sums 2 + 4 + 5 to the exact total 11, then constructs deployment-scoped V2
settlement leaves and ordered proofs. This tests the projection-to-execution
fixture shape. It does not make Solidity a second allocator, prove the
allocator computation, adopt either candidate hash profile, or replace the
cross-language Clojure/Rust checks.

Keep this file synchronized with the identified canonical JSONL record. It is
a test snapshot, not an independently maintained allocation definition.
