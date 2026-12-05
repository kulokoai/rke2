"""WP-AC1 — the hidden set pushed into Qdrant, and the pieces around it.

No database and no Qdrant: the engine, the hidden-set lookup and the HTTP
client are replaced, and the tests read the request bodies that would have
been sent. The live behaviour (starvation gone, leaks closed) is proven by
docs/checkpoint_wp_ac1.sh and tests/wpac1_starvation_probe.py on a stack.
"""

import asyncio
import contextlib
import json
import re
from pathlib import Path

from kuloko_api import backfill_document_name as backfill
from levels_fixture import upto  # WP-AC3a: a held set, not a rank
from kuloko_api import faces, retrieval
from kuloko_api.compartments import qdrant_exclusion_filter
from kuloko_api.governance import parent_of
from kuloko_api.routers.ingestion import (PAGE_PARENT_RE, PAGE_PARENT_REPLACEMENT,
                                          visible_events_where)

CASES = json.loads(
    (Path(__file__).parent / "fixtures" / "document_name_cases.json").read_text("utf-8")
)["cases"]


# ── the helper ──────────────────────────────────────────────────────────────

def test_no_hidden_names_means_no_filter():
    assert qdrant_exclusion_filter(set()) is None


def test_hidden_names_become_one_sorted_must_not_clause():
    assert qdrant_exclusion_filter({"b.pdf", "a.pdf"}) == {
        "must_not": [{"key": "document_name", "match": {"any": ["a.pdf", "b.pdf"]}}]
    }
    assert qdrant_exclusion_filter({"v.mp4"}, key="source")["must_not"][0]["key"] == "source"


# ── one naming rule everywhere ──────────────────────────────────────────────

def test_parent_of_matches_the_shared_table():
    for source, expected in CASES:
        assert parent_of(source) == expected, source


def test_postgres_page_pattern_matches_the_shared_table():
    # The events feed computes the parent in SQL with PAGE_PARENT_RE (flag 'i').
    # For this pattern Postgres's regex and Python's agree, so this pins the SQL
    # form to the same table as parent_of and the flow.
    py_replacement = PAGE_PARENT_REPLACEMENT.replace("\\1", r"\g<1>").replace("\\2", r"\g<2>")
    for source, expected in CASES:
        got = re.sub(PAGE_PARENT_RE, py_replacement, source, flags=re.IGNORECASE)
        assert got == expected, source


# ── retrieval: every request carries the filter ─────────────────────────────

class _FakeResponse:
    def __init__(self, body):
        self._body = body
        self.status_code = 200

    def raise_for_status(self):
        return None

    def json(self):
        return self._body


class _FakeClient:
    def __init__(self, points_by_url=None):
        self.calls = []
        self.points_by_url = points_by_url or {}

    async def post(self, url, json=None, **_):
        self.calls.append((url, json))
        points = self.points_by_url.get(url.rsplit("/", 1)[-1], [])
        if url.endswith("/points/scroll"):
            return _FakeResponse({"result": {"points": points}})
        return _FakeResponse({"result": {"points": points}})


class _FakeEngine:
    def connect(self):
        @contextlib.asynccontextmanager
        async def _cm():
            yield object()
        return _cm()


def _wire(monkeypatch, *, hidden, tags=None, points=None):
    client = _FakeClient({"query": points or []})
    audits = []

    async def allowed(_rank):
        return [{"collection": "rag-protected-b", "code": "PROTECTED_B", "rank": 2,
                 "display_label": "Protected B"}]

    async def no_policy(_key):
        return False

    async def hidden_names(_conn, _allowed):
        return set(hidden)

    async def doc_tags(_conn, _names):
        return dict(tags or {})

    async def dense(_q):
        return [0.1, 0.2], 3

    async def sparse(_q):
        return {"indices": [1], "values": [0.5]}

    async def no_rerank():
        return False

    async def record_audit(action, **kw):
        audits.append((action, kw))

    monkeypatch.setattr(retrieval, "get_retrieval_client", lambda: client)
    monkeypatch.setattr(retrieval, "get_engine", lambda: _FakeEngine())
    monkeypatch.setattr(retrieval, "allowed_collections", allowed)
    monkeypatch.setattr(retrieval, "policy_bool", no_policy)
    monkeypatch.setattr(retrieval, "hidden_document_names", hidden_names)
    monkeypatch.setattr(retrieval, "document_tags", doc_tags)
    monkeypatch.setattr(retrieval, "_embed_dense", dense)
    monkeypatch.setattr(retrieval, "_embed_sparse", sparse)
    monkeypatch.setattr(retrieval, "rerank_enabled", no_rerank)
    monkeypatch.setattr(retrieval, "audit", record_audit)
    return client, audits


def test_both_legs_carry_the_exclusion_filter(monkeypatch):
    client, _ = _wire(monkeypatch, hidden={"secret.pdf"})
    asyncio.run(retrieval.classified_retrieve("q", upto(2), compartments=frozenset()))
    bodies = [body for url, body in client.calls if url.endswith("/points/query")]
    assert len(bodies) == 2  # dense + sparse
    for body in bodies:
        assert body["filter"] == {
            "must_not": [{"key": "document_name", "match": {"any": ["secret.pdf"]}}]
        }


