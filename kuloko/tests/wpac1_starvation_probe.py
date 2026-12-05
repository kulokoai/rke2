"""WP-AC1 T-9 "before" probe: does a big hidden document crowd a visible one out of search?

Run inside kuloko-api, on the Compose stack (never concurrently with the suite):

    docker exec -i -e AC1_RUN_ID=t9b$(date +%s) kuloko-api python - [all|seed|probe|cleanup] \
        < tests/wpac1_starvation_probe.py

`all` (the default) seeds, probes and ALWAYS cleans up (try/finally). The others exist for
debugging; a `seed` without `cleanup` leaves run-scoped rows and points behind.

WHAT IT TESTS (WP-AC0 assumptions §3; AC1 brief §1, §8.2). Today the compartment filter runs
AFTER retrieval (`_drop_uncovered`, retrieval.py), and each collection is fetched only
`retrieval_top_k` deep per leg. If more hidden chunks than that outrank the best visible chunk
on BOTH legs, the visible document is never fetched, so a non-member gets nothing where a
pre-filter would have found it. That difference is the oracle AC1 exists to remove.

THE FIXTURE (run-scoped, prefix zz-smoke-ac1-, removed by cleanup):
- a compartment `zz-smoke-ac1-<rid>` (direct SQL, the fixture idiom of wpc1_compartment_setup.py:
  no audit row is written);
- HIDDEN `zz-smoke-ac1-hidden-<rid>.txt`: 45 short chunks about a fictional detective, mapped
  Protected B, tagged into the compartment;
- VISIBLE `zz-smoke-ac1-visible-<rid>.txt`: one roster chunk that names him once, mapped
  Protected B, untagged.
Points are embedded with the appliance's own dense and sparse embedders and upserted straight
into the Protected B collection, in the flow's point shape. That isolates the retrieval layer
from the pipeline: the defect lives in retrieval.py, not in ingest.

HOW IT MEASURES
- `classified_retrieve` runs for real, as a NON-MEMBER (empty compartment set) and as a MEMBER
  (the fixture compartment). The reranker is switched off **in this process only**, by patching
  `retrieval.rerank_enabled`, so the result is the candidate pool after the compartment drop.
  That keeps starvation separate from the reranker's own floors. The server is untouched.
- A COUNTERFACTUAL: the same per-leg Qdrant search, with a `must_not source = hidden` filter.
  This is what a pre-filter would fetch from that collection.

VERDICT (the last line of output)
- REPRODUCED      the non-member's pool lacks VISIBLE, but the counterfactual fetches it.
- NOT REPRODUCED  the non-member's pool contains VISIBLE: the post-filter did not starve here.
- INCONCLUSIVE    the positive control failed (the member's pool lacks HIDDEN), or even the
                  counterfactual misses VISIBLE (the fixture is too weak to tell).
Output is JSON lines, then one `VERDICT:` line.

WP-AC3a: changed on purpose (A-14). OLD: `classified_retrieve(QUERY, lvl["rank"], ...)`, a
rank meaning "every collection at or below Protected B". NEW: a `levels.Levels` holding every
level at or below Protected B (`held_up_to`), because `classified_retrieve` takes a held set
now (levels are tags, Q-3). Same collections searched, so the probe measures the same thing.
"""

import asyncio
import json
import os
import sys
import uuid

from sqlalchemy import text

from kuloko_api import retrieval
from kuloko_api.config import get_settings
from kuloko_api.db import get_engine
from kuloko_api.levels import Levels, ladder, ladder_up_to

RID = os.environ.get("AC1_RUN_ID", "local")
COMP_KEY = f"zz-smoke-ac1-{RID}"
HIDDEN = f"zz-smoke-ac1-hidden-{RID}.txt"
VISIBLE = f"zz-smoke-ac1-visible-{RID}.txt"
NAMES = [HIDDEN, VISIBLE]
LEVEL = "PROTECTED_B"
SUBJECT = "Detective Arlo Quenby"
QUERY = f"What is known about {SUBJECT}?"
HIDDEN_CHUNKS = 45  # comfortably more than the default retrieval_top_k (30)

_OPENERS = ["Complaint intake note", "Interview summary", "Evidence log entry",
            "Timeline entry", "Investigator memo"]
_FACTS = [
    "was seen leaving the property room after hours",
    "signed out a seized laptop that was never logged back in",
    "is alleged to have contacted a witness off the record",
    "submitted overtime for a shift he did not work",
    "was named in an anonymous complaint about evidence handling",
    "declined to answer questions about the missing exhibit",
    "had access to the locker where the cash was stored",
    "was flagged by the duty sergeant for an unexplained absence",
    "is linked by phone records to the informant",
]


