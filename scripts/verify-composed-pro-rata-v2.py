#!/usr/bin/env python3
"""Read-only cross-checks for the retained composed local-EVM qualification."""

import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "evidence/composed-pro-rata-v2-settlement"
FIXTURES = ROOT / "test/fixtures/partial-fill-v3"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    def unique_keys(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate JSON key: " + key)
            result[key] = value
        return result

    return json.loads(path.read_text(), object_pairs_hook=unique_keys)


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def same_hex(left, right):
    return left.lower().removeprefix("0x") == right.lower().removeprefix("0x")


def marker_objects(log, marker):
    pattern = re.compile(r"^\s*" + re.escape(marker) + r" (\{.*\}|\[.*\])\s*$", re.M)
    return [json.loads(match.group(1)) for match in pattern.finditer(log)]


def git_commit(root, revision):
    require(isinstance(revision, str) and re.fullmatch(r"[0-9a-f]{40}", revision) is not None,
            "Git identity must be a full lowercase commit hash")
    result = subprocess.run(
        ["git", "-C", str(root), "rev-parse", "--verify", revision + "^{commit}"],
        check=False, capture_output=True, text=True)
    require(result.returncode == 0 and result.stdout.strip() == revision,
            "manifest Git commit is unavailable: " + revision)
    return revision


def git_blob_sha256(root, revision, relative_path):
    result = subprocess.run(
        ["git", "-C", str(root), "show", revision + ":" + relative_path],
        check=False, capture_output=True)
    require(result.returncode == 0,
            "manifest path is absent from pinned Git commit: " + relative_path)
    return hashlib.sha256(result.stdout).hexdigest()


def verify_manifest(root=ROOT):
    evidence = root / "evidence/composed-pro-rata-v2-settlement"
    manifest = read_json(evidence / "manifest.json")
    require(manifest.get("schema") == "prf-evm.composed-pro-rata-v2-settlement.v1", "wrong manifest schema")
    sidecar = (evidence / "manifest.sha256").read_text().split()
    require(sidecar == [sha256(evidence / "manifest.json"), "manifest.json"],
            "release manifest digest mismatch")

    source = manifest.get("source", {})
    source_commit = git_commit(root, source.get("baseGitCommit"))
    packet = manifest.get("evidencePacket", {})
    packet_commit = git_commit(root, packet.get("filesGitCommit"))
    ancestor = subprocess.run(
        ["git", "-C", str(root), "merge-base", "--is-ancestor", source_commit, packet_commit],
        check=False)
    require(ancestor.returncode == 0,
            "evidence packet revision must descend from the qualification source revision")

    files = manifest.get("files")
    require(isinstance(files, list) and files, "manifest file set is missing")
    entries = {}
    for item in files:
        require(isinstance(item, dict), "manifest file entry must be an object")
        relative_path = item.get("path")
        digest = item.get("sha256")
        require(isinstance(relative_path, str)
                and relative_path
                and not Path(relative_path).is_absolute()
                and ".." not in Path(relative_path).parts,
                "manifest contains an unsafe file path")
        require(relative_path not in entries, "duplicate manifest file path: " + relative_path)
        require(isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest) is not None,
                "manifest contains an invalid SHA-256 digest: " + relative_path)
        entries[relative_path] = digest

        # The evidence-packet commit binds the exact retained set independently
        # of the current checkout and the qualification's source revision.
        require(git_blob_sha256(root, packet_commit, relative_path) == digest,
                "evidence packet commit hash mismatch: " + relative_path)

        if relative_path.startswith("evidence/") or relative_path.startswith("test/fixtures/"):
            path = root / relative_path
            require(path.is_file(), "missing retained evidence artifact: " + relative_path)
            require(sha256(path) == digest,
                    "retained evidence artifact hash mismatch: " + relative_path)
        else:
            require(git_blob_sha256(root, source_commit, relative_path) == digest,
                    "qualification source hash mismatch: " + relative_path)

    snapshot = source.get("qualificationTestSnapshot", {})
    source_test = snapshot.get("repositoryPath")
    retained_test = snapshot.get("snapshotPath")
    test_digest = snapshot.get("sha256")
    require(snapshot.get("gitCommit") == source_commit,
            "qualification test snapshot commit differs from source revision")
    require(isinstance(source_test, str) and retained_test in entries,
            "qualification test snapshot is not bound by the manifest file set")
    require(test_digest == entries[retained_test],
            "qualification test snapshot digests are inconsistent")
    require(git_blob_sha256(root, source_commit, source_test) == test_digest,
            "qualification test snapshot does not match its pinned source revision")
    return manifest


