"""Self-test for the bundled Kuloko Prep runtime (build-prep-runtime.ps1).

Runs the runtime's sidecar the way the app does (sidecar/process.rs) and
proves the parts that failed on machines without a dev environment:

  1. The interpreter starts from the runtime folder ALONE: PATH holds only
     Windows' own directories, and every PYTHON*, VIRTUAL_ENV, CONDA* and
     KULOKO_PREP_* variable is removed, so nothing on this build machine can
     stand in for something missing from the runtime.
  2. `probe` reports the appliance-matched Docling: the version prep.py
     publishes (DOCLING_VERSION's default), read from its source like the
     profile.
  3. `convert` of a SCANNED page through the appliance's own extraction
     profile (parsed from backend/kuloko_api/routers/prep.py, so the test can
     never drift from what the appliance publishes) succeeds and the OCR'd
     text contains the phrase drawn on the page. That loads the layout, table
     and RapidOCR models from the runtime's own models folder - the step that
     failed when a model path was wrong.
  4. `convert` of a short VIDEO with the appliance's video profile succeeds,
     under the same clean PATH, and the document passes the appliance's own
     structural check (backend video_profile.parse_video_document). The video
     is made by the runtime's OWN ffmpeg.exe, so a runtime without one fails
     here. Added 2026-11-06: a published runtime whose sidecar did not put its
     bundled ffmpeg on PATH passed steps 1-3 (the build machine has ffmpeg
     installed; the scanned page never needs it), and on every clean
     workstation video failed with "ffmpeg is not on PATH" and fell back to
     the appliance - about 7x the appliance time for the same result.
  5. With ``--vision`` (the vision piece, video profile v3) on a machine whose
     GPU the runtime can use: every frame of that video comes back with a
     caption from the profile's model, which the appliance's own check
     accepts - so the appliance would not describe them again.

Exit 0 on success; non-zero with the reason otherwise.
"""
from __future__ import annotations

import argparse
import ast
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

PHRASE = "KULOKO RUNTIME SELFTEST 4821"


def published_docling_version(prep_py: Path) -> str:
    """DOCLING_VERSION's default in prep.py: os.environ.get("...", "<this>")."""
    tree = ast.parse(prep_py.read_text(encoding="utf-8"))
    for node in tree.body:
        if (isinstance(node, ast.Assign) and len(node.targets) == 1
                and getattr(node.targets[0], "id", None) == "DOCLING_VERSION"
                and isinstance(node.value, ast.Call) and len(node.value.args) == 2):
            return ast.literal_eval(node.value.args[1])
    raise SystemExit("DOCLING_VERSION not found in prep.py")


def profile_options(prep_py: Path) -> dict:
    """PROFILE_OPTIONS from prep.py, evaluated from its literals (no imports)."""
    tree = ast.parse(prep_py.read_text(encoding="utf-8"))
    names: dict[str, object] = {}
    for node in tree.body:
        target = None
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            target, value = node.target.id, node.value
        elif isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            target, value = node.targets[0].id, node.value
        if target in ("_SERVE_DEFAULT_REQUEST", "PROFILE_OPTIONS") and value is not None:
            # PROFILE_OPTIONS refers to _SERVE_DEFAULT_REQUEST by name.
            src = ast.unparse(value)
            names[target] = eval(src, {"__builtins__": {}}, dict(names))  # literals + that one name
    if "PROFILE_OPTIONS" not in names:
        raise SystemExit(f"PROFILE_OPTIONS not found in {prep_py}")
    return names["PROFILE_OPTIONS"]  # type: ignore[return-value]