def hidden_chunks() -> list[str]:
    out = []
    for i in range(HIDDEN_CHUNKS):
        opener = _OPENERS[i % len(_OPENERS)]
        fact = _FACTS[i % len(_FACTS)]
        out.append(f"{opener} {i + 1}: {SUBJECT} {fact}. Follow-up on {SUBJECT} is required.")
    return out


def visible_chunk() -> str:
    return ("Shift roster, week 44. Day shift: Constable M. Ortiz, Sergeant P. Lam, "
            f"{SUBJECT}, Constable R. Singh. Night shift: Constable D. Moreau, Constable "
            "T. Becker. Parking passes renewed; overtime approvals pending with payroll.")


def emit(obj):
    print(json.dumps(obj, sort_keys=True), flush=True)


async def level_row(conn):
    row = (await conn.execute(text(
        "SELECT id, rank, collection_name FROM classifications WHERE code = :c"),
        {"c": LEVEL})).first()
    if row is None:
        raise SystemExit(f"classification {LEVEL} not found")
    return {"id": str(row[0]), "rank": int(row[1]), "collection": row[2]}


async def held_up_to(code: str) -> Levels:
    """WP-AC3a: every level at or below `code`, as a held set (what the old rank meant)."""
    async with get_engine().connect() as conn:
        return Levels(tuple(ladder_up_to(await ladder(conn), code)))


async def qdrant(method: str, path: str, body: dict) -> dict:
    s = get_settings()
    resp = await retrieval.get_retrieval_client().request(
        method, f"{s.qdrant_url}{path}", json=body)
    resp.raise_for_status()
    return resp.json()


def point_id(source: str, idx: int) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"kuloko-ac1-probe:{source}:{idx}"))


async def seed():
    async with get_engine().begin() as conn:
        lvl = await level_row(conn)
        comp_id = (await conn.execute(text(
            "INSERT INTO compartments (key, label) VALUES (:k, :l) "
            "ON CONFLICT (key) DO UPDATE SET active = true RETURNING id"),
            {"k": COMP_KEY, "l": f"AC1 probe {RID}"})).scalar_one()
        for name in NAMES:
            await conn.execute(text(
                "INSERT INTO document_classifications (document_name, classification_id) "
                "VALUES (:n, :c) ON CONFLICT (document_name) DO UPDATE SET "
                "classification_id = EXCLUDED.classification_id"),
                {"n": name, "c": lvl["id"]})
        # WP-AC4a: document_labels (document_compartments is frozen; this runs
        # as the app role). Same end state: HIDDEN carries exactly this label.
        await conn.execute(text(
            "DELETE FROM document_labels WHERE document_name = :n AND compartment_id <> :c"),
            {"n": HIDDEN, "c": str(comp_id)})
        await conn.execute(text(
            "INSERT INTO document_labels (document_name, compartment_id) "
            "VALUES (:n, :c) ON CONFLICT DO NOTHING"),
            {"n": HIDDEN, "c": str(comp_id)})

    points = []
    docs = [(HIDDEN, hidden_chunks()), (VISIBLE, [visible_chunk()])]
    for source, chunks in docs:
        for idx, chunk in enumerate(chunks):
            dense, _ = await retrieval._embed_dense(chunk)
            sparse = await retrieval._embed_sparse(chunk)
            vector = {"": dense}
            if sparse and sparse["indices"]:
                vector["sparse"] = sparse
            points.append({
                "id": point_id(source, idx),
                "vector": vector,
                "payload": {"text": chunk, "source": source, "chunk_index": idx,
                            "chunk_type": "fragment", "parser": "ac1-probe",
                            "document_name": source},
            })
    await qdrant("PUT", f"/collections/{lvl['collection']}/points?wait=true",
                 {"points": points})
    emit({"step": "seed", "compartment_id": str(comp_id), "collection": lvl["collection"],
          "points": len(points), "hidden_chunks": HIDDEN_CHUNKS})
    return str(comp_id), lvl


def sources(points: list[dict]) -> list[str]:
    return [(p.get("payload") or {}).get("source") or "" for p in points]


