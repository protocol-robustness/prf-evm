#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
command -v forge >/dev/null || { echo "forge is required" >&2; exit 2; }
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 2; }

EVIDENCE="evidence/partial-fill-v3-parallel-claims"
mkdir -p "$EVIDENCE"
LOG="$EVIDENCE/qualification.log"
RESULT="$EVIDENCE/qualification-result.json"

PARTIAL_FILL_STAGE=2 forge test --offline \
  --match-path test/PartialFillV3Controlled.t.sol \
  --match-test 'test_(ClaimOrder|CompetingSameEntitlement|FailedTransfer|ReentrantCrossEntitlement|RejectUnauthorizedRecipientSubstitution|RejectUnauthorizedAndPrematureProtectedFinalization)' \
  -vv > "$LOG"

FULL_LOG="$EVIDENCE/full-stage2-qualification.log"
PARTIAL_FILL_STAGE=2 forge test --offline \
  --match-path test/PartialFillV3Controlled.t.sol \
  --match-test 'test_(ExportWitness|ExportRecoveryWitness|Qualification|ClaimOrder|CompetingSameEntitlement|FailedTransfer|ReentrantCrossEntitlement|Reject|Recovery)' \
  -vv > "$FULL_LOG"
grep -q 'Suite result: ok. 23 passed; 0 failed; 0 skipped' "$FULL_LOG"

SOURCE_REVISION="$(git log -1 --format=%H -- test/PartialFillV3Controlled.t.sol)"
SOURCE_SHA256="$(sha256sum test/PartialFillV3Controlled.t.sol | awk '{print $1}')"
python3 scripts/verify-partial-fill-orders.py "$LOG" "$RESULT" \
  --source-revision "$SOURCE_REVISION" \
  --source-sha256 "$SOURCE_SHA256"

python3 - "$EVIDENCE/manifest.json" "$LOG" "$RESULT" "$FULL_LOG" "$SOURCE_REVISION" "$SOURCE_SHA256" <<'PY'
import hashlib, json, pathlib, sys
manifest_path, log_path, result_path, full_log_path, revision, source_hash = sys.argv[1:]
def digest(path):
    return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()
manifest = {
    "schema": "prf-evm.partial-fill-v3-parallel-claims-manifest.v1",
    "sourceRevision": revision,
    "sourceTest": {"path": "test/PartialFillV3Controlled.t.sol", "sha256": source_hash},
    "files": [
        {"path": pathlib.Path(log_path).name, "sha256": digest(log_path)},
        {"path": pathlib.Path(result_path).name, "sha256": digest(result_path)},
        {"path": "accounting-journal.json", "sha256": digest(pathlib.Path(result_path).with_name("accounting-journal.json"))},
        {"path": pathlib.Path(full_log_path).name, "sha256": digest(full_log_path)},
    ],
}
pathlib.Path(manifest_path).write_text(json.dumps(manifest, indent=2) + "\n")
pathlib.Path(manifest_path + ".sha256").write_text(digest(manifest_path) + "  manifest.json\n")
PY

echo "Qualification evidence: $EVIDENCE"
