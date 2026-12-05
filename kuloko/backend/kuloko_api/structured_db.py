"""External read-only SQL (Phase D-δ rails) + WP-S0 connection registry.

Queries run against a named structured_connections row (preferred) or the
legacy single-connection env settings. Generated or submitted SQL must be a
single SELECT/WITH; forbidden verbs are rejected before the driver sees them;
statement_timeout + row cap apply.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, replace
from decimal import Decimal
from io import BytesIO
from typing import Any
from uuid import UUID

import httpx
import psycopg
from openpyxl import Workbook
from psycopg.rows import dict_row
from sqlalchemy import text

from .config import get_settings

log = logging.getLogger("kuloko.structured")

DEFAULT_ALLOWED_TABLES = frozenset({
    "customers", "employees", "products", "orders", "order_items",
    "invoices", "payments",
})

_FORBIDDEN = re.compile(
    r"\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|"
    r"COPY|CALL|EXECUTE|DO|REFRESH|REINDEX|VACUUM|CLUSTER|LOCK|NOTIFY|"
    r"LISTEN|UNLISTEN|SECURITY|OWNER|COMMENT\s+ON)\b",
    re.IGNORECASE,
)
_FROM_JOIN = re.compile(
    r"\b(?:FROM|JOIN)\s+([a-zA-Z_][\w]*)",
    re.IGNORECASE,
)
_CTE_NAME = re.compile(
    r"(?:(?:WITH)\s+|,)\s*([a-zA-Z_][\w]*)\s+AS\s*\(",
    re.IGNORECASE,
)
# Function names whose "(… FROM …)" form is not a table reference.
_PSEUDO_FROM_FN_NAMES = frozenset({
    "extract", "substring", "substr", "overlay",
})


@dataclass(frozen=True)
class QueryResult:
    sql: str
    columns: list[str]
    rows: list[dict[str, Any]]
    truncated: bool
    row_count: int


@dataclass(frozen=True)
class ConnectionTarget:
    id: str | None
    name: str
    host: str
    port: int
    dbname: str
    username: str
    password: str
    sslmode: str
    allowed_tables: frozenset[str]
    ask_notes: str = ""


class StructuredDbError(Exception):
    """User-visible refusal or configuration error."""


def close_pool() -> None:
    """No persistent pool in this slice — kept for main.py lifespan symmetry."""


_NOT_TABLE_TOKENS = frozenset({
    "public", "pg_catalog", "information_schema", "pg_toast",
})


def parse_allowed_tables(
    raw: str | None, *, empty_means_commerce: bool = False
) -> frozenset[str]:
    """Parse a comma-separated allowlist.

    Empty string: commerce demo tables only when empty_means_commerce=True
    (legacy env). For connection rows, empty means “no restriction yet” —
    resolve_target fills it from tables the role can SELECT.
    Accepts schema-qualified names (public.suspects → suspects).
    """
    text_v = (raw or "").strip()
    if not text_v:
        return DEFAULT_ALLOWED_TABLES if empty_means_commerce else frozenset()
    out: set[str] = set()
    for part in text_v.split(","):
        name = part.strip().lower().strip('"')
        if not name:
            continue
        if "." in name:
            name = name.rsplit(".", 1)[-1]
        if name in _NOT_TABLE_TOKENS:
            continue
        out.add(name)
    return frozenset(out)


def allowed_tables() -> frozenset[str]:
    return parse_allowed_tables(
        get_settings().structured_db_allowed_tables, empty_means_commerce=True
    )


def legacy_env_configured() -> bool:
    try:
        s = get_settings()
        return bool(s.structured_db_enabled and (s.structured_db_password or "").strip())
    except Exception:  # noqa: BLE001
        return False


def legacy_target() -> ConnectionTarget:
    s = get_settings()
    if not legacy_env_configured():
        raise StructuredDbError("Structured database is not configured.")
    return ConnectionTarget(
        id=None,
        name="legacy-env",
        host=s.structured_db_host,
        port=int(s.structured_db_port),
        dbname=s.structured_db_name,
        username=s.structured_db_user,
        password=s.structured_db_password,
        sslmode=s.structured_db_sslmode,
        allowed_tables=allowed_tables(),
    )


def public_connection_row(row: dict[str, Any]) -> dict[str, Any]:
    """API shape — never includes password_enc or a plaintext password."""
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "host": row["host"],
        "port": int(row["port"]),
        "dbname": row["dbname"],
        "username": row["username"],
        "sslmode": row["sslmode"],
        "allowed_tables": row.get("allowed_tables") or "",
        "ask_notes": row.get("ask_notes") or "",
        "enabled": bool(row["enabled"]),
        "deactivated_at": (
            row["deactivated_at"].isoformat() if row.get("deactivated_at") else None
        ),
        "last_tested_at": (
            row["last_tested_at"].isoformat() if row.get("last_tested_at") else None
        ),
        "last_test_ok": row.get("last_test_ok"),
        "last_test_detail": row.get("last_test_detail"),
        "created_at": row["created_at"].isoformat() if row.get("created_at") else None,
        "updated_at": row["updated_at"].isoformat() if row.get("updated_at") else None,
    }


async def count_active_connections() -> int:
    from .db import get_engine

    async with get_engine().connect() as conn:
        n = (
            await conn.execute(
                text(
                    "SELECT COUNT(*) FROM structured_connections "
                    "WHERE deactivated_at IS NULL AND enabled"
                )
            )
        ).scalar_one()
    return int(n)


async def structured_enabled() -> bool:
    try:
        if await count_active_connections() > 0:
            return True
    except Exception:  # noqa: BLE001
        pass
    return legacy_env_configured()


async def load_connection(
    connection_id: str, *, for_query: bool = True
) -> ConnectionTarget:
    from .db import get_engine
    from .security import decrypt_secret

    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT * FROM structured_connections WHERE id = :id"),
                {"id": connection_id},
            )
        ).mappings().first()
    if row is None or row["deactivated_at"] is not None:
        raise StructuredDbError("Connection not found.")
    if for_query and not row["enabled"]:
        raise StructuredDbError("Connection is disabled.")
    password = decrypt_secret(row["password_enc"] or "")
    if not password:
        raise StructuredDbError("Connection password could not be decrypted.")
    return ConnectionTarget(
        id=str(row["id"]),
        name=row["name"],
        host=row["host"],
        port=int(row["port"]),
        dbname=row["dbname"],
        username=row["username"],
        password=password,
        sslmode=row["sslmode"] or "prefer",
        allowed_tables=parse_allowed_tables(row.get("allowed_tables")),
        ask_notes=(row.get("ask_notes") or "").strip(),
    )


def list_visible_public_tables(target: ConnectionTarget) -> list[str]:
    """Tables in public that information_schema returns for this role (needs SELECT)."""
    with open_connection(target) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT table_name
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
                ORDER BY 1
                """
            )
            return [_as_text(r["table_name"]).lower() for r in cur.fetchall()]


