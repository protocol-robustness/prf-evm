# Foundation adapter compatibility inventory

Status: source assessment for PRO-232; interface migration and tests await
acceptance of the PRO-227 freeze root `sha256:36ee46eab1fd314f38ee989a1431f1db99353dbe6987d4460bbb10db8a591c3c`.

## Findings

| Component | Current source dependency | Compatibility finding |
|---|---|---|
| `PrfChainInstanceGenesis` | `IPrfAuthority` | Already depends on the authority interface. Constructor identity checks and sealed root behavior are framework-level and reusable. |
| `PrfEvidenceAnchor` | `IPrfChainInstanceGenesis` | Already neutral; immutable evidence commitments remain reusable. |
| `PrfVerifierRegistry` | `IPrfVerifierRegistry` | Already exposes versioned sealed snapshots; governance remains its current authority. Do not duplicate it in the network registry. |
| `PrfStatementAdmission` | Concrete `SewConfigurationExecutor` for the stored executor and constructor argument; it also imports `IPrfConfigurationExecutor` nowhere | Concrete dependency should be changed to `IPrfConfigurationExecutor`. That interface already includes genesis root, configuration root, verifier registry root, epoch, replay check, and configuration transition. `SewConfigurationExecutor` implements it and advertises its ERC-165 ID. |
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

## Inventory and test coverage required after gate opens

Relevant files include `src/interfaces/IPrfConfigurationExecutor.sol`,
`src/integrations/sew/SewConfigurationExecutor.sol`,
`src/core/PrfStatementAdmission.sol`, `src/core/PrfConfigurationSnapshot.sol`,
`src/consumers/PrfAssuredOperationConsumer.sol`, tests
`PrfStatementAdmission.t.sol`, `PrfGenesis.t.sol`,
`PrfStatementAdmissionRealProof.t.sol`, and `PrfAssuredOperationConsumer`-related
coverage, plus `config/deployable-allowlist.json` and `docs/deployables-export.md`.

After the independent freeze review, add a test executor implementing only
`IPrfConfigurationExecutor`, deploy it through admission, and prove successful
admission plus wrong genesis/configuration/epoch/registry rejection. Retain the
existing Sew executor integration tests, compare ABI selectors and storage
layout, and validate deployable exports for both current Sew and neutral
profiles. No test or source change was made here because PRO-227 explicitly
closes the implementation gate until independent review.
