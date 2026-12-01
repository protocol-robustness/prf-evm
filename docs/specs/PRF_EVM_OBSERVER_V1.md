# PRF EVM observer v1

The first observer implementation is a finalized raw-log range ingester. It is
not a canonical state replayer, checkpoint signer, or complete-history proof.
It is useful for collecting deterministic EVM inputs that an independent PRF
replayer can verify.

## Trusted bootstrap

The operator supplies a `prf/network-observer-bootstrap.v1` JSON file with:

```json
{
  "schema": "prf/network-observer-bootstrap.v1",
  "chainId": "84532",
  "genesisBlockHash": "0x<64 hex digits>",
  "artifactManifestRoot": "sha256:<64 lowercase hex digits>",
  "startBlock": 1,
  "startBlockHash": "0x<hash of block startBlock - 1>",
  "chunkSize": 500,
  "finality": { "mode": "tag", "tag": "finalized" },
  "contracts": [
    { "role": "operations", "address": "0x<40 hex digits>", "runtimeCodeHash": "0x<64 hex digits>" }
  ]
}
```

For a network without a usable `finalized` or `safe` RPC tag, configure a
positive confirmation depth. The bootstrap's chain ID, genesis hash, event
start block and its preceding block hash, finality rule, contract addresses,
and Ethereum Keccak-256 runtime code hashes are checked before ingestion. It
must be obtained from independently
trusted public deployment evidence; this repository does not publish a pilot
bootstrap because no approved deployment exists.

## Run and state

```sh
PRF_EVM_RPC_URL=https://rpc.example \
  node scripts/network-observer.mjs bootstrap.json observer-state.json
node --test scripts/test-network-observer.mjs
node --test scripts/test-network-observer-api.mjs
```

The observer scans every pinned contract address over contiguous finalized
block ranges, retains full raw logs, rejects removed/out-of-range/unpinned logs,
orders by block, transaction, and log index, deduplicates exact repeats, checks
each log's block hash, and atomically replaces its state file with the event
range and cursor together. The state records a canonical SHA-256 fingerprint
of the complete trusted bootstrap. A fresh sync checks that the RPC's
`startBlock - 1` block hash equals the trusted `startBlockHash`, preventing the
queried RPC from choosing an uncommitted initial range anchor. A restart
requires the same bootstrap,
rejects a cursor before its configured start-block anchor, validates that stored
logs stay in the configured range and remain ordered/unique, then checks chain
genesis, deployment code, and the cursor block hash before continuing. A cursor
reorg fails closed and
requires replay from the trusted bootstrap; it does not silently roll back or
rewrite history. For every scanned block, the observer recomputes the Ethereum
header hash from the returned header fields, recomputes the transaction trie
root from each encoded transaction, checks each transaction hash, recomputes the
receipts trie root from all receipts in transaction order, and checks that the
`eth_getLogs` projection matches the pinned-contract receipt logs. The
persisted completeness label records these checks and states that finality and
canonical source selection remain RPC-asserted.

`scripts/network-operation-replay.mjs` independently reduces the observer's
ordered logs for the pinned operations contract. It recomputes each submission
ID from genesis, chain, contract, and event fields; preserves pending
submissions; binds terminal events to the submitted policy; and checks the
deterministic expiry and cancellation evidence roots. It rejects duplicate
effects and unordered log ranges and emits a deterministic lifecycle root.
This projection does not verify the external policy authorization behind
accepted, rejected, or cancelled dispositions, prove RPC log completeness,
reconstruct policy state, or certify a checkpoint.

`scripts/network-registry-replay.mjs` reconstructs published definitions,
owner commitments, canonical selections, predecessor/version transitions, and
prospective scope-owner handoffs. It recomputes revision roots from emitted
fields and matches the shared Clojure/Solidity vector. This standalone reducer
does not prove RPC log completeness, verify definition content availability,
reconstruct checkpoint authority transitions, or certify a checkpoint. Its
`replayRoot` identifies only the reducer output and is not an accepted network
state root.

To rebuild after a detected cursor reorg, pass `--rebuild`. The observer first
rechecks the configured RPC identity, moves the old state file to a unique
`.reorg-<timestamp>` archive, then replays from the configured bootstrap anchor.
The archived history is retained for investigation and is not merged into the
replacement. Rebuild is a new collection run, not proof that either history is
complete.

Serve the resulting read-only state locally:

```sh
node scripts/network-observer-api.mjs observer-state.json
curl http://127.0.0.1:8787/head
curl 'http://127.0.0.1:8787/events?fromBlock=1&toBlock=500'
```

The API binds to loopback by default, serves only persisted data, bounds event
queries by the finalized cursor, and labels every head/range `not-established`
for acceptance. Binding it to a public interface is an operator decision and
requires a separately secured transport.

`compareObserverReplicas` in `scripts/compare-observer-replicas.mjs` checks
two or more persisted snapshots against the exact same bootstrap fingerprint,
chain genesis, finalized cursor, and canonical ordered log set. It requires
distinct caller-supplied identities and independence groups, carries optional
source key fingerprints, rejects duplicate fingerprints, and binds all supplied
identity, fingerprint, and group declarations into its deterministic comparison
root (`prf/network-observer-replica-comparison.v2`). This is a comparison
helper for separate observer processes; it does not authenticate those
declarations or upgrade RPC-asserted history to complete history.

## Limits and remaining PRO-233 work

For scanned blocks, recomputed header hashes bind the transaction and receipt
roots to the parent-linked header chain. Recomputed transaction and receipt
tries bind the exact transaction and receipt sets to those roots. This proves
receipt inclusion and log completeness relative to the configured start anchor
and returned headers; the RPC still supplies the headers and finalized head,
and the observer does not verify Ethereum consensus finality or independently
authenticate the canonical chain. It also does not verify the PRF event
manifest, decode ratification events into canonical state, replay policy and
membership from trusted predecessors, coordinate checkpoints, or emit
certified checkpoints.
The pinned PRF Clojure checkpoint verifier and PRO-94 head observation adapter
remain the canonical replay and observation components; they are in a separate
repository and are not vendored or modified here. A fresh second observer must
independently reconstruct the same accepted state, manifest, and checkpoint
roots from public bootstrap before the pilot can claim sync qualification. The
snapshot comparator checks only raw observer cursor and log equality; until
semantic replay, independently trusted source identities, and independent
finality verification are available, observer output remains collection
evidence only and must not be treated as an accepted head.
