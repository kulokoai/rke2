"""Run the sidecar on a file and show what Docling produced. Developer tool.

CONFIDENTIAL. Patent application in preparation.

    python tools\\extract.py "C:\\path\\to\\document.pdf"
    python tools\\extract.py "C:\\docs\\*.pdf" --out C:\\temp\\extractions
    python tools\\extract.py doc.pdf --json

WHY THIS IS A SCRIPT AND NOT A FEATURE
--------------------------------------
The desktop app deliberately provides no viewer for extraction output
(constraint 2, FR-T6). That is not an oversight to work around: a viewer is
how classified extraction text reaches a screen, a screenshot, a support
ticket, or a shoulder. The product's whole claim is that the text exists only
in memory between the parser and the upload.

So inspection lives in the two places that legitimately hold the content:

  * **the appliance** — which is where it is going anyway. Start the mock with
    KPREP_CAPTURE_DIR set and it writes every package it receives, including
    a readable rendering. That is the end-to-end truth: what actually arrived.

  * **this script** — which drives the same sidecar, with the same profile, on
    one file. Faster to iterate on, and it answers a narrower question: what
    does Docling make of this document?

Both write document text to disk. That is fine for a developer on a test
corpus and is exactly what must never happen on a user's workstation. Do not
run this against real classified material.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import subprocess
import sys
import tempfile
import threading
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIDECAR = ROOT / "sidecar" / "kuloko_prep_sidecar.py"
DEFAULT_PYTHON = r"C:\kuloko-spike\venv\Scripts\python.exe"

# Must match the appliance's published extraction profile, or what you see here
# is not what the app would send. Fetched live when the mock is reachable; this
# is only the offline fallback.
#
# Imported from the sidecar rather than retyped. It used to be a third copy of
# the same dict — alongside the mock's fixture and the `options.get(field,
# default)` calls inside the profile module — and a developer tool that
# silently runs a DIFFERENT profile than the app is a tool that reports the
# wrong answer with total confidence.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "sidecar"))
from extraction_profile import PROFILE_DEFAULTS  # noqa: E402

FALLBACK_PROFILE = dict(PROFILE_DEFAULTS)


def appliance_profile(base: str) -> dict:
    """Use the appliance's real profile if it is running.

    Matters more than it looks: a different profile produces different text,
    which is the entire reason the handshake compares a profile hash.
    """
    try:
        import urllib.request

        with urllib.request.urlopen(f"{base}/api/prep/bootstrap", timeout=2) as response:
            # bootstrap needs a session, so this will usually 401 — that is
            # fine, we only wanted it if it was trivially available.
            return json.load(response)["extraction_profile"]["options"]
    except Exception:
        return FALLBACK_PROFILE


def readable(doc: dict) -> str:
    """Plain text, for eyeballing. Lossy on purpose.

    What the appliance actually chunks is the JSON; use --json for that.
    """
    lines: list[str] = []
    for item in doc.get("texts", []):
        text = item.get("text", "")
        if not text:
            continue
        if item.get("label") in ("section_header", "title"):
            lines.append(f"\n## {text}\n")
        else:
            lines.append(text)
    for table in doc.get("tables", []):
        lines.append("\n[table]")
        for cell in table.get("data", {}).get("table_cells", []):
            if cell.get("text"):
                lines.append(f"  {cell['text']}")
    return "\n".join(lines) if lines else "<no text extracted>"


class Sidecar:
    """Drive the sidecar the way the Rust parent does."""

    def __init__(self, python: str, temp_dir: Path):
        env = dict(os.environ)
        env.update({
            "KULOKO_PREP_TEMP": str(temp_dir),
            "TEMP": str(temp_dir),
            "TMP": str(temp_dir),
            "TMPDIR": str(temp_dir),
            "HF_HUB_OFFLINE": "1",
            "TRANSFORMERS_OFFLINE": "1",
            "HF_DATASETS_OFFLINE": "1",
            "PYTHONIOENCODING": "utf-8",
        })
        self.proc = subprocess.Popen(
            [python, str(SIDECAR)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=str(temp_dir), env=env,
        )
        # stderr must be drained continuously or the child blocks mid-write and
        # never answers on stdout. See docs/ADR-002.
        self.errors: list[str] = []
        threading.Thread(
            target=lambda: [
                self.errors.append(line.decode("utf-8", "replace"))
                for line in iter(self.proc.stderr.readline, b"")
            ],
            daemon=True,
        ).start()

    def request(self, **fields):
        fields.setdefault("id", uuid.uuid4().hex[:8])
        self.proc.stdin.write(json.dumps(fields).encode("utf-8") + b"\n")
        self.proc.stdin.flush()
        header_line = self.proc.stdout.readline()
        if not header_line:
            raise SystemExit(
                "the sidecar produced no response.\n" + "".join(self.errors[-20:])
            )
        header = json.loads(header_line)
        payload = None
        n = header.get("payload_bytes")
        if n:
            # Read exactly n bytes — never scan for a delimiter inside content.
            payload = self.proc.stdout.read(n)
        return header, payload

    def close(self):
        try:
            self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("files", nargs="+", help="files or globs to extract")
    parser.add_argument("--out", help="write results here instead of printing")
    parser.add_argument("--json", action="store_true", help="show the raw DoclingDocument JSON")
    parser.add_argument("--python", default=os.environ.get("KPREP_PYTHON", DEFAULT_PYTHON))
    parser.add_argument("--appliance", default="http://127.0.0.1:8787")
    args = parser.parse_args()

    paths: list[Path] = []
    for pattern in args.files:
        matches = [Path(p) for p in glob.glob(pattern)]
        paths.extend(matches if matches else [Path(pattern)])
    paths = [p for p in paths if p.is_file()]
    if not paths:
        print("No files matched.", file=sys.stderr)
        return 1

    if not Path(args.python).exists():
        print(f"No Docling environment at {args.python}.", file=sys.stderr)
        print("Set KPREP_PYTHON or pass --python.", file=sys.stderr)
        return 1

    profile = appliance_profile(args.appliance)
    print(f"Profile: {json.dumps(profile, sort_keys=True)}", file=sys.stderr)

    out_dir = Path(args.out) if args.out else None
    if out_dir:
        out_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as temp:
        sidecar = Sidecar(args.python, Path(temp))
        try:
            header, _ = sidecar.request(op="probe", profile=profile)
            if not header.get("ok"):
                print(f"Sidecar refused to start: {header.get('error')}", file=sys.stderr)
                return 1
            print(
                f"Docling {header['docling_version']}  profile_hash {header['profile_hash'][:12]}…",
                file=sys.stderr,
            )
            if header.get("profile_refusal"):
                print(f"REFUSED: {header['profile_refusal']['message']}", file=sys.stderr)
                return 1

            failures = 0
            for path in paths:
                print(f"\n=== {path.name} ===", file=sys.stderr)
                header, payload = sidecar.request(
                    op="convert", path=str(path.resolve()), profile=profile
                )
                if not header.get("ok"):
                    failures += 1
                    print(f"  FAILED: {header.get('error')}", file=sys.stderr)
                    continue

                doc = json.loads(payload.decode("utf-8"))
                text = readable(doc)
                print(
                    f"  {len(payload):,} bytes of DoclingDocument JSON, "
                    f"{len(doc.get('texts', []))} text items, "
                    f"{len(doc.get('tables', []))} tables",
                    file=sys.stderr,
                )

                if out_dir:
                    (out_dir / f"{path.stem}.txt").write_text(text, encoding="utf-8")
                    (out_dir / f"{path.stem}.json").write_bytes(payload)
                    print(f"  -> {out_dir / (path.stem + '.txt')}", file=sys.stderr)
                elif args.json:
                    print(json.dumps(doc, indent=2, ensure_ascii=False))
                else:
                    print(text)

            return 1 if failures else 0
        finally:
            sidecar.close()


if __name__ == "__main__":
    sys.exit(main())
