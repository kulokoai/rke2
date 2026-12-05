"""Run on Ubuntu/WSL: python3 -m unittest discover -s tests -p test_image_ingestion_deploy.py -v."""
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest


ROOT = Path(__file__).resolve().parents[1]
LIB = ROOT / "auto/lib/ollama-models.sh"


class ImageIngestionDeployTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.env = dict(
            os.environ, PATH=f"{self.root}:{os.environ['PATH']}",
            TEST_ROOT=str(self.root), OLLAMA_EMBED_MODEL="embed:test",
            OLLAMA_CHAT_MODEL_GENERAL="general:test",
            OLLAMA_CHAT_MODEL_PHI4="phi:test", OLLAMA_CHAT_MODEL_CODE="code:test",
            IMAGE_INGEST_ENABLED="1", IMAGE_VISION_MODEL="vision:test",
            OLLAMA_SKIP_MODEL_PULL="0", MOCK_VERIFY_FAIL="0", MOCK_PULL_FAIL="0",
        )
        self.script("kubectl", """
            printf '%s\\n' "$*" >> "$TEST_ROOT/kubectl.log"
            if [[ "$1" == apply && "$2" == -f ]]; then
              cp "$3" "$TEST_ROOT/job.yaml"
            fi
            if [[ "$*" == *"exec deploy/pre-ingest"* ]]; then
              exit "$MOCK_VERIFY_FAIL"
            fi
        """)
        self.script("ollama", """
            printf '%s\\n' "$*" >> "$TEST_ROOT/ollama.log"
            if [[ "$1" == pull && "$2" == "$IMAGE_VISION_MODEL" ]]; then
              exit "$MOCK_PULL_FAIL"
            fi
        """)

    def script(self, name, body):
        file = self.root / name
        file.write_text("#!/usr/bin/env bash\n" + textwrap.dedent(body))
        file.chmod(0o755)

    def helper(self, command):
        return subprocess.run(
            ["bash", "-c", 'set -euo pipefail; source "$1"; ' + command,
             "test", str(LIB), str(ROOT / "auto")],
            env=self.env, capture_output=True, text=True)

    def rendered_job(self):
        result = self.helper('pull_ollama_models_and_wait "$2"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        manifest = (self.root / "job.yaml").read_text()
        self.assertNotIn("__IMAGE_", manifest)
        self.assertIn(f'value: "{self.env["IMAGE_VISION_MODEL"]}"', manifest)
        return textwrap.dedent(
            manifest.split("            - |\n", 1)[1].split("          env:", 1)[0])

    def test_enabled_pulls_vision_model(self):
        result = subprocess.run(["sh", "-c", self.rendered_job()], env=self.env,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("pull vision:test", (self.root / "ollama.log").read_text())

    def test_disabled_does_not_pull_vision_model(self):
        self.env["IMAGE_INGEST_ENABLED"] = "0"
        result = subprocess.run(["sh", "-c", self.rendered_job()], env=self.env,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = (self.root / "ollama.log").read_text()
        self.assertNotIn("pull vision:test", calls)
        self.assertIn("pull embed:test", calls)

    def test_vision_pull_failure_fails_job(self):
        self.env["MOCK_PULL_FAIL"] = "1"
        result = subprocess.run(["sh", "-c", self.rendered_job()], env=self.env,
                                capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)

    def test_skipped_pull_still_verifies_description(self):
        self.env["OLLAMA_SKIP_MODEL_PULL"] = "1"
        result = self.helper('pull_ollama_models_and_wait "$2"; verify_image_description_ready')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((self.root / "job.yaml").exists())
        calls = (self.root / "kubectl.log").read_text()
        self.assertIn("/v1/describe-image", calls)
        self.assertIn('pix.tobytes("jpeg")', calls)

    def test_unavailable_description_fails_verification(self):
        self.env["MOCK_VERIFY_FAIL"] = "1"
        result = self.helper("verify_image_description_ready")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not operational", result.stdout)

    def test_disabled_skips_verification(self):
        self.env["IMAGE_INGEST_ENABLED"] = "0"
        result = self.helper("verify_image_description_ready")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.root / "kubectl.log").exists())

    def test_deploy_restarts_profiler_and_checks_before_ui(self):
        deploy = (ROOT / "auto/deploy.sh").read_text()
        start = deploy.index('kubectl apply -f "$SCRIPT_DIR/17b-pre-ingest.yaml"')
        restart = deploy.index("rollout restart deployment/pre-ingest", start)
        wait = deploy.index("rollout status deployment/pre-ingest", restart)
        verify = deploy.index("verify_image_description_ready || exit 1", wait)
        self.assertLess(verify, deploy.index('kubectl apply -f "$SCRIPT_DIR/15-rag-ui-deploy.yaml"'))
        self.assertIn('IMAGE_VISION_MODEL="${IMAGE_VISION_MODEL}"', deploy[start:restart])
        self.assertIn('IMAGE_INGEST_ENABLED="${IMAGE_INGEST_ENABLED}"', deploy[start:restart])


if __name__ == "__main__":
    unittest.main()