def test_no_hidden_documents_leaves_the_request_unchanged(monkeypatch):
    client, _ = _wire(monkeypatch, hidden=set())
    asyncio.run(retrieval.classified_retrieve("q", upto(2), compartments=frozenset()))
    for _url, body in client.calls:
        assert "filter" not in body


def test_the_billing_scroll_carries_the_filter_too(monkeypatch):
    client, _ = _wire(monkeypatch, hidden={"invoice-x.pdf"})
    asyncio.run(retrieval.classified_retrieve("what is the total amount billed", upto(2),
                                              compartments=frozenset()))
    scrolls = [body for url, body in client.calls if url.endswith("/points/scroll")]
    assert scrolls and all(
        b["filter"]["must_not"][0]["match"]["any"] == ["invoice-x.pdf"] for b in scrolls)


def test_a_post_filter_drop_is_audited_as_a_count_without_names(monkeypatch):
    leaked = {"id": "p1", "score": 0.9,
              "payload": {"source": "secret-page-2.pdf", "text": "t"}}
    _client, audits = _wire(monkeypatch, hidden={"secret.pdf"},
                            tags={"secret.pdf": frozenset({"comp-1"})}, points=[leaked])  # WP-AC4a: a label SET per name
    out = asyncio.run(retrieval.classified_retrieve("q", upto(2), compartments=frozenset()))
    assert out["points"] == [] and out["compartment_dropped"] >= 1
    misses = [kw for action, kw in audits if action == "access.prefilter_miss"]
    assert misses and set(misses[0]["detail"]) == {"dropped", "mode"}
    assert "secret" not in json.dumps(misses[0])


# ── faces: the same set, keyed on source ────────────────────────────────────

def test_face_filter_is_unchanged_without_hidden_documents():
    assert faces.access_filter(upto(2), frozenset({"c"})) == faces.access_filter(upto(2), frozenset({"c"}),
                                                                           frozenset())
    assert "must_not" not in faces.model_access_filter(upto(2), frozenset())


def test_face_filter_excludes_faces_of_hidden_documents():
    filt = faces.model_access_filter(upto(2), frozenset(), frozenset({"clip.mp4", "a.mp4"}))
    assert filt["must_not"] == [{"key": "source", "match": {"any": ["a.mp4", "clip.mp4"]}}]
    assert filt["must"][0]["key"] == "classification_code"  # AC3a: held levels; nothing else changed


# ── events feed: visibility is part of the query ────────────────────────────

def test_events_where_carries_clearance_and_hidden_clauses():
    where = visible_events_where(by_name=False)
    assert "= ANY(:hidden)" in where and ":rank" in where
    assert "e.display_name IS NOT NULL" in where
    assert ":n" not in where
    assert visible_events_where(by_name=True).startswith("e.display_name = :n AND ")


# ── backfill: grouped by governing document, dry run writes nothing ─────────

def _backfill_client(points):
    calls = []

    class Client:
        async def post(self, url, json=None, **_):
            calls.append((url, json))
            if url.endswith("/points/scroll"):
                return _FakeResponse({"result": {"points": points, "next_page_offset": None}})
            return _FakeResponse({"result": {"status": "acknowledged"}})

    return Client(), calls


def test_backfill_stamps_each_point_with_its_governing_document(monkeypatch):
    points = [{"id": 1, "payload": {"source": "r-page-1.pdf"}},
              {"id": 2, "payload": {"source": "r-page-2.pdf"}},
              {"id": 3, "payload": {"source": "notes.txt"}},
              {"id": 4, "payload": {}}]
    client, calls = _backfill_client(points)
    monkeypatch.setattr(backfill, "get_retrieval_client", lambda: client)
    row = asyncio.run(backfill.backfill("rag-protected-b", dry_run=False))
    writes = {tuple(sorted(b["points"])): b["payload"]["document_name"]
              for url, b in calls if url.endswith("/points/payload?wait=true")}
    assert writes == {(1, 2): "r.pdf", (3,): "notes.txt"}
    assert row == {"collection": "rag-protected-b", "missing": 4, "stamped": 3,
                   "unnamed": 1, "dry_run": False}
    scroll = next(b for url, b in calls if url.endswith("/points/scroll"))
    assert scroll["filter"] == {"must": [{"is_empty": {"key": "document_name"}}]}


def test_backfill_dry_run_writes_nothing(monkeypatch):
    client, calls = _backfill_client([{"id": 1, "payload": {"source": "a.pdf"}}])
    monkeypatch.setattr(backfill, "get_retrieval_client", lambda: client)
    row = asyncio.run(backfill.backfill("rag-docs", dry_run=True))
    assert row["missing"] == 1 and row["stamped"] == 0
    assert not [u for u, _ in calls if "payload" in u]
