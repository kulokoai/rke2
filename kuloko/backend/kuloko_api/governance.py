"""Phase A / WPA-1 — document governance metadata helpers.

Shared by the upload path (gateway.py, optional capture) and the admin-edit
path (documents.py, PATCH/reviewed). One upsert, one row shape, one
old->new change computation — so the D4 audit story is identical no matter
which door the edit came through.

Doctrine (docs/phaseA-freshness-plan.md, LOCKED):
- a governance row is OPTIONAL; absence is the honest "unreviewed" state;
- no fake defaults — owner is never auto-assigned, review_date only ever
  set by an explicit human claim;
- editing governance is NOT reclassification — nothing here touches
  document_classifications;
- ingestion never blocks on metadata: the upload parser fails OPEN
  (invalid values are ignored and surfaced in the audit row, the ingest
  proceeds).
"""

from __future__ import annotations

import re
from datetime import date, timedelta

from sqlalchemy import text

# The editable columns, in one place. tags is text[]; the rest scalar.
GOV_FIELDS = ("owner_user_id", "review_date", "review_interval_days",
              "expiry_date", "department", "source_system", "tags")

# Split-PDF page files (<stem>-page-N.pdf) inherit their parent document's
# governance, exactly as they inherit its classification (WP1a-3 idiom).
PAGE_RE = re.compile(r"^(?P<stem>.+)-page-\d+(?P<ext>\.pdf)$", re.IGNORECASE)


def parent_of(source: str) -> str:
    m = PAGE_RE.match(source)
    return f"{m.group('stem')}{m.group('ext')}" if m else source


async def policy_bool(key: str) -> bool:
    """Appliance-policy read for enforcement points (WPA-3). Missing row =
    False: policies default OFF — fail-safe toward established behaviour,
    never silently on."""
    from .db import get_engine  # local import: governance stays db-lazy
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT value FROM appliance_policies WHERE key = :k"),
                {"k": key},
            )
        ).first()
    return bool(row and row[0] is True)


async def expired_document_names(conn) -> set[str]:
    """Documents whose governance expiry_date has passed — the set the
    retrieval.exclude_expired policy drops (indexed lookup, deterministic
    date comparison; exclusion is never deletion)."""
    rows = await conn.execute(
        text("SELECT document_name FROM document_governance "
             "WHERE expiry_date < CURRENT_DATE")
    )
    return {r[0] for r in rows}

MAX_TEXT_LEN = 128          # department / source_system
MAX_TAGS = 32
MAX_TAG_LEN = 64
MAX_INTERVAL_DAYS = 3650

_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


async def governance_row(conn, document_name: str) -> dict | None:
    """The stored governance row (owner enriched with identity display
    fields), or None — absence is meaningful, never faked into a default."""
    row = (
        await conn.execute(
            text(
                "SELECT g.document_name, g.owner_user_id, g.review_date, "
                "g.review_interval_days, g.expiry_date, g.department, "
                "g.source_system, g.tags, g.updated_at, g.updated_by, "
                "u.username AS owner_username, "
                "u.display_name AS owner_display_name "
                "FROM document_governance g "
                "LEFT JOIN users u ON u.id = g.owner_user_id "
                "WHERE g.document_name = :n"
            ),
            {"n": document_name},
        )
    ).mappings().first()
    return dict(row) if row else None


async def governance_rows(conn, document_names: list[str]) -> dict[str, dict]:
    """Bulk fetch for the register: document_name -> row."""
    if not document_names:
        return {}
    rows = (
        await conn.execute(
            text(
                "SELECT g.document_name, g.owner_user_id, g.review_date, "
                "g.review_interval_days, g.expiry_date, g.department, "
                "g.source_system, g.tags, g.updated_at, "
                "u.username AS owner_username, "
                "u.display_name AS owner_display_name "
                "FROM document_governance g "
                "LEFT JOIN users u ON u.id = g.owner_user_id "
                "WHERE g.document_name = ANY(:names)"
            ),
            {"names": document_names},
        )
    ).mappings().all()
    return {r["document_name"]: dict(r) for r in rows}


def governance_public(row: dict | None) -> dict | None:
    """The API shape of a governance row (register + endpoint responses)."""
    if row is None:
        return None
    owner = None
    if row.get("owner_user_id"):
        owner = {
            "id": str(row["owner_user_id"]),
            "username": row.get("owner_username"),
            "display_name": row.get("owner_display_name"),
        }
    return {
        "owner": owner,
        "review_date": row["review_date"].isoformat() if row.get("review_date") else None,
        "review_interval_days": row.get("review_interval_days"),
        "expiry_date": row["expiry_date"].isoformat() if row.get("expiry_date") else None,
        "department": row.get("department"),
        "source_system": row.get("source_system"),
        "tags": list(row.get("tags") or []),
        "updated_at": row["updated_at"].isoformat() if row.get("updated_at") else None,
    }


