"""Run on Ubuntu/WSL; all Kubernetes calls are mocked, no cluster is contacted."""

import os
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIB = ROOT / "auto/lib/kuloko-control-plane.sh"


class PostgresSecretDeployTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.manifest = self.root / "02-secrets.yaml"
        self.log = self.root / "calls.log"
        self.env = dict(
            os.environ,
            PATH=f"{self.root}:{os.environ['PATH']}",
            MOCK_LOG=str(self.log),
            MOCK_STATE="rag-secrets:ready",
            MOCK_GET_EXIT="0",
            MOCK_APPLY_EXIT="0",
            RAG_DATA_ROOT=str(self.root),
        )
        mock = self.root / "kubectl"
        mock.write_text(
            "#!/usr/bin/env bash\n" + textwrap.dedent("""
                printf '%s\\n' "$*" >> "$MOCK_LOG"
                if [[ "$1" == apply || "$3" == apply ]]; then
                  exit "$MOCK_APPLY_EXIT"
                fi
                if [[ "$1" == create || "$3" == create ]]; then
                  exit 0
                fi
                if [[ "$3" == get && "$4" == secret && "$5" == rag-secrets ]]; then
                  printf '%s' "$MOCK_STATE"
                  exit "$MOCK_GET_EXIT"
                fi
                exit 99
            """),
            encoding="utf-8",
        )
        mock.chmod(0o755)

    def run_helper(self):
        return subprocess.run(
            ["bash", "-c", 'source "$1"; rag_ensure_postgres_secret "$2"',
             "test", str(LIB), str(self.manifest)],
            env=self.env, capture_output=True, text=True, check=False,
        )

    def calls(self):
        return self.log.read_text(encoding="utf-8").splitlines()

    def test_missing_file_reuses_complete_existing_secret(self):
        result = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(len(self.calls()), 1)
        self.assertIn("get secret rag-secrets --ignore-not-found", self.calls()[0])
        self.assertNotIn("apply", self.calls()[0])
        self.assertFalse(self.manifest.exists())

    def test_missing_secret_on_empty_datadir_creates_secret(self):
        self.env["MOCK_STATE"] = ""
        result = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("created for a new Postgres database", result.stdout)
        self.assertIn("Password was not printed", result.stdout)
        joined = "\n".join(self.calls())
        self.assertIn("create secret generic rag-secrets", joined)
        self.assertIn("POSTGRES_USER=kuloko", joined)
        self.assertIn("POSTGRES_DB=rag", joined)
        self.assertNotIn("POSTGRES_PASSWORD", result.stdout)
        self.assertFalse(self.manifest.exists())

    def test_missing_secret_with_existing_data_does_not_create(self):
        self.env["MOCK_STATE"] = ""
        data = self.root / "postgres"
        data.mkdir()
        (data / "PG_VERSION").write_text("16\n", encoding="utf-8")
        result = self.run_helper()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Postgres data already exists", result.stdout)
        self.assertIn("nothing was generated", result.stdout)
        self.assertNotIn("create secret", "\n".join(self.calls()))

    def test_incomplete_existing_secret_is_not_modified(self):
        self.env["MOCK_STATE"] = "rag-secrets:incomplete"
        result = self.run_helper()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Existing values were not changed", result.stdout)
        self.assertNotIn("create secret", "\n".join(self.calls()))

    def test_kubernetes_access_failure_is_not_treated_as_a_missing_secret(self):
        self.env["MOCK_GET_EXIT"] = "1"
        result = self.run_helper()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Check Kubernetes access", result.stdout)
        self.assertNotIn("first-time setup", result.stdout)
        self.assertEqual(len(self.calls()), 1)

    def test_explicit_manifest_is_applied_then_validated(self):
        # No credentials are needed; the mock does not read the manifest.
        self.manifest.write_text("# fixture only\n", encoding="utf-8")
        result = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(len(self.calls()), 2)
        self.assertIn(f"apply -f {self.manifest}", self.calls()[0])
        self.assertIn("get secret rag-secrets", self.calls()[1])

    def test_apply_failure_stops_before_secret_check(self):
        self.manifest.write_text("# fixture only\n", encoding="utf-8")
        self.env["MOCK_APPLY_EXIT"] = "1"
        result = self.run_helper()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(self.calls()), 1)
        self.assertIn("apply -f", self.calls()[0])

    def test_empty_template_is_not_accepted_after_apply(self):
        self.manifest.write_text("# fixture only\n", encoding="utf-8")
        self.env["MOCK_STATE"] = "rag-secrets:incomplete"
        self.assertNotEqual(self.run_helper().returncode, 0)
        self.assertEqual(len(self.calls()), 2)

    def test_deploy_calls_guard_instead_of_unconditional_apply(self):
        deploy = (ROOT / "auto/deploy.sh").read_text(encoding="utf-8")
        self.assertIn('rag_ensure_postgres_secret "$SCRIPT_DIR/02-secrets.yaml"', deploy)
        self.assertNotIn('kubectl apply -f "$SCRIPT_DIR/02-secrets.yaml"', deploy)


if __name__ == "__main__":
    unittest.main()