def with_effective_allowlist(target: ConnectionTarget) -> ConnectionTarget:
    """Resolve the runtime allowlist against tables this role can SELECT.

    - Empty configured allowlist → all visible public tables.
    - Configured allowlist with no overlap on this DB (e.g. commerce names on
      rapsheet) → all visible public tables (stale form default).
    - Otherwise → configured ∩ visible is enforced via the configured set
      (unknown names still rejected by validate_select).
    """
    try:
        visible = frozenset(list_visible_public_tables(target))
    except Exception:  # noqa: BLE001
        log.warning("visible-table probe failed for %s", target.name, exc_info=True)
        return target
    if not visible:
        return target
    if not target.allowed_tables:
        return replace(target, allowed_tables=visible)
    if target.allowed_tables & visible:
        return target
    log.info(
        "structured allowlist %s matched none of %s — using visible tables",
        sorted(target.allowed_tables),
        sorted(visible),
    )
    return replace(target, allowed_tables=visible)


async def resolve_target(connection_id: str | None) -> ConnectionTarget:
    if connection_id:
        target = await load_connection(connection_id, for_query=True)
    elif await count_active_connections() > 0:
        raise StructuredDbError("connection_id is required.")
    else:
        target = legacy_target()
    return with_effective_allowlist(target)


def open_connection(target: ConnectionTarget) -> psycopg.Connection:
    conn = psycopg.connect(
        host=target.host,
        port=target.port,
        dbname=target.dbname,
        user=target.username,
        password=target.password,
        sslmode=target.sslmode,
        connect_timeout=10,
        row_factory=dict_row,
    )
    # Some remote servers otherwise return identifiers as bytes, which broke
    # schema profiling (empty column lists → invented SQL columns).
    try:
        conn.execute("SET client_encoding TO 'UTF8'")
    except Exception:  # noqa: BLE001
        pass
    return conn


def test_connection(target: ConnectionTarget) -> dict[str, Any]:
    """Live connectivity probe — SELECT only, no user SQL."""
    with open_connection(target) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_user AS db_user, current_database() AS db_name")
            who = cur.fetchone() or {}
            cur.execute(
                """
                SELECT table_name
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
                ORDER BY 1
                """
            )
            tables = [_as_text(r["table_name"]).lower() for r in cur.fetchall()]
    configured = sorted(target.allowed_tables)
    overlap = sorted(set(tables) & set(target.allowed_tables))
    effective = with_effective_allowlist(target)
    return {
        "ok": True,
        "db_user": who.get("db_user"),
        "db_name": who.get("db_name"),
        "public_tables": tables,
        "allowed_configured": configured,
        "allowed_visible": sorted(effective.allowed_tables & set(tables)),
        "allowlist_fallback": overlap == [] and bool(tables),
    }


