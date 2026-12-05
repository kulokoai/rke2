"""Filesystem inventory catalog — metadata rows into appliance DB `inventory`.

The browser (or crawl script) supplies paths/sizes/dates only; no file bytes.
Writes use role inventory_loader on kuloko-db database inventory.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.rows import dict_row

from .config import get_settings

log = logging.getLogger("kuloko.inventory")

# Keep in sync with scripts/crawl_fileshare_inventory.py
_TYPE_MAP = {
    "pdf": "pdf",
    "doc": "word",
    "docx": "word",
    "xls": "excel",
    "xlsx": "excel",
    "xlsm": "excel",
    "csv": "excel",
    "ppt": "powerpoint",
    "pptx": "powerpoint",
    "txt": "text",
    "rtf": "text",
    "md": "text",
    "jpg": "image",
    "jpeg": "image",
    "png": "image",
    "gif": "image",
    "tif": "image",
    "tiff": "image",
    "mp4": "video",
    "mov": "video",
    "avi": "video",
    "zip": "archive",
    "7z": "archive",
    "rar": "archive",
    "msg": "email",
    "eml": "email",
}

_INSERT = """
INSERT INTO file_inventory (
  share_root, full_path, relative_path, file_name, extension,
  file_type, size_bytes, modified_at, created_at, folder, depth, scanned_at,
  tags
) VALUES (
  %(share_root)s, %(full_path)s, %(relative_path)s, %(file_name)s, %(extension)s,
  %(file_type)s, %(size_bytes)s, %(modified_at)s, %(created_at)s, %(folder)s,
  %(depth)s, %(scanned_at)s, %(tags)s
)
ON CONFLICT (share_root, relative_path) DO UPDATE SET
  full_path = EXCLUDED.full_path,
  file_name = EXCLUDED.file_name,
  extension = EXCLUDED.extension,
  file_type = EXCLUDED.file_type,
  size_bytes = EXCLUDED.size_bytes,
  modified_at = EXCLUDED.modified_at,
  created_at = EXCLUDED.created_at,
  folder = EXCLUDED.folder,
  depth = EXCLUDED.depth,
  scanned_at = EXCLUDED.scanned_at,
  tags = EXCLUDED.tags
