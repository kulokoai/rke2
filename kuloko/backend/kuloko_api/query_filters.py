"""Advanced query filters — normalize composer input and apply to hits.

The UI sends raw comma-separated terms and ISO dates. This module:
  - parses terms the same way as ui/src/lib/query/advancedFilters.ts
  - resolves date ranges against document_classifications.created_at, and
    (WP-V3a) a photo's capture time against media_assets.capture_local, both
    AFTER subtracting names the caller must not see (clearance rank +
    hidden_document_names)
  - filters already-retrieved Qdrant points (filename / content / allow-list)

An empty allowed_sources list is meaningful: the date range matched nothing
the caller may see, so retrieval must yield zero hits (D4: a hidden match
looks the same as no match).
"""

from __future__ import annotations

import re
from datetime import datetime, time, timezone
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from .compartments import hidden_document_names, name_hidden

MAX_FILTER_TERMS = 20
MAX_TERM_LENGTH = 64
MAX_ALLOWED_SOURCES = 800
ISO_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def parse_term_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    seen: set[str] = set()
    terms: list[str] = []
    for piece in raw.split(","):
        term = " ".join(piece.strip().split()).lower()[:MAX_TERM_LENGTH]
        if not term or term in seen:
            continue
        seen.add(term)
        terms.append(term)
        if len(terms) >= MAX_FILTER_TERMS:
            break
    return terms


def parse_date_boundary(raw: str | None, boundary: str) -> datetime | None:
    value = (raw or "").strip()
    if not ISO_DAY.match(value):
        return None
    try:
        day = datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        return None
    if boundary == "from":
        return datetime.combine(day, time.min, tzinfo=timezone.utc)
    return datetime.combine(day, time.max, tzinfo=timezone.utc)


ISO_LOCAL_MINUTE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")


def parse_local_boundary(raw: str | None, boundary: str) -> datetime | None:
    """WP-V3a: a NAIVE wall-clock boundary for capture time — a day
    (YYYY-MM-DD, whole day) or a minute (YYYY-MM-DDTHH:MM, the browser's
    datetime-local shape; a `to` minute is inclusive of that minute)."""
    value = (raw or "").strip()
    if ISO_LOCAL_MINUTE.match(value):
        try:
            dt = datetime.strptime(value, "%Y-%m-%dT%H:%M")
        except ValueError:
            return None
        return dt if boundary == "from" else dt.replace(second=59, microsecond=999999)
    day = parse_date_boundary(value, boundary)
    return day.replace(tzinfo=None) if day else None


def parse_captured_range(input_obj: dict | None) -> dict | None:
    if not input_obj:
        return None
    start = parse_local_boundary(input_obj.get("captured_from"), "from")
    end = parse_local_boundary(input_obj.get("captured_to"), "to")
    if start is None and end is None:
        return None
    return {"from": start, "to": end}


def _in_local_range(local: datetime | None, rng: dict | None) -> bool:
    """Capture-time test on the camera's wall clock. A photo with no known
    capture time never matches a capture filter — it is not silently
    treated as 'any time'."""
    if not rng:
        return True
    if local is None:
        return False
    start, end = rng.get("from"), rng.get("to")
    return not ((start and local < start) or (end and local > end))


def parse_date_range(input_obj: dict | None, prefix: str) -> dict | None:
    if not input_obj:
        return None
    start = parse_date_boundary(input_obj.get(f"{prefix}_from"), "from")
    end = parse_date_boundary(input_obj.get(f"{prefix}_to"), "to")
    if start is None and end is None:
        return None
    return {"from": start, "to": end}


def has_any_filter_input(input_obj: dict | None) -> bool:
    if not input_obj:
        return False
    return bool(
        parse_term_list(input_obj.get("filenames"))
        or parse_term_list(input_obj.get("contents"))
        or parse_date_range(input_obj, "created")
        or parse_date_range(input_obj, "modified")
        or parse_date_range(input_obj, "ingested")
        or parse_captured_range(input_obj)
    )


