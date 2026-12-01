# PRO-227 freeze review snapshot

This directory preserves byte-identical copies of the earlier PRO-227 freeze
files reviewed at root `sha256:36ee46eab1fd314f38ee989a1431f1db99353dbe6987d4460bbb10db8a591c3c`.
The snapshot is committed for traceability. It predates the later checkpoint
schema alignment. The active freeze is in `docs/specs/` at root
`sha256:bc0ef134cf227f5fc99a78cd468b17c4ee3826d9c08996f31bb5daad09181c1d`;
run `pnpm network-freeze:verify` to reproduce that active root and check its
binding to the qualification gate.

Freeze root: `sha256:36ee46eab1fd314f38ee989a1431f1db99353dbe6987d4460bbb10db8a591c3c`

`SHA256SUMS` contains the raw file checksums. To reproduce the freeze root,
parse the matrix JSON, remove only `freezeRoot`, serialize the remaining object
as UTF-8 compact JSON with lexicographically sorted keys, then hash:

`PRF_NETWORK_FOUNDATION_V1_FREEZE_V1\n<spec-sha256>\n<matrix-json>`

The resulting SHA-256 must equal the archived freeze root above. These archive
files are not identical to the current `docs/specs/` files.
