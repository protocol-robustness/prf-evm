"""Unit tests for source/evidence provenance checks in the retained fixture validator."""

import hashlib
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("verify-composed-pro-rata-v2.py")
SPEC = importlib.util.spec_from_file_location("verify_composed_pro_rata_v2", SCRIPT)
VERIFY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFY)


def digest(data):
    return hashlib.sha256(data).hexdigest()


class ManifestProvenanceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Fixture Test")
        self.git("config", "user.email", "fixture@example.invalid")
        self.write("src/Reserve.sol", b"qualified reserve\n")
        self.write("scripts/verify.py", b"qualified verifier\n")
        self.write("test/PartialFill.t.sol", b"qualification test\n")
        self.write("test/fixtures/input.json", b'{"input": 1}\n')
        base = self.commit("qualification source")

        self.write("evidence/composed-pro-rata-v2-settlement/source/test/PartialFill.t.sol",
                   b"qualification test\n")
        self.write("evidence/composed-pro-rata-v2-settlement/record.json",
                   b'{"result": "pass"}\n')
        paths = [
            "src/Reserve.sol",
            "scripts/verify.py",
            "test/fixtures/input.json",
            "evidence/composed-pro-rata-v2-settlement/source/test/PartialFill.t.sol",
            "evidence/composed-pro-rata-v2-settlement/record.json",
        ]
        files = [{"path": path, "sha256": digest((self.root / path).read_bytes())}
                 for path in paths]
        packet = self.commit("retained evidence packet")
        self.evidence = self.root / "evidence/composed-pro-rata-v2-settlement"
        self.manifest = {
            "schema": "prf-evm.composed-pro-rata-v2-settlement.v1",
            "source": {
                "baseGitCommit": base,
                "qualificationTestSnapshot": {
                    "repositoryPath": "test/PartialFill.t.sol",
                    "snapshotPath": "evidence/composed-pro-rata-v2-settlement/source/test/PartialFill.t.sol",
                    "gitCommit": base,
                    "sha256": digest(b"qualification test\n"),
                },
            },
            "evidencePacket": {"filesGitCommit": packet},
            "files": files,
        }
        self.save_manifest()

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args],
                                       stderr=subprocess.DEVNULL).decode().strip()

    def write(self, relative, content):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def save_manifest(self):
        raw = json.dumps(self.manifest, indent=2).encode() + b"\n"
        (self.evidence / "manifest.json").write_bytes(raw)
        (self.evidence / "manifest.sha256").write_text(
            digest(raw) + "  manifest.json\n")

    def test_source_drift_is_allowed_but_retained_evidence_tampering_fails(self):
        self.write("src/Reserve.sol", b"later reserve implementation\n")
        self.assertEqual(self.manifest, VERIFY.verify_manifest(self.root))

        self.write("evidence/composed-pro-rata-v2-settlement/record.json",
                   b'{"result": "changed"}\n')
        with self.assertRaisesRegex(ValueError, "retained evidence artifact hash mismatch"):
            VERIFY.verify_manifest(self.root)

    def test_test_snapshot_must_match_source_commit_and_retained_copy(self):
        self.manifest["source"]["qualificationTestSnapshot"]["sha256"] = "0" * 64
        self.save_manifest()
        with self.assertRaisesRegex(ValueError, "snapshot digests are inconsistent"):
            VERIFY.verify_manifest(self.root)

    def test_duplicate_manifest_file_paths_are_rejected(self):
        self.manifest["files"].append(dict(self.manifest["files"][0]))
        self.save_manifest()
        with self.assertRaisesRegex(ValueError, "duplicate manifest file path"):
            VERIFY.verify_manifest(self.root)

    def test_duplicate_json_keys_are_rejected(self):
        path = self.root / "duplicate.json"
        path.write_text('{"schema": 1, "schema": 2}')
        with self.assertRaisesRegex(ValueError, "duplicate JSON key"):
            VERIFY.read_json(path)


if __name__ == "__main__":
    unittest.main()