def source_basename(value: str | None) -> str:
    trimmed = (value or "").strip().lower()
    if not trimmed:
        return ""
    slash = trimmed.rfind("/")
    return trimmed[slash + 1 :] if slash >= 0 else trimmed


def _in_range(ts: datetime | None, rng: dict | None) -> bool:
    if not rng:
        return True
    if ts is None:
        return False
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    start, end = rng.get("from"), rng.get("to")
    if start and ts < start:
        return False
    if end and ts > end:
        return False
    return True


def normalize_term_filters(input_obj: dict | None) -> dict:
    """filename_terms / content_terms only (dates resolved separately)."""
    out: dict[str, Any] = {}
    fn = parse_term_list((input_obj or {}).get("filenames"))
    ct = parse_term_list((input_obj or {}).get("contents"))
    if fn:
        out["filename_terms"] = fn
    if ct:
        out["content_terms"] = ct
    return out


async def resolve_allowed_sources(
    conn: AsyncConnection,
    input_obj: dict,
    *,
    levels,
    compartments: frozenset[str],
) -> list[str] | None:
    """Return allowed_sources or None if no date filter is active.

    Empty list = date filter matched no visible documents.
    """
    created = parse_date_range(input_obj, "created")
    modified = parse_date_range(input_obj, "modified")
    ingested = parse_date_range(input_obj, "ingested")
    captured = parse_captured_range(input_obj)
    if not (created or modified or ingested or captured):
        return None

    hidden = await hidden_document_names(conn, compartments)
    # WP-V3a: capture time joins on the same visible set — the clearance
    # and compartment subtraction below applies to it unchanged.
    rows = (
        await conn.execute(
            text(
                "SELECT dc.document_name, dc.created_at, ma.capture_local "
                "FROM document_classifications dc "
                "JOIN classifications c ON c.id = dc.classification_id "
                "LEFT JOIN media_assets ma ON ma.document_name = dc.document_name "
                "WHERE c.rank = ANY(:ranks)"
            ),
            {"ranks": levels.ranks},
        )
    ).mappings().all()

    allowed: list[str] = []
    seen: set[str] = set()
    for row in rows:
        name = (row["document_name"] or "").strip()
        if not name:
            continue
        if name_hidden(name, hidden):
            continue
        ts = row["created_at"]
        if not (
            _in_range(ts, created)
            and _in_range(ts, modified)
            and _in_range(ts, ingested)
            and _in_local_range(row["capture_local"], captured)
        ):
            continue
        base = source_basename(name)
        if base and base not in seen:
            seen.add(base)
            allowed.append(base)
            if len(allowed) >= MAX_ALLOWED_SOURCES:
                break
    return allowed


def apply_filters_to_points(points: list[dict], filters: dict | None) -> list[dict]:
    if not filters:
        return points
    results = list(points)
    fn_terms = filters.get("filename_terms") or []
    ct_terms = filters.get("content_terms") or []
    allowed = filters.get("allowed_sources")

    if fn_terms:
        results = [
            p for p in results
            if any(t in source_basename((p.get("payload") or {}).get("source"))
                   for t in fn_terms)
        ]
    if ct_terms:
        results = [
            p for p in results
            if any(
                t in ((p.get("payload") or {}).get("text") or "").lower()
                for t in ct_terms
            )
        ]
    if isinstance(allowed, list):
        allow_norm = [source_basename(a) for a in allowed]
        results = [p for p in results if _source_allowed(
            source_basename((p.get("payload") or {}).get("source")),
            allow_norm,
        )]
    return results


def _stem(name: str) -> str:
    return re.sub(r"\.[a-z0-9]{1,8}$", "", name, flags=re.I)


def _source_allowed(src: str, allow_norm: list[str]) -> bool:
    src_stem = _stem(src)
    for allowed in allow_norm:
        a_stem = _stem(allowed)
        if src == allowed or src_stem == a_stem or src_stem.startswith(a_stem + "-page-"):
            return True
    return False


def recap_points(points: list[dict], final_k: int | None) -> list[dict]:
    if final_k and final_k > 0 and len(points) > final_k:
        return points[:final_k]
    return points
