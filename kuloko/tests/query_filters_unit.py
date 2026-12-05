"""Pure unit tests for advanced query filters (no DB).

Run from repo root if kuloko_api is on PYTHONPATH, or inside the api
container:

    python tests/query_filters_unit.py
    docker exec -i kuloko-api python - < tests/query_filters_unit.py

WP-AC3a: changed on purpose (A-14) — resolve_allowed_sources takes a held
level set, not a rank. OLD: `clearance_rank=50` (above every rung, so every
level visible). NEW: `levels=` a Levels holding every level (ranks 0-3). WHY:
levels are tags (Q-3); the fake connection ignores the parameter either way,
so the Python rule pinned here is unchanged.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from kuloko_api.query_filters import (  # noqa: E402
    apply_filters_to_points,
    has_any_filter_input,
    normalize_term_filters,
    parse_term_list,
    recap_points,
    source_basename,
)


def point(source: str, text: str = "") -> dict:
    return {"payload": {"source": source, "text": text}}


def fail(msg: str) -> None:
    raise SystemExit(f"FAIL: {msg}")


def main() -> None:
    assert parse_term_list("invoice,  Q4 Report , ,foo") == [
        "invoice", "q4 report", "foo"
    ], "term split"
    assert parse_term_list("Sales, sales, SALES") == ["sales"], "dedupe"
    assert parse_term_list("  , ,") == [], "blank"
    raw = ",".join(f"term{i}" for i in range(30))
    assert len(parse_term_list(raw)) == 20, "cap"

    assert has_any_filter_input(None) is False
    assert has_any_filter_input({}) is False
    assert has_any_filter_input({"filenames": "  ,  "}) is False
    assert has_any_filter_input({"filenames": "invoice"}) is True
    assert has_any_filter_input({"ingested_from": "2026-01-01"}) is True

    nf = normalize_term_filters({"filenames": "Invoice, q4 report", "contents": "churn"})
    assert nf == {
        "filename_terms": ["invoice", "q4 report"],
        "content_terms": ["churn"],
    }, nf

    pts = [
        point("invoices-2026.csv", "net revenue was up"),
        point("notes.txt", "unrelated"),
        point("report-page-0004.pdf", "q4 report body"),
        point("secret-compartment.pdf", "invoice leaked"),
    ]
    filtered = apply_filters_to_points(pts, {"filename_terms": ["invoice"]})
    assert [p["payload"]["source"] for p in filtered] == ["invoices-2026.csv"], (
        "filename filter"
    )

    filtered = apply_filters_to_points(pts, {"content_terms": ["revenue"]})
    assert [p["payload"]["source"] for p in filtered] == ["invoices-2026.csv"], (
        "content filter"
    )

    filtered = apply_filters_to_points(
        pts, {"allowed_sources": ["report.pdf"]}
    )
    assert [p["payload"]["source"] for p in filtered] == ["report-page-0004.pdf"], (
        "split-pdf child of allow-list"
    )

    # Empty allow-list means zero hits (date range matched nothing visible).
    filtered = apply_filters_to_points(pts, {"allowed_sources": []})
    assert filtered == [], "empty allow-list is zero hits, not unfiltered"

    # Hidden names never appear in allowed_sources; applying that list
    # must not keep a hit whose basename was omitted (D4).
    visible_only = apply_filters_to_points(
        pts, {"allowed_sources": ["invoices-2026.csv"]}
    )
    names = [p["payload"]["source"] for p in visible_only]
    assert "secret-compartment.pdf" not in names, "D4: omitted name cannot survive"

    recapped = recap_points(pts, 2)
    assert len(recapped) == 2
    assert recap_points(pts, None) == pts

    assert source_basename("folder/Invoice.PDF") == "invoice.pdf"

    captured_checks()
    print("query_filters_unit: PASS")


def captured_checks() -> None:
    """WP-V3a: photo capture-time filter (camera wall clock)."""
    import asyncio
    from datetime import datetime

    from kuloko_api import query_filters as qf

    # Boundaries: a day is the whole day; a minute's `to` covers that minute.
    assert qf.parse_local_boundary("2026-10-18", "from") == datetime(2026, 10, 18, 0, 0)
    assert qf.parse_local_boundary("2026-10-18", "to").hour == 23
    assert qf.parse_local_boundary("2026-10-18T17:00", "from") == datetime(2026, 10, 18, 17, 0)
    to = qf.parse_local_boundary("2026-10-18T21:00", "to")
    assert (to.hour, to.minute, to.second) == (21, 0, 59), to
    assert qf.parse_local_boundary("2026-10-18 17:00", "from") is None, "space form refused"
    assert qf.parse_local_boundary("2026-13-40T99:99", "from") is None, "impossible date"
    assert qf.parse_local_boundary("2026-10-18", "from").tzinfo is None, "naive, no zone"

    assert has_any_filter_input({"captured_from": "2026-10-18T17:00"}) is True
    assert has_any_filter_input({"captured_to": "garbage"}) is False

    evening = qf.parse_captured_range({"captured_from": "2026-10-18T17:00",
                                       "captured_to": "2026-10-18T21:00"})
    assert qf._in_local_range(datetime(2026, 10, 18, 19, 42), evening)
    assert not qf._in_local_range(datetime(2026, 10, 18, 16, 59), evening)
    assert not qf._in_local_range(datetime(2026, 10, 18, 21, 1), evening)
    assert not qf._in_local_range(None, evening), "no capture time never matches"
    assert qf._in_local_range(None, None), "no capture filter -> unaffected"

    # resolve_allowed_sources over a fake connection: the SQL shape is
    # verified live by docs/checkpoint_wp_v3a.sh; this pins the Python rule.
    created = datetime(2026, 10, 19, 12, 0)

    class Result:
        def __init__(self, rows):
            self.rows = rows

        def mappings(self):
            return self

        def all(self):
            return self.rows

    class Conn:
        async def execute(self, *_a, **_k):
            return Result([
                {"document_name": "van.jpg", "created_at": created,
                 "capture_local": datetime(2026, 10, 18, 19, 42)},
                {"document_name": "morning.jpg", "created_at": created,
                 "capture_local": datetime(2026, 10, 18, 8, 5)},
                {"document_name": "unknown.png", "created_at": created,
                 "capture_local": None},
                {"document_name": "report.pdf", "created_at": created,
                 "capture_local": None},
                {"document_name": "hidden-van.jpg", "created_at": created,
                 "capture_local": datetime(2026, 10, 18, 19, 50)},
            ])

    async def no_hidden(_conn, _compartments):
        return {"hidden-van.jpg"}

    # WP-AC3a: every level held (was clearance_rank=50, above every rung).
    from kuloko_api.levels import Levels
    ALL_LEVELS = Levels(tuple(
        {"id": str(i), "code": c, "rank": i, "display_label": c,
         "collection_name": "rag-" + c.lower().replace("_", "-"),
         "legacy_collections": []}
        for i, c in enumerate(("UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B",
                               "PROTECTED_C"))))
    assert ALL_LEVELS.ranks == [0, 1, 2, 3]

    real = qf.hidden_document_names
    qf.hidden_document_names = no_hidden
    try:
        allowed = asyncio.run(qf.resolve_allowed_sources(
            Conn(), {"captured_from": "2026-10-18T17:00",
                     "captured_to": "2026-10-18T21:00"},
            levels=ALL_LEVELS, compartments=frozenset()))  # was clearance_rank=50
        assert allowed == ["van.jpg"], allowed
        allowed = asyncio.run(qf.resolve_allowed_sources(
            Conn(), {"captured_from": "2026-10-18", "ingested_to": "2026-10-01"},
            levels=ALL_LEVELS, compartments=frozenset()))  # was clearance_rank=50
        assert allowed == [], "capture AND added-date both apply"
        allowed = asyncio.run(qf.resolve_allowed_sources(
            Conn(), {"ingested_from": "2026-10-19"},
            levels=ALL_LEVELS, compartments=frozenset()))  # was clearance_rank=50
        assert "report.pdf" in allowed and "unknown.png" in allowed, (
            "without a capture filter, photos with no capture time are unaffected")
    finally:
        qf.hidden_document_names = real


if __name__ == "__main__":
    main()