def governance_changes(old: dict | None, fields: dict) -> dict:
    """old -> new per touched field, for the D4 audit detail. Only fields
    that actually change value are reported."""
    changes: dict[str, dict] = {}
    for k, new in fields.items():
        prev = (old or {}).get(k)
        prev_cmp = str(prev) if prev is not None else None
        new_cmp = str(new) if new is not None else None
        if k == "tags":
            prev_cmp = sorted(prev or [])
            new_cmp = sorted(new or [])
        if prev_cmp != new_cmp:
            changes[k] = {
                "old": _jsonable(prev),
                "new": _jsonable(new),
            }
    return changes


def _jsonable(v):
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, list):
        return list(v)
    return str(v) if v is not None and not isinstance(v, (int, bool)) else v


async def governance_upsert(conn, document_name: str, fields: dict,
                            updated_by) -> None:
    """Write ONLY the provided fields; untouched columns keep their values.
    Creates the row if absent. Caller supplies validated values (None is a
    deliberate clear). Never touches document_classifications."""
    provided = {k: v for k, v in fields.items() if k in GOV_FIELDS}
    if not provided:
        return
    cols = ", ".join(provided)
    vals = ", ".join(f":{k}" for k in provided)
    sets = ", ".join(f"{k} = EXCLUDED.{k}" for k in provided)
    await conn.execute(
        text(
            f"INSERT INTO document_governance (document_name, {cols}, updated_by) "
            f"VALUES (:document_name, {vals}, :updated_by) "
            f"ON CONFLICT (document_name) DO UPDATE SET {sets}, "
            "updated_at = now(), updated_by = EXCLUDED.updated_by"
        ),
        {"document_name": document_name, "updated_by": str(updated_by),
         **{k: (str(v) if k == "owner_user_id" and v is not None else v)
            for k, v in provided.items()}},
    )


# ── WPA-2: freshness scoring (locked D2) ─────────────────────────────────────
# A PURE read-time function — no stored score, no cron, nothing to scan.
# Every consumer (register, review queue, WPA-3 citation badges) calls this
# one implementation, and the returned sentence IS the score's audit trail.
# The two constants are fixed and documented (plan D2): making them
# admin-configurable is a later one-column change if a customer asks.

EXPIRY_WARN_DAYS = 30      # Amber window before an expiry date
LONG_OVERDUE_MULT = 2      # Red once overdue by more than a full extra interval


def freshness(row: dict | None, today: date) -> dict:
    """(colour, reason) for one document's governance row (or its absence).

    Locked D2 rules, worst colour wins across the two independent bases:
    - expiry basis:  Red past expiry; Amber within EXPIRY_WARN_DAYS; else Green.
    - review basis:  needs BOTH review_date and review_interval_days.
      Red when overdue by more than (LONG_OVERDUE_MULT x interval) from the
      review date; Amber when past due; else Green.
    - no basis at all (no row, or neither basis complete): honestly Amber —
      unreviewed is never silently Green, and nothing is ever fabricated.
    """
    if row is None:
        return {"colour": "amber", "reason": "Amber: unreviewed (no governance metadata)"}

    expiry = row.get("expiry_date")
    review = row.get("review_date")
    interval = row.get("review_interval_days")

    verdicts: list[tuple[int, str, str, str]] = []  # (severity, basis, colour, reason)

    if expiry is not None:
        if expiry < today:
            verdicts.append((2, "expiry", "red", f"Red: expired {expiry.isoformat()}"))
        elif (expiry - today).days <= EXPIRY_WARN_DAYS:
            verdicts.append((1, "expiry", "amber", f"Amber: expires {expiry.isoformat()}"))
        else:
            verdicts.append((0, "expiry", "green", f"Green: valid until {expiry.isoformat()}"))

    if review is not None and interval is not None:
        due = review + timedelta(days=interval)
        hard = review + timedelta(days=interval * LONG_OVERDUE_MULT)
        if today > hard:
            verdicts.append((2, "review", "red",
                             f"Red: review overdue since {due.isoformat()} "
                             f"(interval {interval}d, last reviewed {review.isoformat()})"))
        elif today > due:
            verdicts.append((1, "review", "amber",
                             f"Amber: review overdue since {due.isoformat()} "
                             f"(interval {interval}d, last reviewed {review.isoformat()})"))
        else:
            verdicts.append((0, "review", "green",
                             f"Green: reviewed {review.isoformat()}, "
                             f"next review due {due.isoformat()}"))

    if not verdicts:
        # A row exists but neither basis is complete — say exactly what is
        # missing, still honestly Amber.
        if review is not None and interval is None:
            reason = (f"Amber: reviewed {review.isoformat()} "
                      "but no review interval set")
        elif interval is not None and review is None:
            reason = (f"Amber: unreviewed (review interval {interval}d set, "
                      "never reviewed)")
        else:
            reason = "Amber: unreviewed (no review schedule or expiry set)"
        return {"colour": "amber", "reason": reason}

    # Worst colour wins. Sentence tie-break when both bases agree: at Red /
    # Amber the expiry sentence leads (the harder fact: a date passed or
    # approaching); at Green the review sentence leads (the actionable one —
    # it names the next due date).
    worst = max(v[0] for v in verdicts)
    tied = [v for v in verdicts if v[0] == worst]
    prefer = "expiry" if worst > 0 else "review"
    _, _, colour, reason = next((v for v in tied if v[1] == prefer), tied[0])
    return {"colour": colour, "reason": reason}