def strip_sql_comments(sql_text: str) -> str:
    no_block = re.sub(r"/\*.*?\*/", " ", sql_text, flags=re.DOTALL)
    lines = []
    for line in no_block.splitlines():
        if "--" in line:
            line = line[: line.index("--")]
        lines.append(line)
    return "\n".join(lines)


def _strip_pseudo_from_functions(sql_text: str) -> str:
    """Blank out EXTRACT/SUBSTRING/OVERLAY(…) so inner FROM is not scanned."""
    lower = sql_text.lower()
    out: list[str] = []
    i = 0
    n = len(sql_text)
    while i < n:
        if lower[i].isalpha() or lower[i] == "_":
            j = i + 1
            while j < n and (lower[j].isalnum() or lower[j] == "_"):
                j += 1
            name = lower[i:j]
            k = j
            while k < n and lower[k].isspace():
                k += 1
            if name in _PSEUDO_FROM_FN_NAMES and k < n and sql_text[k] == "(":
                depth = 1
                k += 1
                while k < n and depth:
                    if sql_text[k] == "(":
                        depth += 1
                    elif sql_text[k] == ")":
                        depth -= 1
                    k += 1
                out.append(" ")
                i = k
                continue
            out.append(sql_text[i:j])
            i = j
            continue
        out.append(sql_text[i])
        i += 1
    return "".join(out)


def referenced_tables(sql_text: str) -> set[str]:
    """Relation names in FROM/JOIN, ignoring EXTRACT/SUBSTRING … FROM …."""
    scan = _strip_pseudo_from_functions(sql_text)
    # FROM age(dob) is a function call, not a relation.
    refs: set[str] = set()
    for m in _FROM_JOIN.finditer(scan):
        name = m.group(1).lower()
        after = scan[m.end():]
        if re.match(r"\s*\(", after):
            continue
        refs.add(name)
    return refs


def validate_select(sql_text: str, tables: frozenset[str] | None = None) -> str:
    allow = tables if tables is not None else allowed_tables()
    cleaned = strip_sql_comments(sql_text).strip().rstrip(";").strip()
    if not cleaned:
        raise StructuredDbError("Empty SQL.")
    if ";" in cleaned:
        raise StructuredDbError("Only one SQL statement is allowed.")
    if not re.match(r"^(WITH|SELECT)\b", cleaned, re.IGNORECASE):
        raise StructuredDbError("Only SELECT (or WITH … SELECT) is allowed.")
    if _FORBIDDEN.search(cleaned):
        raise StructuredDbError("SQL contains a forbidden keyword.")
    ctes = {m.group(1).lower() for m in _CTE_NAME.finditer(cleaned)}
    referenced = referenced_tables(cleaned)
    unknown = referenced - allow - ctes
    if unknown:
        raise StructuredDbError(
            "SQL references tables that are not on this connection’s "
            "Allowed tables list: "
            + ", ".join(sorted(unknown))
            + ". Currently allowed: "
            + (", ".join(sorted(allow)) if allow else "(none)")
            + ". If that table exists in the database (e.g. cases, evidence), "
            "add it under Connections → Allowed tables, or clear the list "
            "to allow every table this role can SELECT. "
            "Only treat names as invented when they are not real tables."
        )
    return cleaned


def _profile_columns_by_table(profile: dict[str, Any]) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for table, cols in (profile.get("tables") or {}).items():
        out[table.lower()] = {c["name"].lower() for c in (cols or [])}
    return out


def _parse_select_ast(sql_text: str):
    try:
        import sqlglot
        from sqlglot import exp
    except ImportError as e:  # pragma: no cover
        raise StructuredDbError(
            "Schema lock unavailable (sqlglot not installed)."
        ) from e
    try:
        parsed = sqlglot.parse_one(sql_text, read="postgres")
    except Exception as e:  # noqa: BLE001
        raise StructuredDbError(f"Schema lock: could not parse SQL ({e}).") from e
    if parsed is None:
        raise StructuredDbError("Schema lock: could not parse SQL.")
    return parsed, exp


def schema_identifiers_in_sql(sql_text: str) -> tuple[set[str], set[str], set[str]]:
    """Return (tables, schema_columns, select_aliases) from a SELECT."""
    parsed, exp = _parse_select_ast(sql_text)
    aliases = {
        (a.alias or "").lower()
        for a in parsed.find_all(exp.Alias)
        if a.alias
    }
    tables: set[str] = set()
    for t in parsed.find_all(exp.Table):
        name = (t.name or "").lower()
        if name:
            tables.add(name)
    columns: set[str] = set()
    for c in parsed.find_all(exp.Column):
        name = (c.name or "").lower()
        if not name or name == "*":
            continue
        if name in aliases:
            # GROUP BY / ORDER BY of a SELECT alias — not a base column.
            continue
        columns.add(name)
    return tables, columns, aliases