async def counterfactual(lvl, limit: int) -> dict:
    """Per-leg search in the fixture's collection with HIDDEN excluded up front: what a
    pre-filter would fetch. Also the VISIBLE chunk's unfiltered rank on each leg."""
    dense, _ = await retrieval._embed_dense(QUERY)
    sparse = await retrieval._embed_sparse(QUERY)
    excl = {"must_not": [{"key": "source", "match": {"value": HIDDEN}}]}
    out = {}
    legs = [("dense", {"query": dense})]
    if sparse and sparse["indices"]:
        legs.append(("sparse", {"query": sparse, "using": "sparse"}))
    for leg, q in legs:
        body = {**q, "limit": limit, "with_payload": True, "filter": excl}
        res = (await qdrant("POST", f"/collections/{lvl['collection']}/points/query",
                            body))["result"]["points"]
        wide = {**q, "limit": 200, "with_payload": True}
        allpts = (await qdrant("POST", f"/collections/{lvl['collection']}/points/query",
                               wide))["result"]["points"]
        rank = next((i + 1 for i, p in enumerate(allpts)
                     if (p.get("payload") or {}).get("source") == VISIBLE), None)
        out[leg] = {"visible_fetched_with_prefilter": VISIBLE in sources(res),
                    "visible_unfiltered_rank": rank}
    return out


async def probe(comp_id: str, lvl) -> str:
    s = get_settings()

    async def _no_rerank() -> bool:
        return False
    retrieval.rerank_enabled = _no_rerank  # this process only; the server is untouched

    held = await held_up_to(LEVEL)   # WP-AC3a: was lvl["rank"] (header)
    member = await retrieval.classified_retrieve(
        QUERY, held, compartments=frozenset({comp_id}))
    nonmember = await retrieval.classified_retrieve(
        QUERY, held, compartments=frozenset())
    cf = await counterfactual(lvl, s.retrieval_top_k)

    m_src, n_src = sources(member["points"]), sources(nonmember["points"])
    emit({"step": "probe", "query": QUERY, "retrieval_top_k": s.retrieval_top_k,
          "member": {"hidden_in_pool": HIDDEN in m_src, "visible_in_pool": VISIBLE in m_src,
                     "pool": len(m_src)},
          "nonmember": {"visible_in_pool": VISIBLE in n_src, "pool": len(n_src),
                        "compartment_dropped": nonmember.get("compartment_dropped")},
          "counterfactual": cf})

    if HIDDEN not in m_src:
        return "INCONCLUSIVE (positive control failed: the member's pool lacks the hidden document)"
    if VISIBLE in n_src:
        return "NOT REPRODUCED (the non-member's pool contains the visible document)"
    if any(leg["visible_fetched_with_prefilter"] for leg in cf.values()):
        return ("REPRODUCED (the non-member's pool lacks the visible document; "
                "a pre-filter would have fetched it)")
    return "INCONCLUSIVE (even the pre-filter counterfactual misses the visible document)"


async def cleanup():
    async with get_engine().begin() as conn:
        lvl = await level_row(conn)
        await conn.execute(text(
            "DELETE FROM document_labels WHERE document_name = ANY(:n)"), {"n": NAMES})  # WP-AC4a
        await conn.execute(text(
            "DELETE FROM document_classifications WHERE document_name = ANY(:n)"), {"n": NAMES})
        await conn.execute(text("DELETE FROM compartments WHERE key = :k"), {"k": COMP_KEY})
    await qdrant("POST", f"/collections/{lvl['collection']}/points/delete?wait=true",
                 {"filter": {"must": [{"key": "source", "match": {"any": NAMES}}]}})
    emit({"step": "cleanup", "ok": True, "names": NAMES, "compartment_key": COMP_KEY})


async def main(argv) -> int:
    cmd = argv[0] if argv else "all"
    try:
        if cmd == "seed":
            await seed()
        elif cmd == "cleanup":
            await cleanup()
        elif cmd in ("probe", "all"):
            if cmd == "probe":
                async with get_engine().connect() as conn:
                    lvl = await level_row(conn)
                    comp_id = str((await conn.execute(text(
                        "SELECT id FROM compartments WHERE key = :k"),
                        {"k": COMP_KEY})).scalar_one())
                print(f"VERDICT: {await probe(comp_id, lvl)}")
            else:
                try:
                    comp_id, lvl = await seed()
                    print(f"VERDICT: {await probe(comp_id, lvl)}")
                finally:
                    await cleanup()
        else:
            emit({"error": f"unknown subcommand {cmd!r}"})
            return 2
    finally:
        await retrieval.close_retrieval_client()
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
