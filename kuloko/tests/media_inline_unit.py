"""Pure unit test for WP-V3a inline photo serving (no DB, no network).

Pins the rule that `GET /api/documents/{filename}?inline=1` renders ONLY real
PNG/JPEG bytes in place — never HTML, SVG or PDF, whatever the extension
says. The gate around it (clearance 403, compartment 404, audit) is the
unchanged download route and is exercised live by docs/checkpoint_wp_v3a.sh.

    python tests/media_inline_unit.py
    docker exec -i kuloko-api python - < tests/media_inline_unit.py
"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
# Settings are read at import; values are irrelevant to this pure check.
os.environ.setdefault("KULOKO_PG_APP_PASSWORD", "unit")
os.environ.setdefault("KULOKO_REDIS_PASSWORD", "unit")

from kuloko_api.routers.documents import (  # noqa: E402
    _INLINE_HEADERS,
    _inline_image_type,
)


def main() -> None:
    cases = {
        "photo.jpg": (b"\xff\xd8\xff\xe0" + b"\x00" * 64, "image/jpeg"),
        "PHOTO.JPEG": (b"\xff\xd8\xff\xe1" + b"\x00" * 64, "image/jpeg"),
        "scan.png": (b"\x89PNG\r\n\x1a\n" + b"\x00" * 64, "image/png"),
        "evil.jpg": (b"<html><script>alert(1)</script></html>", None),
        "evil.png": (b"<svg xmlns='http://www.w3.org/2000/svg'/>", None),
        "report.pdf": (b"%PDF-1.7\n", None),
        "drawing.svg": (b"<svg/>", None),
        "empty.jpg": (b"", None),
    }
    with tempfile.TemporaryDirectory() as tmp:
        for name, (data, expected) in cases.items():
            path = Path(tmp) / name
            path.write_bytes(data)
            got = _inline_image_type(path)
            if got != expected:
                raise SystemExit(f"FAIL: {name}: expected {expected}, got {got}")
        if _inline_image_type(Path(tmp) / "missing.jpg") is not None:
            raise SystemExit("FAIL: a missing file must not be served inline")
    assert _INLINE_HEADERS["X-Content-Type-Options"] == "nosniff"
    assert "sandbox" in _INLINE_HEADERS["Content-Security-Policy"]
    print(f"PASS: media_inline_unit ({len(cases) + 3} checks)")


if __name__ == "__main__":
    main()