def lock_sql_to_schema(
    sql_text: str,
    profile: dict[str, Any],
    allow: frozenset[str],
) -> None:
    """Refuse SQL that names tables/columns absent from the live profile.

    This is the hard gate: the model may hallucinate; we do not execute it.
    """
    by_table = _profile_columns_by_table(profile)
    known_tables = set(by_table) & set(allow)
    # Tables listed in allow but with no columns still count as known names
    # only when profile has them; empty col lists mean not readable.
    readable = {t for t, cols in by_table.items() if cols and t in allow}
    if not readable:
        readable = {t for t, cols in by_table.items() if cols} & set(allow)

    tables, columns, _aliases = schema_identifiers_in_sql(sql_text)
    # CTE names are not physical tables.
    parsed, exp = _parse_select_ast(sql_text)
    cte_names = {
        (c.alias or c.name or "").lower()
        for c in parsed.find_all(exp.CTE)
        if (c.alias or c.name)
    }
    physical = tables - cte_names
    unknown_tables = physical - set(allow) - cte_names
    if unknown_tables:
        raise StructuredDbError(
            "Schema lock: unknown or disallowed tables: "
            + ", ".join(sorted(unknown_tables))
            + ". Known: "
            + (", ".join(sorted(readable)) if readable else "(none)")
        )
    # Prefer columns on tables actually referenced; fall back to all readable.
    scope_tables = (physical & readable) or readable
    allowed_cols: set[str] = set()
    for t in scope_tables:
        allowed_cols |= by_table.get(t, set())
    if not allowed_cols:
        for t in readable:
            allowed_cols |= by_table.get(t, set())

    unknown_cols = columns - allowed_cols
    # Common SQL noise that is not a base column.
    unknown_cols -= {
        "count", "sum", "avg", "min", "max", "true", "false", "null",
    }
    if unknown_cols:
        raise StructuredDbError(
            "Schema lock: unknown columns: "
            + ", ".join(sorted(unknown_cols))
            + ". Columns available on "
            + (", ".join(sorted(scope_tables)) if scope_tables else "visible tables")
            + ": "
            + (", ".join(sorted(allowed_cols)[:40]) if allowed_cols else "(none)")
            + ("…" if len(allowed_cols) > 40 else "")
        )


def assert_sql_answers_question(
    question: str, sql_text: str, profile: dict[str, Any]
) -> None:
    """Catch silent substitutions (ask city → SQL groups by age/dob)."""
    _tables, columns, _aliases = schema_identifiers_in_sql(sql_text)
    cols_in_profile = _all_column_names(profile)
    if _CITY_ASK.search(question):
        city_have = cols_in_profile & _CITY_COLS
        if not city_have:
            raise StructuredDbError(
                "This database has no city/town fields — cannot group by city. "
                f"Try: {', '.join(_facet_columns(profile)) or 'another column'}."
            )
        if not (columns & _CITY_COLS):
            raise StructuredDbError(
                "Schema lock: the question asks about city/town but the SQL "
                "does not use any city-like column "
                f"(SQL uses: {', '.join(sorted(columns)) or 'none'}). "
                "Refusing a substituted answer."
            )
    if _STREET_ASK.search(question):
        street_have = cols_in_profile & _STREET_COLS
        if not street_have:
            raise StructuredDbError(
                "This database has no street/address column."
            )
        if not (columns & _STREET_COLS):
            raise StructuredDbError(
                "Schema lock: the question asks about street/address but the "
                "SQL does not use those columns. Refusing a substituted answer."
            )


# EXTRACT(YEAR FROM AGE(dob)) is age-in-years (e.g. 45), NOT birth year.
# Comparing that to 1946..1996 puts everyone in ELSE → one bogus "Other" bucket.
_AGE_YEAR_AS_BIRTHYEAR = re.compile(
    r"EXTRACT\s*\(\s*YEAR\s+FROM\s+AGE\s*\([^)]*\)\s*\)"
    r"[\s\S]{0,80}?"
    r"(?:BETWEEN\s+(?:19|20)\d{2}\b|<\s*=?\s*(?:19|20)\d{2}\b|"
    r">\s*=?\s*(?:19|20)\d{2}\b|=\s*(?:19|20)\d{2}\b)",
    re.IGNORECASE,
)


def lint_sql_semantics(sql_text: str) -> None:
    """Refuse known wrong patterns that are schema-valid but answer-false."""
    if _AGE_YEAR_AS_BIRTHYEAR.search(sql_text):
        raise StructuredDbError(
            "Schema lock: EXTRACT(YEAR FROM AGE(dob)) is the person’s age in "
            "years (e.g. 45), not their birth year. Generations (Boomer, "
            "Gen X, Millennial, …) must use EXTRACT(YEAR FROM dob) BETWEEN "
            "1946 AND 1964 (etc.). Refusing this SQL — it would dump almost "
            "everyone into Other."
        )


