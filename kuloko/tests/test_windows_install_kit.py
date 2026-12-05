"""Run on Ubuntu/WSL: python3 -m unittest discover -s tests -p test_windows_install_kit.py -v."""

import base64
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


LIB = Path(__file__).resolve().parents[1] / "auto/lib/vscode-artifacts.sh"


class WindowsInstallKitTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for directory in ("auto", "scripts", "bin", "release/vscode/gbox2-mcp/dist",
                          "release/vscode/gbox2-mcp/node_modules"):
            (self.root / directory).mkdir(parents=True, exist_ok=True)
        self.kit = self.root / "release/vscode"
        for name in ("gbox2-vscode.vsix", "gbox2-mcp/dist/index.js", "gbox2-mcp/package.json"):
            (self.kit / name).write_text("fixture")
        (self.root / "scripts/windows-trust-rag-tls.ps1").write_text("# trust helper")
        # Existing secrets expose only their name/public field, never their key.
        kubectl = self.root / "bin/kubectl"
        kubectl.write_text(
            "#!/usr/bin/env bash\n"
            "printf '%s\\n' \"$*\" >> \"$TEST_ROOT/kubectl.log\"\n"
            "if [[ \"$*\" == '-n rag get secret rag-tls --ignore-not-found -o name' ]]; then\n"
            "  [[ \"${MOCK_LOOKUP_FAIL:-0}\" == 0 ]] || exit 1\n"
            "  [[ \"${MOCK_MISSING:-0}\" == 1 && ! -f \"$TEST_ROOT/created.crt\" ]] || printf 'secret/rag-tls'\n"
            "  exit 0\n"
            "fi\n"
            "if [[ \"$*\" == '-n rag delete secret rag-tls' ]]; then\n"
            "  exit 0\n"
            "fi\n"
            "if [[ \"$*\" == '-n rag create secret tls rag-tls '* ]]; then\n"
            "  [[ \"${MOCK_CREATE_FAIL:-0}\" == 0 ]] || exit 1\n"
            "  [[ \"$7\" == --cert=* && \"$8\" == --key=* ]] || exit 90\n"
            "  [[ -s \"${8#--key=}\" ]] || exit 91\n"
            "  cp \"${7#--cert=}\" \"$TEST_ROOT/created.crt\"\n"
            "  exit 0\n"
            "fi\n"
            "[[ \"$*\" == '-n rag get secret rag-tls -o jsonpath={.data.tls\\.crt}' ]] || exit 90\n"
            "[[ \"${MOCK_FAIL:-0}\" == 0 ]] || exit 1\n"
            "if [[ -f \"$TEST_ROOT/created.crt\" ]]; then\n"
            "  base64 < \"$TEST_ROOT/created.crt\"; exit 0\n"
            "fi\n"
            "printf '%s' \"$MOCK_CERT\"\n"
        )
        kubectl.chmod(0o755)
        hostname = self.root / "bin/hostname"
        hostname.write_text("#!/usr/bin/env bash\nprintf '192.168.40.151 10.0.0.1\\n'\n")
        hostname.chmod(0o755)
        self.env = dict(os.environ, TEST_ROOT=str(self.root),
                        PATH=f"{self.root / 'bin'}:{os.environ['PATH']}",
                        MOCK_CERT="", MOCK_FAIL="0", MOCK_MISSING="0",
                        MOCK_LOOKUP_FAIL="0", MOCK_CREATE_FAIL="0",
                        GBOX_WINDOWS_HOST_IP="192.168.40.1")

    def certificate(self, hostname="query.rag.local", expired=False):
        cert = self.root / "fixture.crt"
        key = self.root / "fixture.key"
        # Force CA:FALSE. A machine openssl.cnf with x509_extensions=v3_ca would
        # otherwise mint a CA, which is not the legacy server cert deploy replaces.
        config = self.root / "fixture.cnf"
        config.write_text(
            "[req]\n"
            "distinguished_name=dn\n"
            "prompt=no\n"
            "[dn]\n"
            f"CN={hostname}\n"
            "[ext]\n"
            "basicConstraints=critical,CA:FALSE\n"
            "keyUsage=critical,digitalSignature,keyEncipherment\n"
            "extendedKeyUsage=serverAuth\n"
            f"subjectAltName=DNS:{hostname}\n"
        )
        args = ["openssl", "req", "-new", "-newkey", "rsa:2048", "-nodes",
                "-keyout", str(key), "-config", str(config)]
        if expired:
            csr = self.root / "fixture.csr"
            subprocess.run(args + ["-out", str(csr)], check=True, capture_output=True)
            subprocess.run(
                ["openssl", "x509", "-req", "-in", str(csr), "-signkey", str(key),
                 "-days", "-1", "-out", str(cert)], check=True, capture_output=True)
        else:
            subprocess.run(
                args + ["-x509", "-days", "2", "-extensions", "ext", "-out", str(cert)],
                check=True, capture_output=True)
        self.env["MOCK_CERT"] = base64.b64encode(cert.read_bytes()).decode()
        return cert.read_bytes()

    def run_helper(self, command):
        return subprocess.run(
            ["bash", "-c", 'set -euo pipefail; source "$1"; ' + command,
             "test", str(LIB), str(self.root)],
            env=self.env, capture_output=True, text=True)

    def assert_export_rejected(self):
        previous = self.root / "auto/tls.crt"
        previous.write_text("previous certificate")
        result = self.run_helper('export_windows_tls_certificate "$2"')
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(previous.read_text(), "previous certificate")
        self.assertEqual(list((self.root / "auto").glob(".windows-tls.*")), [])

    def test_valid_export_and_complete_kit(self):
        cert = self.certificate()
        result = self.run_helper(
            'export_windows_tls_certificate "$2"; package_windows_install_kit "$2"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.root / "auto/tls.crt").read_bytes(), cert)
        self.assertEqual((self.kit / "tls.crt").read_bytes(), cert)
        self.assertEqual((self.kit / "SETUP-NOTES.txt").read_text(),
                         "192.168.40.1  query.rag.local\n\nhttps://query.rag.local:7443\n")
        self.assertEqual((self.kit / "windows-trust-rag-tls.ps1").read_text(), "# trust helper")
        self.assertEqual(list(self.kit.rglob("*.key")), [])
        self.assertEqual(len((self.root / "kubectl.log").read_text().splitlines()), 1)

    def test_wrong_hostname(self):
        self.certificate(hostname="other.rag.local")
        self.assert_export_rejected()

    def test_first_run_creates_tls_and_is_idempotent(self):
        self.env["MOCK_MISSING"] = "1"
        result = self.run_helper(
            'ensure_appliance_tls "$2"; package_windows_install_kit "$2"; '
            'ensure_appliance_tls "$2"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        trust = self.root / "auto/tls.crt"
        leaf = self.root / "created.crt"
        self.assertEqual((self.kit / "tls.crt").read_bytes(), trust.read_bytes())
        constraints = subprocess.check_output(
            ["openssl", "x509", "-in", str(trust), "-noout", "-ext", "basicConstraints"])
        self.assertIn(b"CA:TRUE", constraints)
        leaf_constraints = subprocess.check_output(
            ["openssl", "x509", "-in", str(leaf), "-noout", "-ext", "basicConstraints"])
        self.assertIn(b"CA:FALSE", leaf_constraints)
        for host in ("query", "nodered", "qdrant", "ollama", "docling", "files"):
            subprocess.run(
                ["openssl", "verify", "-trusted", str(trust),
                 "-partial_chain", "-purpose", "sslserver",
                 "-verify_hostname", f"{host}.rag.local", str(leaf)],
                check=True, capture_output=True)
        calls = (self.root / "kubectl.log").read_text().splitlines()
        self.assertEqual(sum("create secret" in call for call in calls), 1)
        self.assertEqual(list((self.root / "auto").glob(".appliance-tls.*")), [])
        self.assertEqual(list(self.root.rglob("*.key")), [])

    def test_existing_ca_chain_is_exported_without_rotation(self):
        issued = self.root / "issued"
        subprocess.run(
            ["bash", "-c",
             'set -euo pipefail; source "$1"; _generate_appliance_cert "$2"',
             "test", str(LIB), str(issued)],
            check=True, capture_output=True, text=True)
        chain = (issued / "server.crt").read_bytes()
        ca = (issued / "ca.crt").read_bytes()
        self.env["MOCK_CERT"] = base64.b64encode(chain).decode()
        result = self.run_helper('ensure_appliance_tls "$2"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        log = (self.root / "kubectl.log").read_text()
        self.assertNotIn("create secret", log)
        self.assertNotIn("delete secret", log)
        self.assertEqual((self.root / "auto/tls.crt").read_bytes(), ca)

    def test_leaf_signed_by_missing_ca_is_replaced(self):
        """A server leaf whose issuer cert is not in the secret gets a new CA."""
        ca_key = self.root / "issuer.key"
        ca_crt = self.root / "issuer.crt"
        leaf_key = self.root / "leaf.key"
        leaf_csr = self.root / "leaf.csr"
        leaf_crt = self.root / "leaf.crt"
        ext = self.root / "leaf.ext"
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
             "-keyout", str(ca_key), "-out", str(ca_crt), "-subj", "/CN=Kuloko QA CA",
             "-addext", "basicConstraints=critical,CA:TRUE"],
            check=True, capture_output=True)
        subprocess.run(
            ["openssl", "req", "-newkey", "rsa:2048", "-nodes", "-keyout", str(leaf_key),
             "-out", str(leaf_csr), "-subj", "/CN=query.rag.local"],
            check=True, capture_output=True)
        ext.write_text(
            "basicConstraints=critical,CA:FALSE\n"
            "keyUsage=critical,digitalSignature,keyEncipherment\n"
            "extendedKeyUsage=serverAuth\n"
            "subjectAltName=DNS:query.rag.local\n"
        )
        subprocess.run(
            ["openssl", "x509", "-req", "-in", str(leaf_csr), "-CA", str(ca_crt),
             "-CAkey", str(ca_key), "-CAcreateserial", "-days", "2",
             "-extfile", str(ext), "-out", str(leaf_crt)],
            check=True, capture_output=True)
        self.env["MOCK_CERT"] = base64.b64encode(leaf_crt.read_bytes()).decode()
        result = self.run_helper('ensure_appliance_tls "$2"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        log = (self.root / "kubectl.log").read_text()
        self.assertEqual(sum("delete secret" in line for line in log.splitlines()), 1)
        self.assertEqual(sum("create secret" in line for line in log.splitlines()), 1)
        self.assertIn(
            b"CA:TRUE",
            subprocess.check_output(
                ["openssl", "x509", "-in", str(self.root / "auto/tls.crt"),
                 "-noout", "-ext", "basicConstraints"]))

    def test_legacy_self_signed_secret_is_replaced_with_ca(self):
        self.certificate()
        result = self.run_helper('ensure_appliance_tls "$2"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        log = (self.root / "kubectl.log").read_text()
        self.assertEqual(sum("delete secret" in line for line in log.splitlines()), 1)
        self.assertEqual(sum("create secret" in line for line in log.splitlines()), 1)
        trust = self.root / "auto/tls.crt"
        self.assertIn(
            b"CA:TRUE",
            subprocess.check_output(
                ["openssl", "x509", "-in", str(trust), "-noout", "-ext", "basicConstraints"]))
        subprocess.run(
            ["openssl", "verify", "-trusted", str(trust), "-partial_chain",
             "-purpose", "sslserver", "-verify_hostname", "query.rag.local",
             str(self.root / "created.crt")],
            check=True, capture_output=True)

    def test_lookup_failure_does_not_create_secret(self):
        self.env["MOCK_LOOKUP_FAIL"] = "1"
        result = self.run_helper('ensure_appliance_tls "$2"')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("create secret", (self.root / "kubectl.log").read_text())
        self.assertFalse((self.root / "auto/tls.crt").exists())

    def test_secret_create_failure_removes_private_key(self):
        self.env.update(MOCK_MISSING="1", MOCK_CREATE_FAIL="1")
        result = self.run_helper('ensure_appliance_tls "$2"')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list((self.root / "auto").glob(".appliance-tls.*")), [])
        self.assertEqual(list(self.root.rglob("*.key")), [])
        self.assertFalse((self.root / "auto/tls.crt").exists())

    def test_invalid_existing_secret_is_not_rotated(self):
        self.certificate(hostname="other.rag.local")
        result = self.run_helper('ensure_appliance_tls "$2"')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("create secret", (self.root / "kubectl.log").read_text())
        self.assertFalse((self.root / "auto/tls.crt").exists())

    def test_expired_certificate(self):
        self.certificate(expired=True)
        self.assert_export_rejected()

    def test_malformed_certificate(self):
        self.env["MOCK_CERT"] = base64.b64encode(b"not a certificate").decode()
        self.assert_export_rejected()

    def test_empty_public_field(self):
        self.assert_export_rejected()

    def test_missing_secret(self):
        self.env["MOCK_FAIL"] = "1"
        self.assert_export_rejected()

    def test_invalid_base64(self):
        self.env["MOCK_CERT"] = "!!!"
        self.assert_export_rejected()

    def test_not_yet_valid_certificate(self):
        self.certificate()
        # Keep verification real, but evaluate validity before certificate issuance.
        openssl = self.root / "bin/openssl"
        openssl.write_text(
            "#!/usr/bin/env bash\n"
            "if [[ \"$1\" == verify ]]; then\n"
            "  shift; exec /usr/bin/openssl verify -attime 1 \"$@\"\n"
            "fi\n"
            "exec /usr/bin/openssl \"$@\"\n"
        )
        openssl.chmod(0o755)
        self.assert_export_rejected()

    def test_appliance_ip_fallback(self):
        self.certificate()
        self.env["GBOX_WINDOWS_HOST_IP"] = ""
        result = self.run_helper(
            'export_windows_tls_certificate "$2"; package_windows_install_kit "$2"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.kit / "SETUP-NOTES.txt").read_text().startswith("192.168.40.151 "))
        self.assertIn("router", result.stdout)

    def test_incomplete_artifacts_rejected(self):
        (self.root / "auto/tls.crt").write_text("fixture")
        (self.kit / "gbox2-mcp/dist/index.js").unlink()
        result = self.run_helper('package_windows_install_kit "$2"')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.kit / "SETUP-NOTES.txt").exists())

    def test_invalid_ip_rejected(self):
        self.env["GBOX_WINDOWS_HOST_IP"] = "192.168.40.1\nunexpected-host"
        result = self.run_helper('package_windows_install_kit "$2"')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.kit / "SETUP-NOTES.txt").exists())


if __name__ == "__main__":
    unittest.main()
