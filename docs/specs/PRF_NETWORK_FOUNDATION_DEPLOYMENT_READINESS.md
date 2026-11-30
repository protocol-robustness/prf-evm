# Network foundation deployment readiness

Status: PRO-235 source-only preflight, bootstrap validation, and signed-transaction
relay tooling exists. No approved deployment inputs or public Base Sepolia
bootstrap exist. This is not deployment plan approval.

## Current evidence

| Requirement | Repository evidence | Finding |
|---|---|---|
| Deployment artifact identity | `docs/deployables-export.md` and `deployables/manifest.json` | Artifacts carry source/bytecode/runtime metadata. The exporter explicitly encodes no deployment addresses. |
| Existing network executions | `evidence/composed-pro-rata-v2-settlement/manifest.json` | The retained qualification is local Foundry chain 31337 and says no public-chain transaction. |
| Base Sepolia contracts | No foundation contracts or Base Sepolia address set in `deployables/`, `dist-deployables/`, `evidence/`, `config/`, or `script/` | No deployed genesis, registry, operation, checkpoint, authority, or verifier address/code observation is pinned here. |
| Network bootstrap | No public foundation bootstrap manifest found | Chain genesis/finality, initial policy/membership, source identities and verified contract references are not pinned. |
| Artifact storage | No IPFS Cluster endpoint/operator/replication receipts found in this repository | The required two-node availability profile has no deployment evidence. |
| Keeper/relay | `scripts/signed-transaction-relay.mjs` relays an already-signed transaction idempotently | No autonomous keeper or deployed relay service exists. The helper holds no keys and makes no decisions; direct operation submission remains available. |

## Required inputs before a public bootstrap can be emitted

The manifest must be generated only after the frozen interfaces are implemented
and independently qualified. It must bind the approved genesis root, chain ID
and chain-genesis/finality profile, deployed addresses and runtime code hashes,
deployment transaction/block receipts, initial policy and witness-membership
roots, storage endpoints and operator identities, source endpoint identities and
independence groups, schema/revision pins, and the exact artifact-retention
window. Every value must resolve from verified source or chain evidence; a
placeholder, operator assertion, or source-authored root cannot count as a
verified deployment fact.

The keeper must be restart-safe and idempotent, relay only already-authorized
transactions, expose dry-run/preflight and resume behavior, and prove equivalent
direct submission without keeper participation. Deployment approval and
runtime authority remain separate. Any Base Sepolia transaction requires the
separate approved preflight specified by PRO-235 and PRO-237.

## Current disposition

No public deployment or autonomous keeper was created. Source implementation
and local qualification have proceeded while independent freeze review is
pending. The external pilot still requires the PRO-227 reviewer to sign the
current freeze root, two independent artifact operators/endpoints, a complete
public bootstrap, and approved Base Sepolia preflight by its authorized
operator. No mainnet or real-custody deployment is in scope.