def _as_text(value: Any) -> str:
    """Some remote Postgres roles return identifiers as bytes over the wire."""
    if isinstance(value, memoryview):
        value = value.tobytes()
    if isinstance(value, (bytes, bytearray)):
        return bytes(value).decode()
    return str(value)


def _jsonable(value: Any) -> Any:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, (bytes, bytearray, memoryview)):
        return _as_text(value)
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, UUID):
        return str(value)
    if hasattr(value, "isoformat"):
        try:
            return value.isoformat()
        except Exception:  # noqa: BLE001
            return str(value)
    return str(value)


def run_select(
    sql_text: str,
    target: ConnectionTarget,
    *,
    profile: dict[str, Any] | None = None,
    question: str | None = None,
) -> QueryResult:
    s = get_settings()
    cleaned = validate_select(sql_text, target.allowed_tables)
    prof = profile if profile is not None else schema_profile(target)
    lock_sql_to_schema(cleaned, prof, target.allowed_tables)
    if question:
        assert_sql_answers_question(question, cleaned, prof)
    limit = max(1, min(int(s.structured_db_max_rows), 5000))
    timeout_ms = max(1000, int(float(s.structured_db_timeout_seconds) * 1000))

    with open_connection(target) as conn:
        conn.execute(
            "SELECT set_config('statement_timeout', %s, true)", (str(timeout_ms),)
        )
        with conn.cursor() as cur:
            cur.execute(cleaned)
            if cur.description is None:
                raise StructuredDbError("Query returned no result set.")
            cols = [d.name for d in cur.description]
            raw = cur.fetchmany(limit + 1)
            truncated = len(raw) > limit
            raw = raw[:limit]
            rows = [{k: _jsonable(v) for k, v in row.items()} for row in raw]
    return QueryResult(
        sql=cleaned, columns=cols, rows=rows,
        truncated=truncated, row_count=len(rows),
    )


def schema_profile(target: ConnectionTarget) -> dict[str, Any]:
    allow = target.allowed_tables
    tables: dict[str, list[dict[str, str]]] = {t: [] for t in sorted(allow)}
    if not allow:
        return {
            "connection_id": target.id,
            "connection_name": target.name,
            "tables": tables,
            "allowed_tables": [],
        }
    # Use IN (...%s) rather than ANY(%s) with a bound array — the array
    # form has returned zero rows against some remote Postgres roles here,
    # which left the NL→SQL model with an empty schema and invented columns.
    placeholders = ", ".join(["%s"] * len(allow))
    names = sorted(allow)
    q = f"""
        SELECT table_name, column_name, data_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ({placeholders})
        ORDER BY table_name, ordinal_position
    """
    with open_connection(target) as conn:
        with conn.cursor() as cur:
            cur.execute(q, names)
            for row in cur.fetchall():
                t = _as_text(row["table_name"]).lower()
                if t in tables:
                    tables[t].append({
                        "name": _as_text(row["column_name"]),
                        "type": _as_text(row["data_type"]),
                    })
    return {
        "connection_id": target.id,
        "connection_name": target.name,
        "tables": tables,
        "allowed_tables": names,
    }


_BOOL_TYPES = frozenset({"boolean", "bool"})
_NUM_TYPES = frozenset({
    "integer", "bigint", "smallint", "numeric", "decimal",
    "real", "double precision", "money",
})
_DATE_TYPES = frozenset({"date", "timestamp without time zone",
                         "timestamp with time zone", "timestamp"})
_TEXT_TYPES = frozenset({"text", "character varying", "varchar", "character", "char"})
# Columns that usually make good GROUP BY facets.
_FACET_NAMES = frozenset({
    "status", "category", "department", "province", "city",
    "payment_method", "paid", "type", "region", "country",
})


