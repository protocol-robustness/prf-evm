# PRF network deployment and relay tools

These tools prepare a verified public bootstrap and relay transactions that
were already signed by an authorized caller. They do not deploy contracts,
create addresses, hold signing keys, infer policy, or grant keeper authority.

## Bootstrap preflight

`scripts/verify-network-bootstrap.mjs` accepts a
`prf/network-bootstrap-candidate.v1` JSON file and an RPC endpoint. The
candidate must pin Base Sepolia chain ID `84532`, genesis block hash, finality
rule, deployment start block, EVM and PRF source commit IDs, PRF genesis, initial
policy and membership roots, and runtime code hashes for the full foundation
dependency closure: genesis, authority adapter, configuration executor,
verifier registry, statement admission, evidence anchor, use-case registry,
operation policy, operations, checkpoint authority, and checkpoint. It also
requires at least two storage endpoints, at least two head sources, and 90-day
artifact retention. Storage and head endpoints must use distinct operator
identities and out-of-band independence groups.

```sh
PRF_EVM_RPC_URL=https://sepolia.base.example \
  node scripts/verify-network-bootstrap.mjs candidate.json --dry-run
# Write a new public bootstrap after a clean successful preflight:
PRF_EVM_RPC_URL=https://sepolia.base.example \
  node scripts/verify-network-bootstrap.mjs candidate.json public-bootstrap.json
```

It verifies `eth_chainId`, the pinned genesis block hash, and every deployed
runtime bytecode Keccak-256 hash, then atomically creates the public bootstrap
without replacing an existing destination. `candidate.json` is operator input;
output is only a verified chain/deployment observation plus operator-asserted
endpoint metadata. The tool cannot establish actual replication, operator
independence, policy authorization, or availability. No candidate or public bootstrap is checked in
because there is no approved Base Sepolia deployment or authorized set of
operator inputs.

The separately supplied primary preflight RPC URL must also be credential-free
HTTPS; HTTP, URL user/password, query strings, and fragments are rejected
before any request. This protects the bootstrap preflight transport but does not
authenticate endpoint ownership or independence.

The candidate and generated `prf/network-bootstrap.v1` pin the complete
`artifactManifestRoot`. It commits to `prf/artifact-manifest.v1`, whose
canonical sorted entries bind each raw CIDv1 block CID, byte length, and
SHA-256 digest. `scripts/artifact-manifest.mjs` reconstructs this root and can
load the bootstrap by its exact canonical SHA-256 root before accepting the
manifest. This establishes manifest completeness only when the bootstrap
loader is independently trusted; it does not establish artifact availability.

The generated `prf/network-bootstrap.v1` exposes the observer's required
top-level fields (`chainId`, `genesisBlockHash`, `startBlock`, `startBlockHash`, `chunkSize`,
`finality`, and `contracts`), so it can be passed directly to
`scripts/network-observer.mjs` after the endpoint inputs are independently
approved.

## Signed transaction relay

`scripts/signed-transaction-relay.mjs` accepts one already-signed raw EVM
transaction, verifies its supplied transaction hash and configured chain ID,
checks whether the exact hash is already pending or mined, and otherwise sends
that same byte string. Restart/retry uses the same transaction hash and cannot
create a second transaction effect. The relay has no private key and cannot
choose an operation, alter a call, or authorize it; the EVM contract verifies
the transaction's signatures and policy. Protect the intent file while it is
awaiting submission because it contains signed transaction bytes.

These are source-only tools. There is no deployment preflight approval, public
bootstrap, deployed keeper, or Base Sepolia execution receipt in this tree.
Actual testnet deployment remains out of scope until the separate operator
preflight is approved.
