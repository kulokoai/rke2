#!/usr/bin/env python3
"""
Crawl a directory (or mounted file share) and build a file-inventory table
for Kuloko structured Ask — metadata only, no content extraction.

Inventory lives on the appliance Postgres (kuloko-db), database "inventory".
See scripts/inventory/README.md.

Examples:
  # CSV only
  python scripts/crawl_fileshare_inventory.py --root "D:/shares/records" -o inventory.csv

  # After: kubectl -n rag port-forward deploy/kuloko-db 15432:5432
  set PGPASSWORD=<KULOKO_INVENTORY_LOADER_PASSWORD from kuloko-secrets>
  python scripts/crawl_fileshare_inventory.py --root "/mnt/share" \\
      --pg "host=127.0.0.1 port=15432 dbname=inventory user=inventory_loader sslmode=disable" \\
      --replace

Kuloko Connection: host=kuloko-db db=inventory user=inventory_reader
allowed_tables=file_inventory
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path


COLUMNS = [
    "share_root",
    "full_path",
    "relative_path",
    "file_name",
    "extension",
    "file_type",
    "size_bytes",
    "modified_at",
    "created_at",
    "folder",
    "depth",
    "scanned_at",
    "tags",
]

# Coarse type for Ask/charts (extend as needed).
_TYPE_MAP = {
    ".pdf": "pdf",
    ".doc": "word",
    ".docx": "word",
    ".xls": "excel",
    ".xlsx": "excel",
    ".xlsm": "excel",
    ".csv": "excel",
    ".ppt": "powerpoint",
    ".pptx": "powerpoint",
    ".txt": "text",
    ".rtf": "text",
    ".md": "text",
    ".py": "text",
    ".jpg": "image",
    ".jpeg": "image",
    ".png": "image",
    ".gif": "image",
    ".tif": "image",
    ".tiff": "image",
    ".mp4": "video",
    ".mov": "video",
    ".avi": "video",
    ".zip": "archive",
    ".7z": "archive",
    ".rar": "archive",
    ".msg": "email",
    ".eml": "email",
}


def _utc_iso(ts: float | None) -> str | None:
    if ts is None:
        return None
    try:
        return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def _file_type(ext: str) -> str:
    return _TYPE_MAP.get(ext.lower(), "other")


def iter_file_rows(root: Path, *, follow_symlinks: bool = False, tags: str = ""):
    root = root.resolve()
    share_root = str(root)
    scanned_at = datetime.now(timezone.utc).isoformat()
    tag_val = tags.strip()
    for dirpath, dirnames, filenames in os.walk(
        root, topdown=True, followlinks=follow_symlinks
    ):
        # Skip common junk / recycle noise
        dirnames[:] = [
            d
            for d in dirnames
            if d not in {".git", "$RECYCLE.BIN", "System Volume Information", ".Trash"}
            and not d.startswith(".")
        ]
        base = Path(dirpath)
        for name in filenames:
            path = base / name
            try:
                if not path.is_file():
                    continue
                st = path.stat()
            except OSError:
                continue
            rel = path.relative_to(root)
            ext = path.suffix.lower()
            folder = str(rel.parent).replace("\\", "/")
            if folder == ".":
                folder = ""
            yield {
                "share_root": share_root,
                "full_path": str(path),
                "relative_path": str(rel).replace("\\", "/"),
                "file_name": path.name,
                "extension": ext.lstrip(".") or "",
                "file_type": _file_type(ext),
                "size_bytes": int(st.st_size),
                "modified_at": _utc_iso(st.st_mtime),
                "created_at": _utc_iso(getattr(st, "st_ctime", None)),
                "folder": folder,
                "depth": len(rel.parts) - 1,
                "scanned_at": scanned_at,
                "tags": tag_val,
            }


def write_csv(rows, out_path: Path) -> int:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with out_path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        for row in rows:
            w.writerow(row)
            n += 1
            if n % 50_000 == 0:
                print(f"  … {n} files", file=sys.stderr)
    return n


def load_postgres(csv_path: Path, dsn: str, *, replace: bool) -> None:
    """COPY into file_inventory. Schema is applied by deploy as kuloko_admin
    (scripts/inventory/02_schema.sql). inventory_loader is not the owner, so
    this connection must not CREATE or ALTER the table."""
    try:
        import psycopg
    except ImportError as e:
        raise SystemExit(
            "psycopg is required for --pg. pip install 'psycopg[binary]'"
        ) from e

    with psycopg.connect(dsn) as conn:
        if replace:
            conn.execute("TRUNCATE file_inventory RESTART IDENTITY")
        with conn.cursor() as cur, csv_path.open("r", encoding="utf-8") as f:
            with cur.copy(
                """
                COPY file_inventory (
                  share_root, full_path, relative_path, file_name, extension,
                  file_type, size_bytes, modified_at, created_at, folder,
                  depth, scanned_at, tags
                ) FROM STDIN WITH (FORMAT csv, HEADER true)
                """
            ) as copy:
                while True:
                    chunk = f.read(1024 * 1024)
                    if not chunk:
                        break
                    copy.write(chunk)
        conn.commit()
    print(f"Loaded {csv_path} into file_inventory", file=sys.stderr)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", required=True, help="Directory or mounted share root")
    p.add_argument(
        "-o",
        "--output",
        default="file_inventory.csv",
        help="CSV output path (default: file_inventory.csv)",
    )
    p.add_argument(
        "--pg",
        default="",
        help=(
            "Optional psycopg conninfo for appliance inventory DB, e.g. "
            '"host=127.0.0.1 port=15432 dbname=inventory user=inventory_loader sslmode=disable"'
        ),
    )
    p.add_argument(
        "--replace",
        action="store_true",
        help="TRUNCATE file_inventory before COPY (full rescan replace)",
    )
    p.add_argument(
        "--follow-symlinks",
        action="store_true",
        help="Follow directory symlinks (off by default — avoid cycles)",
    )
    p.add_argument(
        "--tags",
        default="",
        help="Comma-separated labels stored on every row (Ask: tags ILIKE '%%label%%')",
    )
    args = p.parse_args()
    root = Path(args.root)
    if not root.is_dir():
        print(f"Not a directory: {root}", file=sys.stderr)
        return 2

    out = Path(args.output)
    t0 = time.time()
    print(f"Scanning {root.resolve()} …", file=sys.stderr)
    n = write_csv(
        iter_file_rows(
            root, follow_symlinks=args.follow_symlinks, tags=args.tags
        ),
        out,
    )
    elapsed = time.time() - t0
    print(f"Wrote {n} rows → {out} ({elapsed:.1f}s)", file=sys.stderr)

    if args.pg.strip():
        load_postgres(out, args.pg.strip(), replace=args.replace)
        print(
            "Kuloko Connection: host=kuloko-db dbname=inventory "
            "user=inventory_reader allowed_tables=file_inventory\n"
            "See scripts/inventory/README.md",
            file=sys.stderr,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