def rows_to_xlsx(result: QueryResult, *, sheet_title: str = "results") -> bytes:
    """Build an .xlsx workbook from a SELECT result (in-process, no sidecar)."""
    wb = Workbook()
    ws = wb.active
    title = (sheet_title or "results").strip()[:31] or "results"
    ws.title = title
    headers = list(result.columns)
    if headers:
        ws.append(headers)
        for row in result.rows:
            ws.append([row.get(h) for h in headers])
    else:
        ws.append(["(no columns)"])
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def suggest_questions(profile: dict[str, Any], *, limit: int = 16) -> list[dict[str, str]]:
    """Turn a schema profile into concrete example questions (no LLM).

    Used on the Data screen after a connection is chosen so the user sees
    what this database can answer before typing free-form Ask.
    """
    out: list[dict[str, str]] = []
    seen: set[str] = set()

    def add(kind: str, question: str) -> None:
        q = " ".join(question.split())
        if not q or q in seen or len(out) >= limit:
            return
        seen.add(q)
        out.append({"kind": kind, "question": q})

    tables = profile.get("tables") or {}
    for table, cols in sorted(tables.items()):
        if not cols:
            continue
        label = table.replace("_", " ")
        add("count", f"How many {label} are there?")

        bools = [c for c in cols if c["type"].lower() in _BOOL_TYPES]
        nums = [c for c in cols if c["type"].lower() in _NUM_TYPES
                and not c["name"].endswith("_id") and c["name"] != "id"]
        dates = [c for c in cols if c["type"].lower() in _DATE_TYPES]
        facets = [
            c for c in cols
            if c["name"].lower() in _FACET_NAMES
            or (c["type"].lower() in _TEXT_TYPES and c["name"].lower() in _FACET_NAMES)
        ]
        # Also treat short text columns named like facets.
        for c in cols:
            if c["type"].lower() in _TEXT_TYPES and c["name"].lower() in _FACET_NAMES:
                if c not in facets:
                    facets.append(c)

        for c in bools:
            nice = c["name"].replace("_", " ")
            if c["name"].lower() in ("paid", "active", "enabled"):
                add("filter", f"How many {label} are not {nice}?")
            add("filter", f"How many {label} have {nice} = true?")

        for c in nums[:2]:
            nice = c["name"].replace("_", " ")
            add("aggregate", f"What is the total {nice} across all {label}?")
            add("aggregate", f"What is the average {nice} for {label}?")

        for c in dates[:1]:
            nice = c["name"].replace("_", " ")
            add("time", f"How many {label} were created by {nice} in the last 90 days?")

        for c in facets[:2]:
            if c["type"].lower() in _BOOL_TYPES:
                continue
            nice = c["name"].replace("_", " ")
            add("group", f"Break down {label} by {nice}.")

    return out[:limit]


def _schema_prompt_text(profile: dict[str, Any]) -> str:
    blocks: list[str] = []
    for t, cols in sorted((profile.get("tables") or {}).items()):
        if not cols:
            continue
        col_lines = "\n".join(f"    - {c['name']} ({c['type']})" for c in cols)
        blocks.append(f"TABLE {t}\n{col_lines}")
    return "\n\n".join(blocks) or "(no tables visible)"


def _ask_notes_prompt_text(notes: str | None) -> str:
    """Admin-edited domain glossary for this connection (may be empty)."""
    text_v = (notes or "").strip()
    if not text_v:
        return ""
    # Cap so a pasted dump cannot crowd out the live schema in the prompt.
    if len(text_v) > 6000:
        text_v = text_v[:6000].rstrip() + "\n…"
    return (
        "Connection Ask context (admin notes — prefer these mappings when "
        "they conflict with guessing):\n"
        f"{text_v}\n\n"
    )


def _all_column_names(profile: dict[str, Any]) -> set[str]:
    names: set[str] = set()
    for cols in (profile.get("tables") or {}).values():
        for c in cols:
            names.add(c["name"].lower())
    return names


_STREET_ASK = re.compile(
    r"\b(street|streets|address|addresses|road|roads|avenue|ave\b|boulevard|blvd)\b",
    re.IGNORECASE,
)
_STREET_COLS = frozenset({
    "street", "street_name", "street_address", "address", "address1",
    "address_1", "addr", "addr1", "line1", "address_line1", "road",
})
_CITY_ASK = re.compile(
    r"\b(cities|city|towns|town|municipalit(?:y|ies)|localit(?:y|ies))\b",
    re.IGNORECASE,
)
_CITY_COLS = frozenset({
    "city", "town", "municipality", "locality", "place", "community",
    "province", "state", "region", "country", "postal_code", "zip", "zipcode",
})


def _facet_columns(profile: dict[str, Any]) -> list[str]:
    """Short list of real columns useful to suggest instead of invented dims."""
    prefer = (
        "gender", "status", "crime_type", "priority", "division", "rank",
        "evidence_type", "involvement", "alias", "province", "city",
    )
    cols = _all_column_names(profile)
    return [n for n in prefer if n in cols] or sorted(cols)[:8]


def refuse_unavailable_fields(question: str, profile: dict[str, Any]) -> None:
    """Hard stop when the question needs columns the schema does not have.

    Invented joins (addresses/cities) otherwise fail the allowlist after a
    wasted model call and look like a product bug.
    """
    cols = _all_column_names(profile)
    alts = ", ".join(_facet_columns(profile)) or "none"
    if _CITY_ASK.search(question) and not (cols & _CITY_COLS):
        raise StructuredDbError(
            "This database has no city/town/address fields on the visible "
            f"tables. Suspects only have identity fields (e.g. name, dob, "
            f"gender) — there is nowhere to “break down by city.” "
            f"Try grouping by an existing column such as: {alts}."
        )
    if _STREET_ASK.search(question) and not (cols & _STREET_COLS):
        if cols & _CITY_COLS:
            have = ", ".join(sorted(cols & _CITY_COLS))
            raise StructuredDbError(
                "This database has no street/address column. "
                f"Closest location-like fields: {have}."
            )
        raise StructuredDbError(
            "This database has no street/address (or city) column. "
            f"Try an existing field such as: {alts}."
        )


