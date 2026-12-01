# Network pilot qualification gate v1

`scripts/network-qualification-gate.mjs` is a fail-closed composer for a future
`prf/network-pilot-qualification.v1` bundle. It requires the current frozen
specification root and recomputes `qualificationRoot` from the canonical full
bundle, including reviewer identity and signing-key ID but excluding the root
field and signature bytes. It also requires the full deployment closure with
all 11 foundation roles and unique role/address bindings, a verified Base
Sepolia deployment and bootstrap, two
storage operators and two head-source operators with distinct identity and
independence groups, two independent node receipts with identical
state/event/checkpoint roots, complete finalized event ranges, fresh-client
artifact-manifest verification against the trusted bootstrap, and retrieval of
every manifest artifact from two distinct configured replicas while both origin
and primary storage are offline, all mandatory negative-test
receipts with a distinct evidence root per test group, and a valid reviewer
signature from an identity distinct from the implementer and node operators.
It also requires explicit no-real-funds and no-production-acceptance claims.

The returned `qualified-testnet-pilot` receipt is emitted only when the supplied
deployment, node, evidence, artifact-manifest, and reviewer verifiers all
validate their inputs. `scripts/artifact-manifest.mjs` verifies canonical
manifest contents and root, and `bindArtifactManifestVerifier` resolves the
bootstrap by its exact canonical SHA-256 root before checking its
`artifactManifestRoot`. The gate checks that every listed root has two replica
receipts and rejects unlisted roots. The bootstrap loader itself must be
configured from an independently trusted source.
The reviewer verifier must verify the reviewer signature over the recomputed
root. Deployment, node, evidence, and reviewer verifiers remain injected and
must be independently configured. Local tests establish canonical bundle-root
recomputation, deployment-closure enforcement, and bootstrap-binding behavior
only; they do not establish a trusted bootstrap distribution, live replication,
independent review, or a Base Sepolia receipt.

Mandatory negative-test groups cover unauthorized updates; stale and competing
checkpoints; duplicate signatures; duplicate operation effects; wrong domain
or policy substitution; missing or corrupt artifacts; observer restart and
reorg; and invalidation and recovery. Each group must have a separately
verifiable evidence root distinct from every other group. A missing, shared, or
failed group prevents qualification.

No valid deployment bundle, reviewer key/signature, independent node pair, or
public pilot evidence is present in this repository. The qualification gate
therefore does not currently produce a successful receipt. A passing local test
suite must not be represented as the Day 7 pilot qualification.