"""


def normalize_tags(raw: str | None) -> str:
    """Comma-separated operator labels; collapse whitespace; max 512 chars."""
    text = str(raw or "").strip()
    if not text:
        return ""
    parts = [p.strip() for p in text.replace(";", ",").split(",") if p.strip()]
    out = ", ".join(parts)
    if len(out) > 512:
        out = out[:512].rstrip(" ,")
    return out


def inventory_configured() -> bool:
    return bool((get_settings().inventory_loader_password or "").strip())


def file_type_for_extension(ext: str) -> str:
    return _TYPE_MAP.get((ext or "").lower().lstrip("."), "other")


def _open_loader():
    s = get_settings()
    pw = (s.inventory_loader_password or "").strip()
    if not pw:
        raise RuntimeError("inventory loader password is not configured")
    conn = psycopg.connect(
        host=s.inventory_db_host,
        port=int(s.inventory_db_port),
        dbname=s.inventory_db_name,
        user=s.inventory_db_user,
        password=pw,
        sslmode=s.inventory_db_sslmode,
        connect_timeout=10,
        row_factory=dict_row,
    )
    try:
        conn.execute("SET client_encoding TO 'UTF8'")
    except Exception:  # noqa: BLE001
        pass
    return conn


def normalize_row(raw: dict[str, Any], *, default_scanned_at: str) -> dict[str, Any]:
    """Validate/normalize one client row. Raises ValueError on bad input."""
    share_root = str(raw.get("share_root") or "").strip()
    relative_path = str(raw.get("relative_path") or "").strip().replace("\\", "/")
    file_name = str(raw.get("file_name") or "").strip()
    if not share_root or not relative_path or not file_name:
        raise ValueError("share_root, relative_path, and file_name are required")
    if ".." in relative_path.split("/"):
        raise ValueError("relative_path must not contain '..'")
    if len(share_root) > 2048 or len(relative_path) > 4096 or len(file_name) > 1024:
        raise ValueError("path fields too long")

    extension = str(raw.get("extension") or "").strip().lstrip(".").lower()
    if len(extension) > 64:
        extension = extension[:64]
    file_type = str(raw.get("file_type") or "").strip().lower() or file_type_for_extension(
        extension
    )
    if file_type not in {
        "pdf", "word", "excel", "powerpoint", "text", "image", "video",
        "archive", "email", "other",
    }:
        file_type = "other"

    try:
        size_bytes = int(raw.get("size_bytes") or 0)
    except (TypeError, ValueError) as e:
        raise ValueError("size_bytes must be an integer") from e
    if size_bytes < 0:
        size_bytes = 0

    full_path = str(raw.get("full_path") or "").strip().replace("\\", "/")
    if not full_path:
        full_path = f"{share_root.rstrip('/')}/{relative_path}"
    if len(full_path) > 8192:
        raise ValueError("full_path too long")

    folder = str(raw.get("folder") or "").strip().replace("\\", "/")
    if folder == ".":
        folder = ""
    if not folder and "/" in relative_path:
        folder = relative_path.rsplit("/", 1)[0]

    try:
        depth = int(raw.get("depth") if raw.get("depth") is not None else relative_path.count("/"))
    except (TypeError, ValueError):
        depth = relative_path.count("/")
    if depth < 0:
        depth = 0

    scanned_at = str(raw.get("scanned_at") or default_scanned_at).strip()
    modified_at = raw.get("modified_at")
    created_at = raw.get("created_at")
    if modified_at is not None:
        modified_at = str(modified_at).strip() or None
    if created_at is not None:
        created_at = str(created_at).strip() or None

    tags = normalize_tags(raw.get("tags"))

    return {
        "share_root": share_root,
        "full_path": full_path,
        "relative_path": relative_path,
        "file_name": file_name,
        "extension": extension,
        "file_type": file_type,
        "size_bytes": size_bytes,
        "modified_at": modified_at,
        "created_at": created_at,
        "folder": folder,
        "depth": depth,
        "scanned_at": scanned_at,
        "tags": tags,
    }


def load_rows(
    rows: list[dict[str, Any]],
    *,
    replace: bool,
    share_root: str | None,
    default_tags: str | None = None,
) -> dict[str, Any]:
    """Insert/upsert rows. If replace and share_root set, delete that share first;
    if replace and share_root empty, TRUNCATE the whole table.
    default_tags fills empty per-row tags (one label set for the whole scan)."""
    s = get_settings()
    limit = max(1, min(int(s.inventory_max_rows_per_request), 100_000))
    if len(rows) > limit:
        raise ValueError(f"at most {limit} rows per request (got {len(rows)})")

    scan_tags = normalize_tags(default_tags)
    scanned_at = datetime.now(timezone.utc).isoformat()
    normalized: list[dict[str, Any]] = []
    for i, raw in enumerate(rows):
        try:
            row = dict(raw)
            if scan_tags and not normalize_tags(row.get("tags")):
                row["tags"] = scan_tags
            normalized.append(normalize_row(row, default_scanned_at=scanned_at))
        except ValueError as e:
            raise ValueError(f"row {i}: {e}") from e

    with _open_loader() as conn:
        # Schema changes (including ADD COLUMN) require table ownership.
        # file_inventory is owned by kuloko_admin; deploy applies
        # scripts/inventory/02_schema.sql. inventory_loader may only DML.
        if replace:
            root = (share_root or "").strip()
            if root:
                conn.execute(
                    "DELETE FROM file_inventory WHERE share_root = %s", (root,)
                )
            else:
                conn.execute("TRUNCATE file_inventory RESTART IDENTITY")
        with conn.cursor() as cur:
            cur.executemany(_INSERT, normalized)
        conn.commit()

    return {
        "loaded": len(normalized),
        "replaced": bool(replace),
        "share_root": (share_root or "").strip() or None,
        "tags": scan_tags or None,
    }


def probe() -> dict[str, Any]:
    """Connectivity check for status endpoint."""
    if not inventory_configured():
        return {"configured": False, "reachable": False, "row_count": None}
    try:
        with _open_loader() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT COUNT(*) AS n FROM information_schema.tables
                    WHERE table_schema = 'public' AND table_name = 'file_inventory'
                    """
                )
                has = (cur.fetchone() or {}).get("n", 0) > 0
                n = None
                if has:
                    cur.execute("SELECT COUNT(*) AS n FROM file_inventory")
                    n = int((cur.fetchone() or {}).get("n") or 0)
        return {"configured": True, "reachable": True, "row_count": n}
    except Exception as e:  # noqa: BLE001
        log.warning("inventory probe failed: %s", e)
        return {"configured": True, "reachable": False, "row_count": None, "error": str(e)}