def _strip_sql_fence(text_out: str) -> str:
    text_out = text_out.strip()
    text_out = re.sub(r"^```(?:sql)?\s*", "", text_out, flags=re.IGNORECASE)
    text_out = re.sub(r"\s*```$", "", text_out)
    # Models sometimes preface with "SQL:" or a short sentence.
    if "\n" in text_out:
        lines = [ln for ln in text_out.splitlines() if ln.strip()]
        for i, ln in enumerate(lines):
            if re.match(r"^(WITH|SELECT)\b", ln.strip(), re.IGNORECASE):
                text_out = "\n".join(lines[i:])
                break
    return text_out.strip()


_ASK_CODE_MODEL = "qwen2.5-coder:14b-instruct-q5_K_M"


async def resolve_ask_model() -> tuple[str, int]:
    """Pick the Ollama tag (+ num_ctx) for NL→SQL.

    Prefer Qwen 2.5 Coder 14B (settings default / env). Catalog is only used
    to read that row's measured num_ctx when the tag matches.
    """
    s = get_settings()
    tag = (s.structured_db_llm_model or "").strip() or _ASK_CODE_MODEL
    num_ctx = 4096

    from .db import get_engine

    try:
        async with get_engine().connect() as conn:
            row = (
                await conn.execute(
                    text(
                        """
                        SELECT tag, num_ctx FROM model_catalog
                        WHERE enabled AND retired_at IS NULL
                          AND tag = :tag
                        LIMIT 1
                        """
                    ),
                    {"tag": tag},
                )
            ).mappings().first()
            if row:
                num_ctx = int(row["num_ctx"] or 4096)
    except Exception:  # noqa: BLE001
        log.warning("Ask model catalog lookup failed for %s", tag, exc_info=True)

    return tag, num_ctx


async def _ollama_sql(prompt: str, model: str, *, num_ctx: int = 4096) -> str:
    url = f"{get_settings().ollama_url.rstrip('/')}/api/generate"
    try:
        async with httpx.AsyncClient(timeout=180.0) as client:
            r = await client.post(
                url,
                json={
                    "model": model,
                    "prompt": prompt,
                    "stream": False,
                    "options": {
                        "temperature": 0.0,
                        "num_predict": 500,
                        "num_ctx": max(512, int(num_ctx or 4096)),
                    },
                },
            )
            if r.status_code >= 400:
                body = (r.text or "")[:300]
                raise StructuredDbError(
                    f"Ask model “{model}” unavailable from Ollama "
                    f"(HTTP {r.status_code}). "
                    f"Install/enable that tag under Models, or set "
                    f"KULOKO_STRUCTURED_DB_LLM_MODEL. {body}"
                )
            return _strip_sql_fence((r.json().get("response") or ""))
    except httpx.TimeoutException as e:
        raise StructuredDbError(
            f"Ask model “{model}” timed out (GPU busy or cold-loading). "
            "Try Ask again, or paste SQL below and use Run SQL."
        ) from e
    except httpx.HTTPError as e:
        raise StructuredDbError(
            f"Ask model “{model}” did not answer "
            f"({e.__class__.__name__}: Ollama busy, restarting, or unreachable). "
            "Try Ask again, or paste SQL below and use Run SQL."
        ) from e