def main():
    manifest = verify_manifest()
    witness = read_json(EVIDENCE / "source-witness.json")
    clj = read_json(EVIDENCE / "clojure-replay.json")
    rust = read_json(EVIDENCE / "rust-replay.json")
    replay = read_json(FIXTURES / "replay.json")
    proof = read_json(FIXTURES / "proof.json")
    identity_fixture = read_json(FIXTURES / "identity.json")
    config = read_json(FIXTURES / "configuration.json")
    source_manifest = read_json(EVIDENCE / "prf-v3-live-context-manifest.json")
    source_file_refs = {
        "witness.json": EVIDENCE / "source-witness.json",
        "proof.json": FIXTURES / "proof.json",
        "clojure-replay.json": EVIDENCE / "clojure-replay.json",
        "rust-replay.json": EVIDENCE / "rust-replay.json",
        "accounting-journal.json": EVIDENCE / "accounting-journal.json",
        "accounting-states.json": EVIDENCE / "accounting-states.json",
        "transfers.json": EVIDENCE / "transfers.json",
        "reconciliation.json": EVIDENCE / "reconciliation.json",
    }
    for source_name, target in source_file_refs.items():
        source_record = source_manifest["files"][source_name]
        require(sha256(target) == source_record["sha256"], "PRF source-manifest hash mismatch: " + source_name)

    require(clj == rust, "Clojure and Rust replay projections differ")
    require(same_hex(witness["prepared-operation"]["operation-id"], clj["operation-id"]), "operation identity mismatch")
    require(same_hex(config["sourceRoot"], clj["realized-statement-root"]), "source root/replay mismatch")
    require(same_hex(witness["prepared-operation"]["policy-root"], clj["realized-statement-root"]), "proof input is not bound to realized statement root")
    require(same_hex(replay["operation-id"], clj["operation-id"]), "EVM replay operation mismatch")
    require(same_hex(replay["public-values"], clj["public-values"]), "EVM and independent public values differ")
    require(same_hex(proof["public_values"], clj["public-values"]), "proof and independent public values differ")
    require(proof["program_id"] == identity_fixture["program_id"], "program identity mismatch")
    require(same_hex(proof["vkey"], identity_fixture["vkey"]), "VKey mismatch")
    require(same_hex(proof["elf_sha256"], identity_fixture["elf_sha256"]), "ELF identity mismatch")
    require(proof["proof_system"] == "groth16", "expected retained Groth16 proof")
    require(same_hex("0x" + sha256(EVIDENCE / "source-witness.json"), proof["source"]["witness_sha256"]), "raw witness hash mismatch")

    source = witness["realized-statement-input"]
    requested = {key: int(value) for key, value in source["requested"].items()}
    available = int(source["available"])
    claims = source["allocation-context"]["claimants"]
    ordered_ids = [claim["claim-id"] for claim in claims]
    require(sum(requested.values()) == 100 and available == 70, "controlled shortfall inputs are not 100/70")
    require([int(claim["amount"]) for claim in claims] == [requested[key] for key in ordered_ids], "request map and claim source differ")
    total = sum(requested.values())
    allocations = {key: available * requested[key] // total for key in ordered_ids}
    residual = available - sum(allocations.values())
    order = sorted(ordered_ids, key=lambda key: (-(available * requested[key] % total), ordered_ids.index(key)))
    for key in order[:residual]:
        allocations[key] += 1
    expected = {"claim-a": 35, "claim-b": 21, "claim-c": 14}
    require(allocations == expected, "policy reconstruction did not yield 35/21/14")
    ordered = clj["ordered-entitlements"]
    require([(item["claim-id"], int(item["amount"])) for item in ordered] == list(expected.items()), "replay entitlements differ from independent policy reconstruction")
    require(sum(int(item["amount"]) for item in ordered) == 70, "entitlements do not conserve available capital")

    log = (EVIDENCE / "execution.log").read_text()
    require("[PASS] test_QualificationWithdrawsAndClosesExactly()" in log, "composed execution did not pass")
    identity = marker_objects(log, "PARTIAL_FILL_V3_IDENTITY_JSON")
    funding = marker_objects(log, "PARTIAL_FILL_V3_FUNDING_JSON")
    states = marker_objects(log, "PARTIAL_FILL_V3_ACCOUNTING_STATE_JSON")
    terminal = marker_objects(log, "PARTIAL_FILL_V3_TERMINAL_JSON")
    transfers = marker_objects(log, "PARTIAL_FILL_TRANSFERS_JSON")
    summary = marker_objects(log, "PARTIAL_FILL_FINAL_JSON")
    require(len(identity) == len(funding) == len(terminal) == len(transfers) == len(summary) == 1, "missing or duplicate identity/terminal evidence")
    ident, funded_source, end, token_transfers, final = identity[0], funding[0], terminal[0], transfers[0], summary[0]
    require(same_hex(ident["operationId"], clj["operation-id"]), "deployed operation differs from proof input")
    require(same_hex(ident["sourceRoot"], clj["realized-statement-root"]), "deployed source root differs from proof input")
    require(same_hex(ident["preparedOperationRoot"], clj["prepared-operation-root"]), "prepared operation root mismatch")
    require(same_hex(ident["reserveStateCommitment"], clj["reserve-state-commitment"]), "reserve snapshot differs from proof input")
    require(same_hex(ident["reserveCurrentCommitment"], ident["reserveStateCommitment"]), "reserve changed before funding")
    require(ident["programId"] == proof["program_id"] and same_hex(ident["vkey"], proof["vkey"]), "deployed verifier identity mismatch")
    require(same_hex(ident["elfSha256"], proof["elf_sha256"]), "deployed program ELF mismatch")
    require(same_hex(ident["publicValuesSha256"], "0x" + hashlib.sha256(bytes.fromhex(proof["public_values"][2:])).hexdigest()), "public-values hash mismatch")
    require(same_hex(ident["proofSha256"], "0x" + hashlib.sha256(bytes.fromhex(proof["proof"][2:])).hexdigest()), "proof hash mismatch")
    require(same_hex(funded_source["scopedOperationId"], ident["operationId"]), "funding operation differs")
    require(funded_source["reserve"] == ident["reserve"] and funded_source["token"] == ident["token"], "funding contract identity differs")
    require(funded_source["observedTransferAmount"] == 80 and funded_source["availableCapital"] == 70 and funded_source["protectedCapital"] == 10, "funding observation mismatch")
    require([state["stage"] for state in states] == ["opening", "proof_admitted", "funded", "activated", "after_alice_claim", "after_bob_claim", "allocator_closed", "reserve_finalized"], "unexpected state sequence")
    canonical_states = read_json(EVIDENCE / "accounting-states.json")["states"]
    journal = read_json(EVIDENCE / "accounting-journal.json")
    accounting_transfers = read_json(EVIDENCE / "transfers.json")
    reconciliation = read_json(EVIDENCE / "reconciliation.json")
    require(len(canonical_states) == len(states) == len(journal["records"]) == 8, "canonical projection state count mismatch")
    require([item["observation"] for item in canonical_states] == states, "canonical PRF projections differ from composed EVM observations")
    require(all(same_hex(record["operation_id"], ident["operationId"]) for record in journal["records"]), "journal operation splicing detected")
    require(len(accounting_transfers) == len(token_transfers) == len(journal["transfers"]) == 5, "transfer projection count mismatch")
    require([item["observed_transfer"] for item in journal["transfers"]] == accounting_transfers, "journal transfer projection mismatch")
    require(reconciliation["requests"]["holds"] is True and reconciliation["sourceCapital"]["holds"] is True and reconciliation["claimSettlement"]["holds"] is True, "PRF reconciliation does not pass")
    require(reconciliation["restrictedCapitalSettlement"]["holds"] is True and reconciliation["terminalCustody"]["holds"] is True, "terminal PRF reconciliation does not pass")
    for state in states:
        custody = sum(state[key] for key in ("reserveBalance", "allocatorBalance", "aliceBalance", "bobBalance", "carolBalance"))
        require(custody == 80, "custody does not conserve 80 at " + state["stage"])
        if state["stage"] in ("activated", "after_alice_claim", "after_bob_claim", "allocator_closed", "reserve_finalized"):
            require(state["claimedAmount"] + state["outstandingLiability"] == 70, "liability does not reconcile at " + state["stage"])
    require(states[3]["outstandingLiability"] == 70 and states[4]["outstandingLiability"] == 35 and states[5]["outstandingLiability"] == 14, "intermediate liabilities not observed")
    require(end["operationState"] == "Closed" and end["ratificationState"] == "Finalized" and end["outstandingLiability"] == 0 and end["reserveFinalized"] is True, "supported terminal state not observed")
    require([(item["to"].lower(), item["amount"]) for item in token_transfers[1:4]] == [("0x1111111111111111111111111111111111111111", 35), ("0x2222222222222222222222222222222222222222", 21), ("0x3333333333333333333333333333333333333333", 14)], "recipient transfers differ from committed claims")
    require(token_transfers[0]["amount"] == 70 and token_transfers[4]["amount"] == 10 and token_transfers[4]["to"].lower() == "0x3333333333333333333333333333333333333333", "funding or restricted refund transfer mismatch")
    require(final["requested"] == 100 and final["allocated"] == 70 and final["funded"] == 70 and final["remainingFundedLiability"] == 0, "final reconciliation mismatch")

    negative_log = (EVIDENCE / "adversarial-tests.log").read_text()
    matches = re.findall(r"\[PASS\] (test_[A-Za-z0-9_]+)\(\)", negative_log)
    recovery_passed = "test_RecoveryWithFreshV3Proof" in matches
    negative_tests = [name for name in matches if name != "test_RecoveryWithFreshV3Proof"]
    require("Suite result: ok. 11 passed; 0 failed" in negative_log and len(matches) == 11 and recovery_passed, "adversarial and stale-assurance recovery suite did not pass")
    full_stage2_log = (EVIDENCE / "full-stage2-qualification.log").read_text()
    stage2_matches = re.findall(r"\[PASS\] (test_[A-Za-z0-9_]+)\(\)", full_stage2_log)
    require("Suite result: ok. 14 passed; 0 failed" in full_stage2_log and len(stage2_matches) == 14, "full stage-2 qualification did not pass 14 tests")
    result = {
        "status": "PASS",
        "manifestSchema": manifest["schema"],
        "operationId": ident["operationId"],
        "sourceRoot": ident["sourceRoot"],
        "preparedOperationRoot": ident["preparedOperationRoot"],
        "reserveStateCommitment": ident["reserveStateCommitment"],
        "inputs": {"requested": 100, "available": 70, "unmet": 30},
        "calculatedAllocations": allocations,
        "localObservedWithdrawals": [35, 21, 14],
        "intermediateLiabilities": [70, 35, 14],
        "stateProjections": canonical_states,
        "transferObservations": accounting_transfers,
        "reconciliation": reconciliation,
        "deployedContractIdentities": {name: {"address": ident[name], "codeHash": ident.get(name + "CodeHash")} for name in ("token", "reserve", "allocator", "preparedController", "assurance", "ratification", "admission", "registry", "adapter", "verifier")},
        "terminal": "allocator Closed; reserve finalized; protected 10 refunded to recorded Carol address",
        "negativeTestsPassed": negative_tests,
        "freshProofRecoveryTestPassed": recovery_passed,
        "fullStage2QualificationPassed": True,
        "evidenceClasses": ["independently reproduced calculation", "cryptographically verified SP1 Groth16 proof", "locally observed Foundry contract/token state and transfer logs"],
        "limitations": ["local chain 31337 only", "Foundry call-boundary observations are not separately mined transaction receipts", "fixture-appointed source and reserve authorities are not external authentication"]
    }
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"status": "FAIL", "error": str(exc)}, indent=2), file=sys.stderr)
        sys.exit(1)
