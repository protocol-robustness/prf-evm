# PRF artifact retrieval receipt v1

`prf/artifact-retrieval-receipt.v1` records one client's retrieval observation.
It does not assert continuous or permanent availability and it does not provide
slashing evidence.

The initial EVM pilot helper supports raw and DAG-PB CIDv1 blocks: CIDv1
base32, raw codec (`0x55`) or dag-pb codec (`0x70`), and sha2-256 multihash.
For this profile, `artifactRoot` is
the canonical `sha256:<lowercase hex>` root and `byteDigest` is its bare
lowercase hex digest of the exact retrieved block bytes; `byteLength` is their
byte count. The verifier independently checks
all four values (root, CID multihash, digest, and length), and rejects
non-canonical overlong CID varints. The helper checks exact block bytes; it
does not flatten or reconstruct UnixFS file contents. Recursive closure is
checked separately by the CAR verifier.

The separate `scripts/artifact-car.mjs` command verifies a CARv1 archive for
the manifest's raw or DAG-PB root blocks and their reachable closure:

```sh
node scripts/artifact-car.mjs manifest.json trusted-bootstrap.json archive.car
```

It first checks that the manifest is pinned by the supplied trusted bootstrap,
then requires an exact root set, validates every block CID, traverses raw and
DAG-PB links, and rejects missing or unreachable blocks. Unsupported linked
codecs fail closed. DAG-PB traversal proves block closure, not UnixFS file
reconstruction.

Run the client from a host that is not the artifact origin. Give it the pinned
manifest and one descriptor per independently administered IPFS API:

```sh
node scripts/artifact-retrieval-receipt.mjs \
  manifest.json retrieval-receipts.json \
  https://node-a.example,operator-a,key-fingerprint-a \
  https://node-b.example,operator-b,key-fingerprint-b
```

The helper calls each node's Kubo `/api/v0/block/get` endpoint once per artifact,
records an independent nonce and retrieval time, and writes receipts with
exclusive-create semantics. Receipt construction requires a canonical
`sha256:` root or bare lowercase SHA-256 digest, supported CID, nonnegative safe
byte length, nonempty identity/key labels, a 32-byte lowercase-hex nonce, a
canonical UTC timestamp, and status zero or a valid HTTP status. The command
exits nonzero if any retrieval is
missing or fails byte/CID verification. Do not expose unauthenticated Kubo APIs
to the public internet; place them behind operator-controlled authenticated
access. Node identity and key fingerprint are supplied by the operator and are
not cryptographically authenticated by this helper. Receipts are observations,
not node-signed attestations.

## Current pilot evidence status

No IPFS Cluster endpoint, two-host operator inventory, retention configuration,
or independent-host retrieval evidence is present in this repository. No
fresh-client/origin-offline, corrupt-block, or missing-block test has been run
against deployed nodes. The helper's unit checks establish local block-byte
and CAR-closure verification behavior only. PRO-231 therefore remains incomplete until an
operator deploys at least two independently administered storage nodes, pins
the complete manifest/DAG closure for the stated 90-day pilot retention window,
and records fresh-client retrieval and negative-test receipts. No permanent
availability claim is made.
