"""WP-UX3 corpus probe — run inside kuloko-api:

    docker exec -i kuloko-api python - <subcommand> [args] < tests/ux3_qdrant_probe.py

THE detection rule, in one place. UX3-gamma: a chunk is a placeholder iff its
text, trimmed, IS a placeholder (anchored per non-empty line — a chunk holding
a placeholder AND prose never matches); a document is hollow iff EVERY one of
its chunks is one. This mirrors the flow-side ux3IsPlaceholderOnly() installed
by scripts/patch-flows-ux3-hollow.cjs; the two must agree, and the checkpoint's
line 1 is what proves they do on live output.

The short '![Image]([image omitted])' form is OURS, not Docling's: Docling runs
image_export_mode = EMBEDDED and emits a base64 data URI, which the flow's
extract+chunk step rewrites. The <!-- ... --> forms are docling-core's own
markers, carried defensively for the day that configuration changes.

Subcommands
    hollow [<skip-prefix>]      every hollow document in every collection
    doc <name> [<name>...]      per-document {total, placeholder_only}
    placeholders [<skip-prefix>]  corpus-wide count of placeholder-ONLY chunks

<skip-prefix> drops source names starting with it. The checkpoint passes its
own run-scoped fixture prefix: acceptance line 4's fixture is a legitimately
indexed document that CONTAINS one placeholder-only chunk, so it would
otherwise make line 6's corpus assertion fail for the right reason at the
wrong time.

Output is JSON on stdout so callers can assert on it without parsing prose.
"""

import json
import re
import sys
import urllib.request

QDRANT = "http://qdrant:6333"

PLACEHOLDER_FORMS = (
    re.compile(r"^!\[[^\]]*\]\(\[image omitted\]\)$"),
    re.compile(r"^<!--\s*image\s*-->$"),
    re.compile(r"^<!--\s*formula-not-decoded\s*-->$"),
)


def is_placeholder_only(text: str) -> bool:
    lines = [ln.strip() for ln in (text or "").split("\n")]
    lines = [ln for ln in lines if ln]
    if not lines:
        return False
    return all(any(p.match(ln) for p in PLACEHOLDER_FORMS) for ln in lines)


def _get(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return json.loads(r.read().decode())


def _post(url, body):
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read().decode())


def collections():
    return [c["name"] for c in _get(f"{QDRANT}/collections")["result"]["collections"]]


def scroll(coll):
    offset = None
    while True:
        body = {"limit": 256, "with_payload": True}
        if offset is not None:
            body["offset"] = offset
        res = _post(f"{QDRANT}/collections/{coll}/points/scroll", body)["result"]
        for p in res["points"]:
            yield p["payload"]
        offset = res.get("next_page_offset")
        if offset is None:
            return


def tally():
    """source -> {collection: str, total: int, placeholder_only: int}"""
    out = {}
    for coll in collections():
        for pl in scroll(coll):
            src = pl.get("source") or "(unknown)"
            row = out.setdefault(src, {"collections": set(), "total": 0,
                                       "placeholder_only": 0})
            row["collections"].add(coll)
            row["total"] += 1
            if is_placeholder_only(pl.get("text") or ""):
                row["placeholder_only"] += 1
    for row in out.values():
        row["collections"] = sorted(row["collections"])
    return out


def main(argv):
    cmd = argv[0] if argv else "hollow"
    t = tally()

    if cmd == "hollow":
        skip = argv[1] if len(argv) > 1 else None
        sel = {s: r for s, r in t.items() if not (skip and s.startswith(skip))}
        hollow = {s: r for s, r in sel.items()
                  if r["total"] > 0 and r["placeholder_only"] == r["total"]}
        print(json.dumps({"count": len(hollow), "documents": hollow,
                          "skipped_prefix": skip,
                          "corpus_chunks": sum(r["total"] for r in t.values())},
                         indent=2, sort_keys=True))
    elif cmd == "doc":
        want = argv[1:]
        print(json.dumps(
            {n: t.get(n, {"collections": [], "total": 0, "placeholder_only": 0})
             for n in want}, indent=2, sort_keys=True))
    elif cmd == "placeholders":
        skip = argv[1] if len(argv) > 1 else None
        sel = {s: r for s, r in t.items() if not (skip and s.startswith(skip))}
        print(json.dumps(
            {"placeholder_only_chunks": sum(r["placeholder_only"] for r in sel.values()),
             "corpus_chunks": sum(r["total"] for r in sel.values()),
             "skipped_prefix": skip}, indent=2))
    else:
        print(json.dumps({"error": f"unknown subcommand {cmd!r}"}))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
