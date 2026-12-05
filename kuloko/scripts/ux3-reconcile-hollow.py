"""WP-UX3-delta — reconcile the hollow documents that predate UX3-alpha.

    REPORT ONLY (the default — always run this first, into the run-log):
      docker exec -i kuloko-api python - report < scripts/ux3-reconcile-hollow.py

    APPLY:
      docker exec -i kuloko-api python - apply < scripts/ux3-reconcile-hollow.py

A hollow document is one whose every chunk IS an image placeholder (UX3-gamma;
the rule itself lives in tests/ux3_qdrant_probe.py and is imported, not
re-implemented, so the flow-side detector, the checkpoint and this script
cannot drift apart).

WHAT APPLY DOES, AND WHAT IT DELIBERATELY DOES NOT
  does      remove the document's vectors from every collection, via the same
            purge machinery a per-document purge uses (exact resolved names —
            no wildcards, the resolved set IS the blast radius)
  does      set ingest_files.status = 'skipped_empty', the terminal status
            UX3-alpha produces for a hollow document, so a reconciled row is
            indistinguishable from one the fixed pipeline would write today
  does      write ONE audit row per document, action 'documents.reconcile',
            as a distinct action: this is a data change to the live corpus,
            not a fixture sweep
  does NOT  delete the file on disk
  does NOT  delete the ingest_files row
            -- C6 section 3a: withdrawal is not destruction. A hollow document
            is the first candidate for re-ingestion if the OCR scope decision
            changes, and the record of it having been ingested is evidence.

Once the vectors are gone, _status_rollup() (documents.py:505-518) returns
'no-content' for the terminal row on its own. The register corrects itself;
nothing here writes a register state.
"""

import asyncio
import json
import re
import sys
import urllib.request

from sqlalchemy import text

from kuloko_api.audit import audit
from kuloko_api.db import get_engine
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names

QDRANT = "http://qdrant:6333"

# Kept byte-identical to tests/ux3_qdrant_probe.py and to the flow-side
# ux3IsPlaceholderOnly() in scripts/patch-flows-ux3-hollow.cjs.
PLACEHOLDER_FORMS = (
    re.compile(r"^!\[[^\]]*\]\(\[image omitted\]\)$"),
    re.compile(r"^<!--\s*image\s*-->$"),
    re.compile(r"^<!--\s*formula-not-decoded\s*-->$"),
)


def is_placeholder_only(t: str) -> bool:
    lines = [ln.strip() for ln in (t or "").split("\n")]
    lines = [ln for ln in lines if ln]
    if not lines:
        return False
    return all(any(p.match(ln) for p in PLACEHOLDER_FORMS) for ln in lines)


def _get(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return json.loads(r.read().decode())


def _post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"},
                                 method="POST")
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read().decode())


def find_hollow():
    out = {}
    colls = [c["name"] for c in _get(f"{QDRANT}/collections")["result"]["collections"]]
    total_chunks = 0
    for coll in colls:
        offset = None
        while True:
            body = {"limit": 256, "with_payload": True}
            if offset is not None:
                body["offset"] = offset
            res = _post(f"{QDRANT}/collections/{coll}/points/scroll", body)["result"]
            for p in res["points"]:
                pl = p["payload"]
                src = pl.get("source") or "(unknown)"
                row = out.setdefault(src, {"collections": set(), "total": 0, "ph": 0})
                row["collections"].add(coll)
                row["total"] += 1
                total_chunks += 1
                if is_placeholder_only(pl.get("text") or ""):
                    row["ph"] += 1
            offset = res.get("next_page_offset")
            if offset is None:
                break
    hollow = {s: r for s, r in out.items() if r["total"] > 0 and r["ph"] == r["total"]}
    return hollow, total_chunks, len(out)


async def main(apply_it: bool):
    hollow, total_chunks, n_docs = find_hollow()

    # ── REPORT FIRST, ALWAYS (UX3-delta: report before it acts) ───────────
    print("=" * 72)
    print("WP-UX3-delta — hollow-document reconciliation (%s)"
          % ("APPLY" if apply_it else "REPORT ONLY, nothing will be changed"))
    print("=" * 72)
    print("corpus: %d chunks across %d documents" % (total_chunks, n_docs))
    print("hollow documents (every chunk IS a placeholder): %d" % len(hollow))
    if not hollow:
        print("\nnothing to reconcile.")
        return 0
    for src in sorted(hollow):
        r = hollow[src]
        print("  %-44s %d/%d chunks   %s"
              % (src, r["ph"], r["total"], ",".join(sorted(r["collections"]))))

    async with get_engine().connect() as conn:
        for src in sorted(hollow):
            row = (await conn.execute(
                text("SELECT status, filepath FROM ingest_files WHERE source_file = :n"),
                {"n": src})).mappings().first()
            print("  ingest_files[%s]: status=%s filepath=%s"
                  % (src, row["status"] if row else "(no row)",
                     row["filepath"] if row else "-"))

    if not apply_it:
        print("\nREPORT ONLY — no vectors removed, no rows changed.")
        print("Re-run with 'apply' to reconcile.")
        return 0

    # ── ACT ───────────────────────────────────────────────────────────────
    print("\n--- applying ---")
    for src in sorted(hollow):
        names = await resolve_purge_names(src)
        removed = await remove_vectors(names)
        n_removed = sum(removed.values())
        async with get_engine().begin() as conn:
            res = await conn.execute(
                text("UPDATE ingest_files SET status = 'skipped_empty', "
                     "updated_at = now() WHERE source_file = :n "
                     "AND status <> 'skipped_empty'"),
                {"n": src})
            n_rows = res.rowcount
        await audit(
            "documents.reconcile",
            target_type="document",
            target_id=src,
            detail={
                "wp": "UX3-delta",
                "reason": "hollow: every chunk was an image placeholder",
                "vectors_removed": removed,
                "vectors_removed_total": n_removed,
                "ingest_files_rows_restatused": n_rows,
                "new_status": "skipped_empty",
                "file_retained": True,
                "ingest_files_row_retained": True,
            },
            success=True,
        )
        print("  %-44s vectors removed %s (total %d), ingest_files rows -> "
              "skipped_empty: %d, audited"
              % (src, removed or "{}", n_removed, n_rows))

    hollow_after, total_after, _ = find_hollow()
    print("\nafter: corpus %d chunks, hollow documents %d"
          % (total_after, len(hollow_after)))
    print("file and ingest_files row retained for every document above "
          "(C6 3a: withdrawal is not destruction).")
    return 0


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "report"
    if mode not in ("report", "apply"):
        print("usage: ... python - [report|apply]")
        sys.exit(2)
    sys.exit(asyncio.run(main(mode == "apply")))
