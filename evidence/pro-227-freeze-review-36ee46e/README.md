# PRO-227 freeze review snapshot

This directory preserves byte-identical copies of the PRO-227 freeze files for
review. The files are not committed because this environment cannot write to
`.git/objects`. The Linear document path was rejected by automatic approval,
so this snapshot remains local to the workspace until a commit or other
reviewer-accessible handoff is available.

Freeze root: `sha256:36ee46eab1fd314f38ee989a1431f1db99353dbe6987d4460bbb10db8a591c3c`

`SHA256SUMS` contains the raw file checksums. To reproduce the freeze root,
parse the matrix JSON, remove only `freezeRoot`, serialize the remaining object
as UTF-8 compact JSON with lexicographically sorted keys, then hash:

`PRF_NETWORK_FOUNDATION_V1_FREEZE_V1\n<spec-sha256>\n<matrix-json>`

The resulting SHA-256 must equal the freeze root above. The corresponding
working-tree paths are `docs/specs/PRF_NETWORK_FOUNDATION_V1.md` and
`docs/specs/PRF_NETWORK_FOUNDATION_V1_MATRIX.json`.