async def resolve_owner(conn, raw: str) -> str | None:
    """Owner reference for the upload path: accepts a user UUID or a
    username; returns the user id, or None if no such user. NEVER guesses —
    an unresolvable owner is ignored (and audited), not defaulted."""
    if _UUID_RE.match(raw.strip()):
        row = (
            await conn.execute(
                text("SELECT id FROM users WHERE id = CAST(:v AS uuid)"),
                {"v": raw.strip()},
            )
        ).first()
    else:
        row = (
            await conn.execute(
                text("SELECT id FROM users WHERE lower(username) = lower(:v)"),
                {"v": raw.strip()},
            )
        ).first()
    return str(row[0]) if row else None


def parse_upload_governance(*, owner: str | None, department: str | None,
                            source_system: str | None, tags: str | None,
                            expiry_date: str | None,
                            review_interval_days: str | None,
                            reviewed: str | None) -> tuple[dict, dict]:
    """Fail-open parse of the OPTIONAL upload form fields (D1: ingestion
    never blocks on metadata). Returns (fields, ignored): `fields` is what
    will be stored (owner still unresolved — the caller resolves it against
    users inside the transaction); `ignored` maps rejected inputs to
    reasons, surfaced in the ingest.upload audit row so nothing is dropped
    silently. An empty/absent value is simply not provided — not an error."""
    fields: dict = {}
    ignored: dict[str, str] = {}

    def _clean(name: str, raw: str | None) -> None:
        if raw is None or not raw.strip():
            return
        v = raw.strip()
        if len(v) > MAX_TEXT_LEN:
            ignored[name] = f"longer than {MAX_TEXT_LEN} chars"
            return
        fields[name] = v

    _clean("department", department)
    _clean("source_system", source_system)

    if tags is not None and tags.strip():
        items = [t.strip() for t in tags.split(",") if t.strip()]
        if len(items) > MAX_TAGS:
            ignored["tags"] = f"more than {MAX_TAGS} tags"
        elif any(len(t) > MAX_TAG_LEN for t in items):
            ignored["tags"] = f"a tag exceeds {MAX_TAG_LEN} chars"
        elif items:
            fields["tags"] = items

    if expiry_date is not None and expiry_date.strip():
        try:
            fields["expiry_date"] = date.fromisoformat(expiry_date.strip())
        except ValueError:
            ignored["expiry_date"] = "not an ISO date (YYYY-MM-DD)"

    if review_interval_days is not None and str(review_interval_days).strip():
        try:
            n = int(str(review_interval_days).strip())
            if 1 <= n <= MAX_INTERVAL_DAYS:
                fields["review_interval_days"] = n
            else:
                ignored["review_interval_days"] = f"outside 1..{MAX_INTERVAL_DAYS}"
        except ValueError:
            ignored["review_interval_days"] = "not an integer"

    # The explicit, affirmative human claim (LOCKED decision: checkbox
    # kept, unchecked by default, no fake Green). Anything else than an
    # explicit truthy value means "not claimed".
    if reviewed is not None and reviewed.strip().lower() in ("1", "true", "yes", "on"):
        fields["review_date"] = date.today()

    if owner is not None and owner.strip():
        # Deferred resolution marker; the caller swaps it for a user id or
        # moves it to `ignored` — never a default.
        fields["owner_user_id"] = owner.strip()

    return fields, ignored
