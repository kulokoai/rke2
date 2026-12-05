"""WP-AC1 (AC1-δ) — stamp `document_name` on every existing document chunk.

Run inside kuloko-api (auto/deploy.sh runs it after the API rollout):

    python -m kuloko_api.backfill_document_name [--dry-run]

`document_name` is the chunk's governing document: its parent for a split
page (`<stem>-page-<n>.pdf`), the file itself otherwise. That is
governance.parent_of(), the same rule every gate uses, and the same value the
flow stamps on new chunks (scripts/patch-flows-document-name-payload.cjs).
Retrieval pushes the caller's hidden documents into Qdrant on this field
(AC1-α), so a chunk without it is caught only by the post-filter.

Idempotent and resumable: it touches only points where the field is empty, and
never re-embeds. `--dry-run` counts and writes nothing. Output is JSON lines,
one per collection, then a summary.
"""

import asyncio
import json
import sys
from collections import defaultdict

from sqlalchemy import text

from .config import get_settings
from .db import get_engine
from .governance import parent_of
from .retrieval import close_retrieval_client, get_retrieval_client

PAGE = 512


async def document_collections() -> list[str]:
    """Every collection a rung reads: its write collection and its legacy ones."""
    async with get_engine().connect() as conn:
        rows = (await conn.execute(text(
            "SELECT collection_name, legacy_collections FROM classifications "
            "ORDER BY rank"))).all()
    out: list[str] = []
    for coll, legacy in rows:
        for name in [*(legacy or []), coll]:
            if name and name not in out:
                out.append(name)
    return out


async def backfill(collection: str, dry_run: bool) -> dict:
    s = get_settings()
    client = get_retrieval_client()
    base = f"{s.qdrant_url}/collections/{collection}"
    missing = stamped = unnamed = 0
    offset = None
    while True:
        body = {"limit": PAGE, "with_payload": ["source"], "with_vector": False,
                "filter": {"must": [{"is_empty": {"key": "document_name"}}]}}
        if offset is not None:
            body["offset"] = offset
        resp = await client.post(f"{base}/points/scroll", json=body)
        if resp.status_code == 404:
            return {"collection": collection, "absent": True}
        resp.raise_for_status()
        result = resp.json().get("result") or {}
        points = result.get("points") or []
        groups: dict[str, list] = defaultdict(list)
        for p in points:
            source = (p.get("payload") or {}).get("source") or ""
            if not source:
                unnamed += 1
                continue
            groups[parent_of(source)].append(p["id"])
        missing += len(points)
        if not dry_run:
            for name, ids in groups.items():
                r = await client.post(f"{base}/points/payload?wait=true",
                                      json={"payload": {"document_name": name},
                                            "points": ids})
                r.raise_for_status()
                stamped += len(ids)
        offset = result.get("next_page_offset")
        if offset is None:
            break
    return {"collection": collection, "missing": missing, "stamped": stamped,
            "unnamed": unnamed, "dry_run": dry_run}


async def main(argv: list[str]) -> int:
    dry_run = "--dry-run" in argv
    totals = {"missing": 0, "stamped": 0, "unnamed": 0}
    try:
        for coll in await document_collections():
            row = await backfill(coll, dry_run)
            print(json.dumps(row, sort_keys=True), flush=True)
            for k in totals:
                totals[k] += int(row.get(k) or 0)
    finally:
        await close_retrieval_client()
    print(json.dumps({"summary": totals, "dry_run": dry_run}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