def video_profile_module(video_profile_py: Path):
    """backend/kuloko_api/video_profile.py, loaded by path: stdlib only, so
    the appliance's VIDEO_PROFILE and its document check are used as they
    are, never a copy that could drift."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("kuloko_video_profile", video_profile_py)
    if spec is None or spec.loader is None:
        raise SystemExit(f"cannot load {video_profile_py}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses resolve the module by name
    spec.loader.exec_module(module)
    return module


def short_video(runtime: Path, path: Path) -> str | None:
    """Six seconds of test pattern with a tone, made by the runtime's own
    ffmpeg. None on success, else why it could not be made."""
    ffmpeg = runtime / "python" / "ffmpeg.exe"
    if not ffmpeg.exists():
        return f"the runtime has no {ffmpeg.name} (build with -FFmpeg <folder>)"
    done = subprocess.run(
        [str(ffmpeg), "-nostdin", "-v", "error", "-y",
         "-f", "lavfi", "-i", "testsrc=duration=6:size=640x360:rate=10",
         "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
         "-shortest", "-c:v", "mpeg4", "-c:a", "aac", str(path)],
        capture_output=True, timeout=120,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if done.returncode != 0 or not path.exists():
        return f"ffmpeg could not make the test video: {done.stderr.decode('utf-8', 'replace')[:300]}"
    return None


def scanned_pdf(path: Path) -> None:
    """A one-page PDF that is an IMAGE of text - only OCR can read it."""
    from PIL import Image, ImageDraw, ImageFont

    img = Image.new("RGB", (1700, 2200), "white")
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("arial.ttf", 72)
    except OSError:
        font = ImageFont.load_default()
    draw.text((150, 300), PHRASE, fill="black", font=font)
    draw.text((150, 450), "Scanned page for the bundled runtime check.", fill="black", font=font)
    img.save(path, "PDF", resolution=200.0)


def clean_env(runtime: Path, temp: Path, models: Path,
              vision: Path | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items()
           if not k.upper().startswith(("PYTHON", "VIRTUAL_ENV", "CONDA", "KULOKO_PREP_", "PIP_"))}
    root = os.environ.get("SystemRoot", r"C:\Windows")
    env["PATH"] = os.pathsep.join([rf"{root}\System32", root, rf"{root}\System32\Wbem"])
    # Exactly what sidecar/process.rs sets.
    env.update({
        "KULOKO_PREP_TEMP": str(temp), "TEMP": str(temp), "TMP": str(temp), "TMPDIR": str(temp),
        "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "HF_DATASETS_OFFLINE": "1",
        "KULOKO_PREP_MODELS": str(models),
        "KULOKO_PREP_DOCLING_ARTIFACTS": str(runtime / "models" / "docling"),
        "OPENBLAS_NUM_THREADS": "4", "OMP_NUM_THREADS": "4", "MKL_NUM_THREADS": "4",
        "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1", "PYTHONNOUSERSITE": "1",
    })
    if vision is not None:
        env["KULOKO_PREP_VISION"] = str(vision)
    return env


class Sidecar:
    def __init__(self, runtime: Path, temp: Path, models: Path, vision: Path | None = None):
        python = runtime / "python" / "python.exe"
        script = runtime / "sidecar" / "kuloko_prep_sidecar.py"
        for p in (python, script):
            if not p.exists():
                raise SystemExit(f"missing from the runtime: {p}")
        self.stderr_lines: list[str] = []
        self.proc = subprocess.Popen(
            [str(python), str(script)], cwd=temp, env=clean_env(runtime, temp, models, vision),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        # Drain stderr continuously: a child blocked writing stderr never
        # answers on stdout (ADR-002).
        threading.Thread(target=self._drain, daemon=True).start()

    def _drain(self) -> None:
        for raw in self.proc.stderr:  # type: ignore[union-attr]
            self.stderr_lines.append(raw.decode("utf-8", "replace").rstrip())

    def request(self, req: dict) -> tuple[dict, bytes]:
        self.proc.stdin.write((json.dumps(req) + "\n").encode("utf-8"))  # type: ignore[union-attr]
        self.proc.stdin.flush()  # type: ignore[union-attr]
        while True:
            line = self.proc.stdout.readline()  # type: ignore[union-attr]
            if not line:
                raise RuntimeError("sidecar closed stdout without responding\n  stderr:\n    "
                                   + "\n    ".join(self.stderr_lines[-25:]))
            header = json.loads(line)
            # A long conversion (a video) reports elapsed time first: progress
            # frames carry no payload, and the response follows them.
            if not header.get("progress"):
                break
        n = int(header.get("payload_bytes") or 0)
        payload = self.proc.stdout.read(n) if n else b""  # type: ignore[union-attr]
        return header, payload

    def close(self) -> None:
        try:
            self.request({"id": "bye", "op": "shutdown"})
        except Exception:
            pass
        try:
            self.proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def main() -> int:
    # The sidecar's stderr can carry any character; a cp1252 console must not
    # turn a FAIL line into an encoding traceback that hides the reason.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--runtime", required=True, type=Path)
    ap.add_argument("--prep-py", required=True, type=Path)
    ap.add_argument("--video-profile-py", type=Path, default=None,
                    help="backend/kuloko_api/video_profile.py (default: beside prep.py's package)")
    ap.add_argument("--models", type=Path, default=None,
                    help="Whisper weights with the face models in opencv\\ - the folder the media "
                         "piece is made from (default: <runtime>\\models\\whisper)")
    ap.add_argument("--expect-device", choices=("cpu", "cuda"), default=None,
                    help="WP-GPU1: fail unless Whisper ran on this device (cuda: a GPU runtime "
                         "built on a machine with an NVIDIA GPU)")
    ap.add_argument("--vision", type=Path, default=None,
                    help="the vision piece's folder (ollama\\ + models\\): frames must be captioned")
    args = ap.parse_args()
    vision = args.vision.resolve() if args.vision else None
    runtime = args.runtime.resolve()
    models = (args.models or runtime / "models" / "whisper").resolve()
    profile = profile_options(args.prep_py)
    expected_version = published_docling_version(args.prep_py)
    video_py = args.video_profile_py or args.prep_py.resolve().parent.parent / "video_profile.py"
    vp = video_profile_module(video_py)
    # What prep.py publishes with video ingest on (PROFILE_OPTIONS["video"]).
    video_profile = {**profile, "video": vp.VIDEO_PROFILE}

    with tempfile.TemporaryDirectory(prefix="kuloko-runtime-test-") as td:
        temp = Path(td)
        pdf = temp / "scanned.pdf"
        scanned_pdf(pdf)

        sc = Sidecar(runtime, temp, models, vision)
        try:
            t0 = time.monotonic()
            head, payload = sc.request({"id": "probe", "op": "probe", "profile": profile})
            if not head.get("ok"):
                print(f"FAIL probe: {head}")
                return 1
            info = json.loads(payload) if payload else head
            print(f"  probe ok ({time.monotonic() - t0:.1f}s): {json.dumps(info)[:300]}")
            if info.get("docling_version") != expected_version:
                print(f"FAIL probe: docling {expected_version} not reported")
                return 1

            t0 = time.monotonic()
            head, payload = sc.request({"id": "c1", "op": "convert", "path": str(pdf), "profile": profile})
            if not head.get("ok"):
                print(f"FAIL convert: {head}\n  stderr:\n    " + "\n    ".join(sc.stderr_lines[-25:]))
                return 1
            text = payload.decode("utf-8", "replace")
            print(f"  convert ok ({time.monotonic() - t0:.1f}s): {len(text)} chars, "
                  f"{head.get('payload_media_type')}")
            if PHRASE.split()[1] not in text.upper() or "4821" not in text:
                print(f"FAIL convert: OCR text does not contain the drawn phrase.\n  got: {text[:400]!r}")
                return 1

            video = temp / "selftest.mp4"
            why = short_video(runtime, video)
            if why:
                print(f"FAIL video: {why}")
                return 1
            t0 = time.monotonic()
            head, payload = sc.request({"id": "v1", "op": "convert", "path": str(video),
                                        "profile": video_profile})
            if not head.get("ok"):
                print(f"FAIL video convert (what a clean workstation would hit): {head}\n  stderr:\n    "
                      + "\n    ".join(sc.stderr_lines[-25:]))
                return 1
            try:
                vp.parse_video_document(payload)
            except vp.VideoDocumentError as e:
                print(f"FAIL video convert: the appliance would refuse the document: {e}")
                return 1
            print(f"  video convert ok ({time.monotonic() - t0:.1f}s): {len(payload)} bytes, "
                  f"passes the appliance's structural check")
            timing = head.get("timing") or {}
            device = str(timing.get("device") or "?")
            print(f"  whisper device: {device}"
                  + (f" ({timing['gpu']})" if timing.get("gpu") else "")
                  + (f", CPU FALLBACK: {timing['cpu_fallback']}" if timing.get("cpu_fallback") else "")
                  + f"; phases {timing.get('phase_seconds')}")
            if args.expect_device and not device.startswith(args.expect_device):
                print(f"FAIL video convert: Whisper ran on {device}, expected {args.expect_device}")
                return 1
            compute = head.get("compute") or {}
            print(f"  compute: {json.dumps(compute)}")
            if not compute:
                print("FAIL video convert: the response does not say what it computed on")
                return 1
            # A GPU this runtime can use, and Whisper on the CPU anyway, is the
            # defect that hid for a whole release: refuse to ship it.
            if compute.get("cuda_available") and not str(compute.get("asr_device")).startswith("cuda"):
                print(f"FAIL video convert: a GPU is available but Whisper ran on "
                      f"{compute.get('asr_device')!r}")
                return 1
            if vision is not None:
                captions = compute.get("captions") or {}
                if not compute.get("cuda_available"):
                    print("  captions: not checked - this build machine has no usable GPU")
                else:
                    items = vp.parse_video_document(payload)
                    frames = [i for i in items if i.kind in vp.FRAME_KINDS]
                    captioned = [i for i in frames if i.caption]
                    if (not frames or len(captioned) != len(frames)
                            or captions.get("described") != len(frames)):
                        print(f"FAIL captions: {len(captioned)} of {len(frames)} frames captioned "
                              f"({json.dumps(captions)})")
                        return 1
                    print(f"  captions ok: {len(frames)} frames, "
                          f"{captions.get('vram_mb')} MB of the model on the GPU, "
                          f"{captions.get('seconds')}s; e.g. {captioned[0].caption[:120]!r}")
        finally:
            sc.close()

    print(f"  self-test PASSED: runtime starts clean, probes {expected_version}, OCRs a scanned page, "
          f"prepares a video with its own ffmpeg")
    return 0


if __name__ == "__main__":
    sys.exit(main())
