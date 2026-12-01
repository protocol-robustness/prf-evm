# PRF artifact manifest v1

Status: implementation draft; not independently reviewed or deployed.

`prf/artifact-manifest.v1` contains a complete, non-empty `artifacts` array and
a `manifestRoot`. Each entry has exactly these fields:

```json
{
  "artifactRoot": "sha256:<lowercase digest>",
  "cid": "<CIDv1 base32 raw or dag-pb block CID>",
  "byteLength": 123,
  "byteDigest": "<lowercase SHA-256 digest>"
}
```

The artifact root is `sha256:` followed by the digest of the exact root block
bytes. The CID must be CIDv1/base32 with raw (`0x55`) or dag-pb (`0x70`) codec
and a sha2-256 multihash of those same bytes. Entries are unique by
`artifactRoot`. Canonical entries
are ordered lexicographically by that root; their keys are encoded in
lexicographic JSON key order. Extra entry and manifest fields are rejected.

The manifest root is:

```text
"sha256:" || lowercase-hex(SHA256(UTF8("prf.artifact-manifest.v1\n") || canonical-json({
  schema: "prf/artifact-manifest.v1",
  artifacts: canonical-sorted-artifacts
})))
```

The verified network bootstrap pins this value in `artifactManifestRoot`.
`computeNetworkBootstrapRoot` hashes the exact canonical JSON projection of
the full bootstrap. `bindArtifactManifestVerifier` asks a caller-supplied
loader for the bootstrap at that root, checks the returned bytes' canonical
root, then verifies that the bootstrap pins the computed manifest root. The
loader must resolve from an independently trusted source. The helper does not
authenticate bootstrap distribution or operator identity.

The manifest pins DAG roots. The separate `scripts/artifact-car.mjs` verifier
accepts a CARv1 archive whose roots are exactly those manifest CIDs, verifies
root bytes against the manifest, checks every block against its CID digest, and
traverses raw and dag-pb links to require the complete reachable closure with no
unreferenced blocks. Unsupported linked codecs and malformed DAG-PB blocks fail
closed. It first checks that the supplied manifest is pinned by the supplied
trusted bootstrap. Run it with:

```sh
node scripts/artifact-car.mjs manifest.json trusted-bootstrap.json archive.car
```

The bootstrap file must come from an independently trusted source; the command
checks the manifest binding but does not authenticate bootstrap distribution.
The check rejects missing, duplicate, unreferenced, or corrupt blocks. DAG-PB
links are traversed as CIDs; UnixFS file semantics are not decoded or
reconstructed. A successful manifest or CAR check does not prove replication,
retrieval, retention, or continuous availability.
