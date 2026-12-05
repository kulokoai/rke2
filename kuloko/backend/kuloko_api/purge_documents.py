"""Remove document data from Postgres and Qdrant together.

Run inside the API container, which can see both stores:

    python -m kuloko_api.purge_documents --name report__0123456789ab.pdf
    python -m kuloko_api.purge_documents --name report__0123456789ab.pdf --apply

The first command only prints the plan. ``--apply`` deletes.

``--all`` takes every document name known to Postgres or to a chunk payload.
It refuses to run unless ``--confirm DELETE-DOCUMENT-DATA`` is also passed.

A document under a legal hold is skipped. ``--include-held`` removes it anyway.
The hold event itself stays in ``legal_holds``. Users, groups, sessions, and
the audit log are not deleted. The ``documents`` identity row has no DELETE
grant for this role, so that row stays and is reported as ``documents_kept``.

Qdrant collections are not dropped. Points whose ``source`` is one of the
resolved names are deleted, including legacy ``rag-docs``. Face points for
those documents are deleted with them. An official mugshot is not.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

from .governance import parent_of

CONFIRM_ALL = "DELETE-DOCUMENT-DATA"
_BATCH = 100

# Tables the API role may delete, keyed by the column that holds the file name.
_DELETE_BY_NAME = (
    ("document_classifications", "document_name"),
    ("ingest_files", "source_file"),
    ("document_governance", "document_name"),
    ("media_assets", "document_name"),
    ("document_labels", "document_name"),
)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Remove document rows from Postgres and their chunks from Qdrant."
    )
    parser.add_argument("--name", action="append", default=[],
                        help="Appliance document name. Repeatable.")
    parser.add_argument("--names-file",
                        help="Text file with one document name per line.")
    parser.add_argument("--all", action="store_true",
                        help="Every document name in Postgres and Qdrant.")
    parser.add_argument("--confirm", default="",
                        help=f"Required with --all. Must be {CONFIRM_ALL}.")
    parser.add_argument("--apply", action="store_true",
                        help="Delete. Without this flag the command only prints the plan.")
    parser.add_argument("--include-held", action="store_true",
                        help="Also remove documents that are under a legal hold.")
    args = parser.parse_args(argv)
    if args.all and args.confirm != CONFIRM_ALL:
        parser.error(f"--all requires --confirm {CONFIRM_ALL}")
    if args.all and (args.name or args.names_file):
        parser.error("pass either --all or a list of names, not both")
    if not args.all and not args.name and not args.names_file:
        parser.error("name a document with --name or --names-file, or pass --all")
    return args


def validate_name(name: str) -> str:
    cleaned = name.strip()
    if (not cleaned or cleaned != Path(cleaned).name or cleaned.startswith(".")
            or "/" in cleaned or "\\" in cleaned):
        raise ValueError(f"invalid document name: {name!r}")
    return cleaned


def names_from_file(path: str) -> list[str]:
    text = Path(path).read_text(encoding="utf-8")
    out = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        out.append(validate_name(stripped))
    return out


def group_by_parent(names: set[str]) -> dict[str, list[str]]:
    """Page files belong to the parent document. The parent is included."""
    groups: dict[str, set[str]] = {}
    for name in names:
        parent = parent_of(name)
        groups.setdefault(parent, set()).update({parent, name})
    return {parent: sorted(group) for parent, group in sorted(groups.items())}


def batches(names: list[str], size: int = _BATCH) -> list[list[str]]:
    return [names[i:i + size] for i in range(0, len(names), size)] or [[]]


async def _seed_names(args: argparse.Namespace) -> dict[str, list[str]]:
    """Parent document -> exact names already known for it.

    Named runs start from the names on the command line. ``--all`` also
    reads Postgres and every chunk payload, so a page that exists only as
    a Qdrant point is still in the set.
    """
    if not args.all:
        names = [validate_name(name) for name in args.name]
        if args.names_file:
            names.extend(names_from_file(args.names_file))
        return group_by_parent(set(names))

    from sqlalchemy import text

    from .db import get_engine
    from .routers.purge import _all_collections

    found: set[str] = set()
    async with get_engine().connect() as conn:
        for table, column in _DELETE_BY_NAME + (("documents", "document_name"),):
            rows = (await conn.execute(text(
                f"SELECT DISTINCT {column} FROM {table} WHERE {column} IS NOT NULL"
            ))).scalars().all()
            found.update(row for row in rows if row)
        case_rows = (await conn.execute(text(
            "SELECT DISTINCT document_name FROM case_documents "
            "WHERE document_name IS NOT NULL"
        ))).scalars().all()
        found.update(row for row in case_rows if row)
    found.update(await _qdrant_payload_names(await _all_collections()))
    return group_by_parent(found)


async def _qdrant_payload_names(collections: list[str]) -> set[str]:
    from .config import get_settings
    from .retrieval import get_retrieval_client

    settings = get_settings()
    client = get_retrieval_client()
    found: set[str] = set()
    for collection in collections:
        offset = None
        while True:
            body: dict = {"limit": 256, "with_payload": ["source", "document_name"],
                          "with_vector": False}
            if offset is not None:
                body["offset"] = offset
            resp = await client.post(
                f"{settings.qdrant_url}/collections/{collection}/points/scroll",
                json=body,
            )
            if resp.status_code != 200:
                break
            result = resp.json().get("result") or {}
            for point in result.get("points") or []:
                payload = point.get("payload") or {}
                for key in ("source", "document_name"):
                    value = payload.get(key)
                    if isinstance(value, str) and value:
                        found.add(value)
            offset = result.get("next_page_offset")
            if offset is None:
                break
    return found


async def _held_parents(parents: list[str]) -> set[str]:
    from .db import get_engine
    from .legal_holds import current_hold

    held: set[str] = set()
    async with get_engine().connect() as conn:
        for parent in parents:
            if await current_hold(conn, "document", parent) is not None:
                held.add(parent)
    return held


async def _resolved_names(parent: str) -> list[str]:
    """Exact source names for this document: the purge resolver plus any
    chunk payload already stamped with the parent."""
    from .routers.purge import resolve_purge_names

    names = set(await resolve_purge_names(parent))
    names.add(parent)
    return sorted(names)


async def _vector_counts(names: list[str]) -> dict[str, int]:
    from .routers.purge import _all_collections, _count_vectors

    counts: dict[str, int] = {}
    for collection in await _all_collections():
        total = 0
        for batch in batches(names):
            if not batch:
                continue
            total += await _count_vectors(collection, batch)
        if total:
            counts[collection] = total
    return counts


async def _postgres_counts(names: list[str]) -> dict[str, int]:
    from sqlalchemy import text

    from .db import get_engine

    counts: dict[str, int] = {}
    async with get_engine().connect() as conn:
        for table, column in _DELETE_BY_NAME:
            counts[table] = int((await conn.execute(text(
                f"SELECT count(*) FROM {table} WHERE {column} = ANY(:names)"
            ), {"names": names})).scalar_one())
        counts["case_documents_open"] = int((await conn.execute(text(
            "SELECT count(*) FROM case_documents "
            "WHERE document_name = ANY(:names) AND removed_at IS NULL"
        ), {"names": names})).scalar_one())
        counts["documents_kept"] = int((await conn.execute(text(
            "SELECT count(*) FROM documents WHERE document_name = ANY(:names)"
        ), {"names": names})).scalar_one())
    return counts


async def _delete_postgres(names: list[str]) -> dict[str, int]:
    from sqlalchemy import text

    from .db import get_engine

    deleted: dict[str, int] = {}
    async with get_engine().begin() as conn:
        for table, column in _DELETE_BY_NAME:
            result = await conn.execute(text(
                f"DELETE FROM {table} WHERE {column} = ANY(:names)"
            ), {"names": names})
            deleted[table] = int(result.rowcount or 0)
        closed = await conn.execute(text(
            "UPDATE case_documents SET removed_at = now() "
            "WHERE document_name = ANY(:names) AND removed_at IS NULL"
        ), {"names": names})
        deleted["case_documents_closed"] = int(closed.rowcount or 0)
        deleted["documents_kept"] = int((await conn.execute(text(
            "SELECT count(*) FROM documents WHERE document_name = ANY(:names)"
        ), {"names": names})).scalar_one())
    return deleted


async def _delete_vectors(names: list[str]) -> dict[str, int]:
    from .routers.purge import remove_vectors

    removed: dict[str, int] = {}
    for batch in batches(names):
        if not batch:
            continue
        for collection, count in (await remove_vectors(batch)).items():
            removed[collection] = removed.get(collection, 0) + count
    return removed


async def purge_one(parent: str, apply: bool, known: list[str] | None = None) -> dict:
    from datetime import datetime, timezone

    from .audit import audit
    from .faces import remove_document_faces
    from .routers.purge import _soft_delete_files
    from .video_queue import withdraw

    names = set(await _resolved_names(parent))
    names.update(known or [])
    names.add(parent)
    names_list = sorted(names)
    vectors = await _vector_counts(names_list)
    postgres = await _postgres_counts(names_list)
    plan = {
        "document": parent,
        "names": names_list,
        "vectors": vectors,
        "postgres": postgres,
        "applied": False,
    }
    if not apply:
        return plan

    removed = await _delete_vectors(names_list)
    try:
        faces_removed: int | str = await remove_document_faces(names_list)
    except Exception as exc:
        faces_removed = f"failed: {exc.__class__.__name__}"
    try:
        jobs_withdrawn: int | str = withdraw(names_list)
    except Exception as exc:
        jobs_withdrawn = f"failed: {exc.__class__.__name__}"
    deleted = await _delete_postgres(names_list)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    moved = _soft_delete_files(names_list, f"{parent}-{stamp}")
    plan.update({
        "applied": True,
        "vectors_removed": removed,
        "faces_removed": faces_removed,
        "video_jobs_withdrawn": jobs_withdrawn,
        "postgres_deleted": deleted,
        "files_moved": moved["files"],
        "sidecars_moved": moved["sidecars"],
        "retained_under": f"purged/{parent}-{stamp}" if moved["files"] or moved["sidecars"] else None,
    })
    await audit(
        "document.purge",
        user_agent="purge_documents",
        target_type="document",
        target_id=parent,
        success=True,
        detail={
            "filename": parent,
            "via": "purge_documents",
            "names_covered": len(names_list),
            "collections": removed,
            "vectors_removed": sum(removed.values()),
            "postgres_deleted": deleted,
            "faces_removed": faces_removed,
            "files_moved": moved["files"],
            "retained_under": plan["retained_under"],
        },
    )
    return plan


async def run(args: argparse.Namespace) -> int:
    grouped = await _seed_names(args)
    parents = list(grouped)
    held = await _held_parents(parents)
    exit_code = 0
    acted = 0
    for parent in parents:
        if parent in held and not args.include_held:
            print(json.dumps({"document": parent, "skipped": "legal hold"},
                             sort_keys=True), flush=True)
            exit_code = 2
            continue
        plan = await purge_one(parent, args.apply, grouped[parent])
        if parent in held:
            plan["held"] = True
        print(json.dumps(plan, sort_keys=True, default=str), flush=True)
        acted += 1
    print(json.dumps({
        "apply": args.apply,
        "documents": acted,
        "skipped_held": len(held) if not args.include_held else 0,
    }, sort_keys=True), flush=True)
    return exit_code


async def main(argv: list[str]) -> int:
    from .db import dispose_engine
    from .retrieval import close_retrieval_client

    args = parse_args(argv)
    try:
        return await run(args)
    finally:
        await close_retrieval_client()
        await dispose_engine()


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