async def nl_to_sql(
    question: str,
    target: ConnectionTarget,
    *,
    repair_error: str | None = None,
    prior_sql: str | None = None,
    validate: bool = True,
) -> str:
    profile = schema_profile(target)
    schema_txt = _schema_prompt_text(profile)
    notes_txt = _ask_notes_prompt_text(target.ask_notes)
    allowed_list = ", ".join(sorted(target.allowed_tables)) or "(none)"
    chat, num_ctx = await resolve_ask_model()

    if repair_error and prior_sql:
        prompt = (
            "Fix this PostgreSQL SELECT. Output ONLY the corrected SQL. "
            "No markdown, no commentary.\n"
            "You MUST use only columns listed under each TABLE below — "
            "never invent columns (e.g. do not use first_name on customers "
            "unless that column is listed).\n"
            f"Allowed tables only: {allowed_list}. "
            "Never FROM/JOIN any other name. "
            "age() / EXTRACT(... FROM ...) are functions, not tables.\n\n"
            f"{notes_txt}"
            f"{schema_txt}\n\n"
            f"Question: {question.strip()}\n"
            f"Previous SQL:\n{prior_sql}\n"
            f"Error:\n{repair_error}\n"
            "Corrected SQL:"
        )
    else:
        prompt = (
            "You write PostgreSQL for a read-only analytics role.\n"
            "Rules:\n"
            "- Output ONLY one SQL statement. No markdown fences, no commentary.\n"
            "- Must be SELECT or WITH … SELECT.\n"
            "- Use ONLY the tables and columns listed below. Never invent a "
            "column name. If a person name is needed, use the columns that "
            "actually exist (e.g. contact_name / company_name on customers, "
            "first_name / last_name only if listed on that table).\n"
            "- Join using real foreign keys (customer_id, order_id, invoice_id).\n"
            "- Domain vocabulary for THIS schema:\n"
            "  * unpaid / outstanding invoices → invoices.paid = false "
            "(boolean). Do NOT filter orders.status = 'Outstanding' — "
            "order status values are things like Draft/Submitted/Shipped/"
            "Delivered, not Outstanding.\n"
            "  * unpaid invoice amount → SUM(invoices.total_amount) WHERE "
            "paid = false.\n"
            "- Prefer aggregations (COUNT, SUM, GROUP BY) for totals.\n"
            "- Limit large listings with LIMIT 100 unless the user asks for a count.\n"
            "- Never substitute a different column for a missing one "
            "(e.g. do not use city when the user asked for street).\n"
            "- When Connection Ask context is present, treat it as authoritative "
            "for business terms and join hints.\n"
            "- Age in years from a DOB column: "
            "EXTRACT(YEAR FROM age(dob)) (returns ~0–120). "
            "age() is a function, never a table.\n"
            "- Birth year / generations (Boomer, Gen X, Millennial, Gen Z): "
            "use EXTRACT(YEAR FROM dob), NEVER EXTRACT(YEAR FROM age(dob)). "
            "Example: EXTRACT(YEAR FROM dob) BETWEEN 1981 AND 1996 → Millennial.\n"
            "- file_inventory duplicates by name (same file_name in different "
            "folders): GROUP BY file_name only (NOT folder/full_path), "
            "HAVING COUNT(*) > 1, then join back to show folder and full_path "
            "for each copy. Never GROUP BY file_name, folder — that hides "
            "cross-folder duplicates.\n"
            "- file_inventory.tags is a comma-separated label string from the "
            "scan UI. Filter with tags ILIKE '%label%' (not an array).\n\n"
            f"{notes_txt}"
            f"{schema_txt}\n\n"
            f"Question: {question.strip()}\n"
            "SQL:"
        )
    text_out = await _ollama_sql(prompt, chat, num_ctx=num_ctx)
    if not validate:
        return text_out
    return validate_select(text_out, target.allowed_tables)


_REPAIRABLE = re.compile(
    r"not allowed|Schema lock: unknown|Schema lock: EXTRACT\(YEAR FROM AGE|"
    r"column .* does not exist|"
    r"relation .* does not exist|missing FROM-clause|ambiguous column|"
    r"Only SELECT|could not parse SQL",
    re.IGNORECASE,
)
# Substitutions / missing dimensions cannot be fixed by rewriting SQL.
_NON_REPAIRABLE = re.compile(
    r"no city/town|no street/address|Refusing a substituted|cannot group by city",
    re.IGNORECASE,
)


def _gate_sql(
    sql_text: str,
    target: ConnectionTarget,
    profile: dict[str, Any],
    question: str | None = None,
) -> str:
    cleaned = validate_select(sql_text, target.allowed_tables)
    lock_sql_to_schema(cleaned, profile, target.allowed_tables)
    lint_sql_semantics(cleaned)
    if question:
        assert_sql_answers_question(question, cleaned, profile)
    return cleaned


async def ask_select(question: str, target: ConnectionTarget) -> QueryResult:
    """NL→SQL, schema-lock, execute; one repair if the lock finds invented names."""
    profile = schema_profile(target)
    refuse_unavailable_fields(question, profile)
    if not any((profile.get("tables") or {}).get(t) for t in target.allowed_tables):
        raise StructuredDbError(
            "No readable columns for this connection’s tables. "
            "Check Allowed tables and that the DB role has SELECT "
            "(information_schema must list the tables)."
        )

    raw = await nl_to_sql(question, target, validate=False)
    try:
        sql_text = _gate_sql(raw, target, profile, question)
        return run_select(sql_text, target, profile=profile, question=question)
    except Exception as first:  # noqa: BLE001
        err = str(first)
        if _NON_REPAIRABLE.search(err) or not _REPAIRABLE.search(err):
            raise StructuredDbError(f"{err} (SQL: {raw})") from first
        try:
            repaired_raw = await nl_to_sql(
                question, target,
                repair_error=err, prior_sql=raw, validate=False,
            )
            repaired = _gate_sql(repaired_raw, target, profile, question)
            return run_select(
                repaired, target, profile=profile, question=question,
            )
        except Exception as second:  # noqa: BLE001
            raise StructuredDbError(
                f"{second} (SQL: {raw})"
            ) from second
