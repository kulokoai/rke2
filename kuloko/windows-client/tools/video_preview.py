"""See what Kuloko's video profile makes of a video: the timeline the desktop app would upload.

Runs the sidecar's own code (sidecar/kuloko_video.py, through the memory-only VideoPipeline),
the same call the app makes, and prints every timed entry: speech, scene frames, the 30-second
floor frames, motion frames, on-screen text and face moments. A developer tool, not part of the app.

    <docling-2.127 python> tools\\video_preview.py <video> [--save <dir>] [--video-json '{...}']

--save writes each frame and face crop to <dir> as a JPEG named by its time, so you can look at
them. That puts video content on disk, which the app itself never does: use it only on test
videos, never on real evidence.

Needs KULOKO_PREP_MODELS (Whisper large-v3-turbo.pt and opencv/face_detection_yunet_2023mar.onnx)
and KULOKO_PREP_DOCLING_ARTIFACTS (the Docling 2.127 model folder, for on-screen text). Unset, they
default to D:\\kuloko-spike\\models\\whisper and D:\\kuloko-spike\\models\\docling-2127, then C:.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import sys
import time
from pathlib import Path

SIDECAR = Path(__file__).resolve().parent.parent / "sidecar"


def _models_default() -> None:
    for var, folder in (("KULOKO_PREP_MODELS", "whisper"),
                        ("KULOKO_PREP_DOCLING_ARTIFACTS", "docling-2127")):
        if os.environ.get(var):
            continue
        for drive in ("D", "C"):
            candidate = Path(f"{drive}:/kuloko-spike/models/{folder}")
            if candidate.is_dir():
                os.environ[var] = str(candidate)
                break


def _clock(seconds: float) -> str:
    whole = int(seconds)
    return f"{whole // 3600:02d}:{whole % 3600 // 60:02d}:{whole % 60:02d}"


def _timeline(doc: dict) -> list[tuple[float, str, str, dict | None]]:
    """(time, kind, text, picture) for every timed item, in time order."""
    rows = []
    for item in doc.get("texts", []):
        src = (item.get("source") or [{}])[0]
        if src.get("kind") != "track":
            continue
        if src.get("identifier") == "ocr":
            rows.append((src["start_time"], "text", item.get("text", ""), None))
        else:
            span = f"{_clock(src['start_time'])}-{_clock(src['end_time'])}"
            rows.append((src["start_time"], "speech", f"[{span}] {item.get('text', '')}", None))
    for pic in doc.get("pictures", []):
        src = (pic.get("source") or [{}])[0]
        ident = src.get("identifier") or "frame"
        kind = {"face": "face", "interval": "floor", "motion": "motion"}.get(ident, "scene")
        size = (pic.get("image") or {}).get("size") or {}
        label = f"{ident} {int(size.get('width', 0))}x{int(size.get('height', 0))}"
        rows.append((src.get("start_time", 0.0), kind, label, pic))
    rows.sort(key=lambda r: (r[0], r[1]))
    return rows


def _save(pic: dict, out: Path, t: float, kind: str, n: int) -> Path:
    from PIL import Image

    uri = pic["image"]["uri"]
    data = base64.b64decode(uri.split(",", 1)[1])
    path = out / f"{_clock(t).replace(':', '-')}_{kind}_{n:03d}.jpg"
    Image.open(io.BytesIO(data)).convert("RGB").save(path, quality=90)
    return path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("video")
    ap.add_argument("--save", help="write frames and face crops here as JPEG (test videos only)")
    ap.add_argument("--video-json", default="{}",
                    help="the profile's video object; {} means Kuloko's defaults")
    args = ap.parse_args()

    _models_default()
    sys.path.insert(0, str(SIDECAR))
    import kuloko_video

    raw = json.loads(args.video_json)
    try:
        s = kuloko_video.check(raw)
    except kuloko_video.VideoRefused as exc:
        print(f"REFUSED: {exc}", file=sys.stderr)
        return 2
    print(f"profile: {json.dumps(s, sort_keys=True)}")
    print(f"models:  {os.environ.get('KULOKO_PREP_MODELS')}")
    print(f"video:   {args.video}\n")

    start = time.monotonic()
    payload = kuloko_video.convert(args.video, raw)
    took = time.monotonic() - start
    doc = json.loads(payload)

    out = Path(args.save) if args.save else None
    if out:
        out.mkdir(parents=True, exist_ok=True)
    counts = {"speech": 0, "text": 0, "scene": 0, "floor": 0, "motion": 0, "face": 0}
    for n, (t, kind, text, pic) in enumerate(_timeline(doc)):
        counts[kind] += 1
        line = f"{_clock(t)}  {kind:<6} {text}"
        if out and pic is not None:
            line += f"  -> {_save(pic, out, t, kind, n).name}"
        print(line)

    print(f"\n{counts['speech']} speech segments, {counts['scene']} scene frames, "
          f"{counts['floor']} floor frames, {counts['motion']} motion frames, "
          f"{counts['text']} on-screen texts, {counts['face']} face moments")
    print(f"upload size {len(payload) / 1e6:.1f} MB, converted in {took:.0f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
