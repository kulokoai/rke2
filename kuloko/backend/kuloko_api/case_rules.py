"""WP-AC5a — the pure rules of restricted cases (no database, no I/O).

docs/WP-AC5_RestrictedCases_Kickoff.md §3; AC0 design §3.1, §3.3, §5 (b), (g).

Kept apart from the routers so they can be tested without a stack
(backend/tests/test_cases.py):

- handles: random, unique, NOT sequential (`RC-` + characters from an
  alphabet with no 0/O, 1/I/L look-alikes), so a handle says nothing about how
  many cases exist or which came first;
- the label-gap warning (Q-17): which members would not see a document at a
  given level and labels, and what each one lacks;
- the subject guard (Q-18): a subject can never be a member;
- the custodian's audit mask (Q-15): a case-scoped row with its document
  names replaced by the case handle.
"""

from __future__ import annotations

import re
import secrets

HANDLE_PREFIX = "RC-"
HANDLE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
HANDLE_LENGTH = 5
HANDLE_RE = re.compile(rf"^{HANDLE_PREFIX}[{HANDLE_ALPHABET}]{{4,6}}$")


def new_handle(length: int = HANDLE_LENGTH) -> str:
    """A fresh random handle, e.g. RC-7F3KQ. The caller retries on the
    (31^5 ≈ 28.6M to one) collision against the unique index."""
    return HANDLE_PREFIX + "".join(secrets.choice(HANDLE_ALPHABET) for _ in range(length))


def is_handle(value: str | None) -> bool:
    """Well-formed handle? A malformed one gets the same 404 as a missing case."""
    return bool(value) and HANDLE_RE.match(value) is not None


def subject_conflicts(member_ids, subject_ids) -> set[str]:
    """Q-18: the people named both as members and as subjects (must be empty)."""
    return {str(m) for m in member_ids} & {str(s) for s in subject_ids}


def label_gap(members: list[dict], level: dict, labels: list[dict]) -> list[dict]:
    """Q-17 / AC0 §5 (g): the members who would NOT see a document at `level`
    with `labels`, each with what they lack (the level's display label first,
    then each missing label in the order given).

    members: [{"name": str, "levels": set of level codes held,
               "labels": set of label ids held (labels only, no case tokens)}]
    level:   {"code": str, "label": str}
    labels:  [{"id": str, "label": str}]
    """
    out = []
    for m in members:
        lacks = []
        if level["code"] not in m["levels"]:
            lacks.append(level["label"])
        lacks.extend(lab["label"] for lab in labels if str(lab["id"]) not in m["labels"])
        if lacks:
            out.append({"user": m["name"], "lacks": lacks})
    return out


# Detail keys whose values name a document (the audit writers' vocabulary).
_NAME_KEYS = frozenset({
    "filename", "display_name", "document", "document_name", "documents",
    "source_document_name", "source", "sources", "replace", "names", "copy_of",
})


def mask_scoped_row(item: dict, handle_text: str) -> dict:
    """Q-15: a case-scoped audit row as a custodian (not a member) sees it —
    document names in target_id and detail replaced by the case handle.
    Members see rows unmasked; everyone else never receives the row."""
    out = dict(item)
    names: set[str] = set()
    if out.get("target_type") == "document" and out.get("target_id"):
        names.add(str(out["target_id"]))
        out["target_id"] = handle_text
    if "target_display_name" in out:
        out["target_display_name"] = handle_text
    detail = out.get("detail")
    if isinstance(detail, dict):
        _collect(detail, names)
        out["detail"] = _mask(detail, names, handle_text)
    elif isinstance(detail, str) and names:
        for n in sorted(names, key=len, reverse=True):
            detail = detail.replace(n, handle_text)
        out["detail"] = detail
    return out


def _collect(value, names: set[str]) -> None:
    if isinstance(value, dict):
        for k, v in value.items():
            if k in _NAME_KEYS:
                if isinstance(v, str) and v:
                    names.add(v)
                elif isinstance(v, list):
                    names.update(x for x in v if isinstance(x, str) and x)
            _collect(v, names)
    elif isinstance(value, list):
        for v in value:
            _collect(v, names)


def _mask(value, names: set[str], handle: str):
    if isinstance(value, dict):
        return {k: (_blank(v, handle) if k in _NAME_KEYS else _mask(v, names, handle))
                for k, v in value.items()}
    if isinstance(value, list):
        return [_mask(v, names, handle) for v in value]
    if isinstance(value, str):
        if value in names:
            return handle
        for n in sorted(names, key=len, reverse=True):
            if len(n) >= 3 and n in value:
                value = value.replace(n, handle)
        return value
    return value


def _blank(value, handle: str):
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, list):
        return [handle for _ in value]
    if isinstance(value, (str, int, float)):
        return handle
    return handle
