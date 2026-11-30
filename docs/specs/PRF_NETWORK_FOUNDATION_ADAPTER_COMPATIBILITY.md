# Foundation adapter compatibility inventory

Status: PRO-232 interface migration and compatibility tests implemented against
freeze root `sha256:bc0ef134cf227f5fc99a78cd468b17c4ee3826d9c08996f31bb5daad09181c1d`.
Independent policy-owner review of that freeze root remains outstanding.

## Findings

| Component | Current source dependency | Compatibility finding |
|---|---|---|
| `PrfChainInstanceGenesis` | `IPrfAuthority` | Already depends on the authority interface. Constructor identity checks and sealed root behavior are framework-level and reusable. |
| `PrfEvidenceAnchor` | `IPrfChainInstanceGenesis` | Already neutral; immutable evidence commitments remain reusable. |
| `PrfVerifierRegistry` | `IPrfVerifierRegistry` | Already exposes versioned sealed snapshots; governance remains its current authority. Do not duplicate it in the network registry. |
| `PrfStatementAdmission` | `IPrfConfigurationExecutor` for the stored executor and constructor argument | Now neutral to Sew governance. Admission still checks executor genesis binding, configuration root and epoch, and the active sealed verifier-registry root. `SewConfigurationExecutor` remains the existing implementation and advertises the interface's ERC-165 ID. |
| `PrfConfigurationSnapshot` | `IPrfConfigurationExecutor` | Already neutral; no change indicated. |
| `PrfAssuredOperationConsumer` | `IPrfStatementAdmission` | Already neutral; preserve operation-specific consumption and its authority boundary. |
| `SewGovernanceAuthorityAdapter` | Implements current authority and transition interfaces | Keep as an integration adapter; do not make the network foundation depend on Sew governance types. |
| Deployment/export configuration | Explicitly lists Sew executor and authority adapter as existing deployables | Retain these entries for existing profiles. New neutral profiles may select another compatible executor/authority implementation without renaming old artifacts. |

## ABI and behavior constraints

The proposed migration changes only the Solidity type of
`PrfStatementAdmission.configurationExecutor` and its constructor argument from
`SewConfigurationExecutor` to `IPrfConfigurationExecutor`. Both are ABI-encoded
as `address`; the generated public getter selector and return encoding remain
the same. Because this field is `immutable`, its value is embedded in deployed
runtime bytecode and does not occupy a Solidity storage slot. The type-only
change leaves the declared storage layout unchanged, though recompilation may
change runtime bytecode and its code hash. Admission
must continue checking sealed genesis, execution chain, genesis binding, exact
configuration root and epoch, sealed verifier root, canonical registry root,
adapter identity, and proof result. It must not alter the admission receipt,
event, errors, EVM-local receipt ID domain, PRF SHA-256 roots, or existing
contract runtime identities already pinned by deployment records.

The neutral interface is not authority. A conforming executor must still bind
its state to the same sealed `chainInstanceGenesisRoot`; policy transitions
remain authenticated by its configured authority adapter. Proof admission and
operation consumption remain distinct from network registry acceptance and
checkpoint certification.

## Compatibility evidence

Relevant files include `src/interfaces/IPrfConfigurationExecutor.sol`,
`src/integrations/sew/SewConfigurationExecutor.sol`,
`src/core/PrfStatementAdmission.sol`, `src/core/PrfConfigurationSnapshot.sol`,
`src/consumers/PrfAssuredOperationConsumer.sol`, tests
`PrfStatementAdmission.t.sol`, `PrfGenesis.t.sol`,
`PrfStatementAdmissionRealProof.t.sol`, and `PrfAssuredOperationConsumer`-related
coverage, plus `config/deployable-allowlist.json` and `docs/deployables-export.md`.

`test/PrfStatementAdmission.t.sol` retains the Sew executor integration coverage
and adds `InterfaceOnlyConfigurationExecutor`, which implements only
`IPrfConfigurationExecutor`. It proves successful proof admission and rejects a
wrong genesis, configuration root, epoch, and unsealed registry. The targeted
suite passes 24 tests.

The generated ABI keeps `configurationExecutor()` at selector `0xb5297d1c`;
both its return value and the changed constructor parameter have canonical ABI
type `address`. `configurationExecutor` remains immutable and therefore has no
storage slot; all mutable admission state remains `admittedCount` and
`_admissionReceipts`. The deployment allowlist and exported artifact entry are
unchanged. Recompilation changes runtime bytecode/code hash, so deployments
must pin the rebuilt artifact and must not treat this source-compatible change
as bytecode compatibility. A compiler storage-layout artifact was not
available in the checked-in Foundry output; the storage-layout statement here
is based on the source declarations, not an automated before/after layout
diff.

The neutral interface does not confer authority. A conforming executor must
still bind its state to the same sealed `chainInstanceGenesisRoot`; policy
transitions remain authenticated by its configured authority adapter. Proof
admission and operation consumption remain distinct from network registry
acceptance and checkpoint certification.
