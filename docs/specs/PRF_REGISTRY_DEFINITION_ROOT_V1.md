# PRF registry definition root v1

`PrfRegistry.computeRevisionRoot` hashes a fixed-width ABI projection with raw
SHA-256. This defines the exact canonical bytes for the
`prf.registry-definition.v1` domain:

| Field | Encoding |
| --- | --- |
| Domain | UTF-8 bytes, no terminator |
| `scopeId`, `definitionId`, `kind`, `contentRoot`, `policyRoot`, `predecessorRoot` | 32 bytes each, in that order |
| `version` | Unsigned integer, 32-byte big-endian |
| `owner` | 20-byte address |

The revision root is `SHA256(domain || fields...)`. The contract's `uint64`
version is widened to 32 bytes in this hash projection. Zero values are rejected
for scope, definition ID, kind, content root, policy root, owner, and version;
the predecessor may be zero for version 1.

The shared fixture `test/fixtures/prf-registry-definition-v1-vector.json` pins
the field values, complete preimage, and expected root. The Foundry test and
PRF's Clojure canonical-hash implementation both reproduce that root.

## Replay events

`DefinitionPublished` records all definition fields except `owner`, along with
the publisher. Since publisher and owner are distinct roles, the companion
`DefinitionOwnerCommitted` event records the owner against the same revision
root. Together these events contain the full root preimage and publication
identity needed to replay the immutable registry history. `CanonicalRevisionSelected`
records each prospective pointer change, including its previous root and
version. Publication remains separate from canonical selection and does not
represent acceptance.
