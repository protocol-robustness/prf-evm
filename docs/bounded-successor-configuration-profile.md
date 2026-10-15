# Bounded successor-entitlement configuration profile

`config/bounded-successor-entitlement.profile.v1.json` defines the local-only
configuration envelope for the source-bound entitlement demonstration. It pins
the B3 program ID, VKey, ELF SHA-256, public-values schema and descriptor root.
The deployment command accepts only a loopback RPC on Anvil chain ID 31337 and
rejects any source verifier identity that differs from those pins.

## Canonical configuration and transitions

Configuration identity continues to use the existing PRF
`chain-configuration.v1` canonical SHA-256 root. This profile does not add a
second root algorithm. Its canonical input surface is the existing seven-root
schema: module registry, verifier registry, evidence policy, escrow-template
registry, parameter policy, governance policy and interoperability policy.
The PRF canonical root producer remains authoritative. The semantic inputs and
approved root values are deliberately unresolved in this repository.

The intended bounded transition is:

```text
C0 / empty verifier registry / epoch 0
    → C1 / one pinned successor verifier / epoch 1
```

Only `verifier-registry/root` may differ between the two canonical
configuration artifacts. The transition is authorized against the exact
parent configuration root and parent registry root, targets the sealed chain
instance root, advances exactly one epoch, and consumes one decision root. The
local deployment producer executes this transition through the existing
`SewConfigurationExecutor` and its bound authority adapter; it does not create
a Governor, Timelock or SEW voting dependency.

The seven canonical sub-root values and transition decision root must come
from the PRF canonical configuration/transition artifacts. Until those inputs
are supplied and independently validated, a syntactically valid local profile
is only a profile definition, not a qualified deployment configuration.

## Authority and operation binding

The local authority adapter is constructed with the deployment signer as its
single governor and is scoped to this chain-instance genesis. This is local
test authority and does not represent approval of a public signer or Safe.
The Gate E local deployment command now requires C0, C1 and the canonical
transition decision root; it seals the empty registry at C0/epoch 0, then
registers the pinned verifier and executes the authorized C0→C1 transition
before deploying admission at C1/epoch 1. The prepared-operation root and any
proof fixture must therefore be generated from that resulting deployment
manifest; an earlier C0/epoch-0 proof is not interchangeable.

The existing contracts freeze configuration identity through the lifecycle:

```text
prepared operation root (configuration root + epoch)
    == admission receipt (immutable expected root + epoch)
    == ratification's prepared-operation context
```

`SewConfigurationExecutor` requires the expected current parent roots and
`currentEpoch + 1`; `PrfStatementAdmission` snapshots its expected root/epoch
and checks the live executor before admission; successor assurance compares
the receipt with the prepared operation. Historical `PrfConfigurationSnapshot`
instances remain immutable after later transitions.

## Declarations and observations

The deployment manifest keeps `declaredConfiguration` separate from
`deploymentObservations`. The latter records chain ID, runtime code hashes,
registry sealing and the observed executor/admission roots and epochs. Those
records are evidence to recheck against the chain; fields emitted by the
deployment script are not self-authenticating observations.

The profile is marked `localOnly` and is never public-ready. Public readiness
also requires approved canonical roots and authority, an artifact-derived
verifier runtime identity, authenticated registry/configuration observations,
and a qualified external asset. Those dependencies remain unresolved here.
