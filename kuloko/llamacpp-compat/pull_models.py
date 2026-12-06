#!/usr/bin/env python3
"""Download GGUF files into MODELS_DIR for llama.cpp router mode."""
from __future__ import annotations

import os
import sys
import urllib.request
from pathlib import Path


def env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def download(url: str, dest: Path, min_bytes: int) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and dest.stat().st_size >= min_bytes:
        print(f"OK: {dest.name} already present ({dest.stat().st_size} bytes)", flush=True)
        return
    if dest.exists():
        print(f"Incomplete {dest}; re-downloading...", flush=True)
        dest.unlink()
    print(f"Downloading {dest.name} from {url} ...", flush=True)
    tmp = dest.with_suffix(dest.suffix + ".partial")
    try:
        urllib.request.urlretrieve(url, tmp)
        size = tmp.stat().st_size
        if size < min_bytes:
            raise SystemExit(f"ERROR: {dest.name} too small ({size} < {min_bytes})")
        tmp.replace(dest)
        print(f"OK: {dest.name} ({size} bytes)", flush=True)
    finally:
        if tmp.exists() and not dest.exists():
            tmp.unlink(missing_ok=True)


def main() -> int:
    models = Path(env("MODELS_DIR", "/models"))
    models.mkdir(parents=True, exist_ok=True)

    embed_name = env("LLAMA_EMBED_GGUF")
    chat_name = env("LLAMA_CHAT_GGUF")
    if not embed_name or not chat_name:
        print("ERROR: LLAMA_EMBED_GGUF and LLAMA_CHAT_GGUF are required", flush=True)
        return 1

    download(
        env("LLAMA_EMBED_GGUF_URL"),
        models / embed_name,
        int(env("LLAMA_EMBED_GGUF_MIN_BYTES", "1") or "1"),
    )
    download(
        env("LLAMA_CHAT_GGUF_URL"),
        models / chat_name,
        int(env("LLAMA_CHAT_GGUF_MIN_BYTES", "1") or "1"),
    )

    if env("IMAGE_INGEST_ENABLED", "1") != "0":
        vision = env("IMAGE_VISION_GGUF")
        vision_url = env("IMAGE_VISION_GGUF_URL")
        if vision and vision_url:
            vdir = models / vision
            download(vision_url, vdir / f"{vision}.gguf", 1)
            mmproj = env("IMAGE_VISION_MMPROJ_URL")
            if mmproj:
                download(mmproj, vdir / "mmproj-f16.gguf", 1)
        else:
            print("Vision GGUF URL not set — image captions need a seeded multimodal model.", flush=True)
    else:
        print("Vision download skipped (IMAGE_INGEST_ENABLED=0).", flush=True)

    print("Models in", models, flush=True)
    for p in sorted(models.rglob("*")):
        if p.is_file():
            print(f"  {p.relative_to(models)}  {p.stat().st_size}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
