"""The appliance's video worker image copies sidecar modules one by one
(video-worker/Dockerfile). Three times a module started importing another
that the image did not copy - frame_captions, failure_reason, compute - and
every video on the appliance failed mid-conversion, since those imports sit
inside functions and the image's own build check never reached them.

This walks every import, at any depth, of the copied files and fails when one
names a sidecar module the image leaves out.
"""
from __future__ import annotations

import ast
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
DOCKERFILE = REPO / "video-worker" / "Dockerfile"
IGNORE = REPO / "video-worker" / "Dockerfile.dockerignore"
LOCAL = {p.stem for p in HERE.glob("*.py") if not p.stem.startswith("test_")}


def _copied() -> set[str]:
    return set(re.findall(r"windows-client/sidecar/(\w+)\.py", DOCKERFILE.read_text(encoding="utf-8")))


def _imports(name: str) -> set[str]:
    tree = ast.parse((HERE / f"{name}.py").read_text(encoding="utf-8"))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found |= {a.name.split(".")[0] for a in node.names}
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            found.add(node.module.split(".")[0])
    return found & LOCAL


def test_every_module_the_worker_imports_is_in_its_image():
    copied = _copied()
    assert "kuloko_video" in copied, "the Dockerfile no longer copies kuloko_video?"
    missing: dict[str, set[str]] = {}
    seen: set[str] = set()
    todo = sorted(copied)
    while todo:
        name = todo.pop()
        if name in seen or name not in LOCAL:
            continue
        seen.add(name)
        for dep in _imports(name):
            if dep not in copied:
                missing.setdefault(dep, set()).add(name)
            todo.append(dep)
    assert not missing, (
        "video-worker/Dockerfile (and Dockerfile.dockerignore) must copy: "
        + "; ".join(f"{d}.py (imported by {', '.join(sorted(b))})" for d, b in sorted(missing.items())))


def test_the_ignore_file_lets_through_exactly_what_the_dockerfile_copies():
    allowed = set(re.findall(r"^!windows-client/sidecar/(\w+)\.py$", IGNORE.read_text(encoding="utf-8"), re.M))
    assert allowed == _copied()


def test_the_image_build_check_imports_every_copied_module():
    """So a module that fails to import fails the build, not the first video."""
    run = re.search(r'RUN python -c "import ([\w, ]+);', DOCKERFILE.read_text(encoding="utf-8"))
    assert run, "the build check's import line is gone"
    assert {m.strip() for m in run.group(1).split(",")} >= _copied()
