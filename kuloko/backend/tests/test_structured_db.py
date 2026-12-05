"""Unit tests for SELECT-only rails (no live external DB required)."""

from __future__ import annotations

import pytest

from kuloko_api.structured_db import (
    DEFAULT_ALLOWED_TABLES,
    StructuredDbError,
    validate_select,
)

ALLOW = DEFAULT_ALLOWED_TABLES


def test_allows_simple_select():
    assert validate_select("SELECT COUNT(*) FROM invoices", ALLOW) == \
        "SELECT COUNT(*) FROM invoices"


def test_allows_with_and_join():
    sql = """
    WITH unpaid AS (
      SELECT invoice_id FROM invoices WHERE paid = false
    )
    SELECT c.company_name
    FROM unpaid u
    JOIN invoices i ON i.invoice_id = u.invoice_id
    JOIN orders o ON o.order_id = i.order_id
    JOIN customers c ON c.customer_id = o.customer_id
    """
    cleaned = validate_select(sql, ALLOW)
    assert cleaned.upper().startswith("WITH")


def test_rejects_insert():
    with pytest.raises(StructuredDbError, match="Only SELECT"):
        validate_select("INSERT INTO invoices(order_id) VALUES (1)", ALLOW)


def test_rejects_forbidden_keyword_inside_select():
    with pytest.raises(StructuredDbError, match="one SQL statement"):
        validate_select("SELECT * FROM invoices; DROP TABLE invoices", ALLOW)


def test_rejects_multi_statement():
    with pytest.raises(StructuredDbError, match="one SQL statement"):
        validate_select("SELECT 1 FROM invoices; SELECT 2 FROM orders", ALLOW)


def test_rejects_unknown_table():
    with pytest.raises(StructuredDbError, match="not on this connection"):
        validate_select("SELECT * FROM secrets", ALLOW)


def test_strips_trailing_semicolon_and_comments():
    cleaned = validate_select(
        "SELECT 1 FROM invoices -- comment\n;",
        ALLOW,
    )
    assert cleaned == "SELECT 1 FROM invoices"
    assert ";" not in cleaned


def test_default_allowlist_contents():
    assert "invoices" in DEFAULT_ALLOWED_TABLES
    assert "customers" in DEFAULT_ALLOWED_TABLES


def test_parse_allowed_tables_empty_connection_is_unrestricted():
    from kuloko_api.structured_db import parse_allowed_tables

    assert parse_allowed_tables("") == frozenset()
    assert parse_allowed_tables(None) == frozenset()
    assert "invoices" in parse_allowed_tables("", empty_means_commerce=True)


def test_as_text_decodes_bytes_identifiers():
    from kuloko_api.structured_db import _as_text

    assert _as_text(b"invoices") == "invoices"
    assert _as_text("paid") == "paid"


def test_rows_to_xlsx_has_header_and_rows():
    from kuloko_api.structured_db import QueryResult, rows_to_xlsx
    from openpyxl import load_workbook
    from io import BytesIO

    raw = rows_to_xlsx(
        QueryResult(
            sql="SELECT 1",
            columns=["label", "n"],
            rows=[{"label": "a", "n": 1}, {"label": "b", "n": 2}],
            truncated=False,
            row_count=2,
        )
    )
    wb = load_workbook(BytesIO(raw))
    rows = list(wb.active.iter_rows(values_only=True))
    assert rows[0] == ("label", "n")
    assert rows[1] == ("a", 1)


def test_schema_prompt_lists_columns_per_table():
    from kuloko_api.structured_db import _schema_prompt_text

    text = _schema_prompt_text({
        "tables": {
            "customers": [
                {"name": "company_name", "type": "text"},
                {"name": "contact_name", "type": "text"},
            ]
        }
    })
    assert "TABLE customers" in text
    assert "company_name" in text
    assert "first_name" not in text


def test_refuse_street_when_schema_has_only_city():
    from kuloko_api.structured_db import StructuredDbError, refuse_unavailable_fields
    import pytest

    profile = {
        "tables": {
            "customers": [
                {"name": "city", "type": "text"},
                {"name": "province", "type": "text"},
            ]
        }
    }
    with pytest.raises(StructuredDbError, match="no street"):
        refuse_unavailable_fields(
            "list of street names of customers with outstanding invoices",
            profile,
        )


def test_refuse_city_when_suspects_have_no_location():
    from kuloko_api.structured_db import StructuredDbError, refuse_unavailable_fields
    import pytest

    profile = {
        "tables": {
            "suspects": [
                {"name": "first_name", "type": "text"},
                {"name": "last_name", "type": "text"},
                {"name": "dob", "type": "date"},
                {"name": "gender", "type": "text"},
            ]
        }
    }
    with pytest.raises(StructuredDbError, match="no city"):
        refuse_unavailable_fields("Break down suspects by city.", profile)


def test_parse_allowed_tables_strips_schema_and_public_token():
    from kuloko_api.structured_db import parse_allowed_tables

    got = parse_allowed_tables("public.suspects, public, arrests")
    assert got == frozenset({"suspects", "arrests"})


_RAP_PROFILE = {
    "tables": {
        "suspects": [
            {"name": "suspect_id", "type": "integer"},
            {"name": "first_name", "type": "text"},
            {"name": "last_name", "type": "text"},
            {"name": "dob", "type": "date"},
            {"name": "gender", "type": "text"},
            {"name": "alias", "type": "text"},
        ],
        "arrests": [
            {"name": "arrest_id", "type": "integer"},
            {"name": "suspect_id", "type": "integer"},
            {"name": "arrest_date", "type": "date"},
            {"name": "charges", "type": "text"},
        ],
    }
}
_RAP_ALLOW = frozenset({"suspects", "arrests"})


def test_schema_lock_rejects_invented_table():
    from kuloko_api.structured_db import StructuredDbError, lock_sql_to_schema
    import pytest

    with pytest.raises(StructuredDbError, match="unknown or disallowed tables"):
        lock_sql_to_schema(
            "SELECT * FROM addresses JOIN suspects ON true",
            _RAP_PROFILE,
            _RAP_ALLOW,
        )


def test_schema_lock_rejects_unknown_column():
    from kuloko_api.structured_db import StructuredDbError, lock_sql_to_schema
    import pytest

    with pytest.raises(StructuredDbError, match="unknown columns"):
        lock_sql_to_schema(
            "SELECT city, COUNT(*) FROM suspects GROUP BY city",
            _RAP_PROFILE,
            _RAP_ALLOW,
        )


def test_schema_lock_allows_valid_group_by_gender():
    from kuloko_api.structured_db import lock_sql_to_schema

    lock_sql_to_schema(
        "SELECT gender, COUNT(*) AS n FROM suspects GROUP BY gender ORDER BY n DESC",
        _RAP_PROFILE,
        _RAP_ALLOW,
    )


def test_schema_lock_allows_extract_age_from_dob():
    from kuloko_api.structured_db import lock_sql_to_schema

    lock_sql_to_schema(
        """
        SELECT EXTRACT(YEAR FROM age(dob)) AS age, COUNT(*) AS n
        FROM suspects
        GROUP BY age
        ORDER BY age
        """,
        _RAP_PROFILE,
        _RAP_ALLOW,
    )


def test_city_question_rejects_age_substitution_sql():
    from kuloko_api.structured_db import (
        StructuredDbError,
        assert_sql_answers_question,
    )
    import pytest

    sql = """
    SELECT EXTRACT(YEAR FROM age(suspects.dob)) AS age, COUNT(*) AS suspect_count
    FROM suspects
    GROUP BY age
    ORDER BY age
    """
    with pytest.raises(StructuredDbError, match="substituted|no city"):
        assert_sql_answers_question(
            "show suspects group by city and show pie chart",
            sql,
            _RAP_PROFILE,
        )


def test_lint_rejects_age_year_compared_to_birth_year_bands():
    from kuloko_api.structured_db import StructuredDbError, lint_sql_semantics
    import pytest

    sql = """
    SELECT CASE
        WHEN EXTRACT(YEAR FROM AGE(dob)) BETWEEN 1946 AND 1964 THEN 'Baby Boomer'
        ELSE 'Other'
    END AS generation, COUNT(*) FROM suspects GROUP BY 1
    """
    with pytest.raises(StructuredDbError, match="birth year"):
        lint_sql_semantics(sql)


def test_lint_allows_birth_year_generation_bands():
    from kuloko_api.structured_db import lint_sql_semantics

    lint_sql_semantics(
        """
        SELECT CASE
            WHEN EXTRACT(YEAR FROM dob) BETWEEN 1946 AND 1964 THEN 'Baby Boomer'
            WHEN EXTRACT(YEAR FROM dob) BETWEEN 1965 AND 1980 THEN 'Gen X'
            WHEN EXTRACT(YEAR FROM dob) BETWEEN 1981 AND 1996 THEN 'Millennial'
            WHEN EXTRACT(YEAR FROM dob) BETWEEN 1997 AND 2012 THEN 'Gen Z'
            ELSE 'Other'
        END AS generation, COUNT(*) AS n
        FROM suspects GROUP BY 1
        """
    )


def test_suggest_questions_from_invoice_shaped_schema():
    from kuloko_api.structured_db import suggest_questions

    profile = {
        "tables": {
            "invoices": [
                {"name": "invoice_id", "type": "integer"},
                {"name": "total_amount", "type": "numeric"},
                {"name": "paid", "type": "boolean"},
                {"name": "invoice_date", "type": "date"},
            ]
        }
    }
    qs = suggest_questions(profile)
    texts = [q["question"] for q in qs]
    assert any("How many invoices" in t for t in texts)
    assert any("paid" in t.lower() for t in texts)
    assert any("total_amount" in t or "total amount" in t for t in texts)


def test_public_row_never_exposes_password():
    from kuloko_api.structured_db import public_connection_row
    from datetime import datetime, timezone

    row = {
        "id": "00000000-0000-0000-0000-000000000001",
        "name": "appdb",
        "host": "192.168.50.190",
        "port": 5432,
        "dbname": "appdb",
        "username": "reader",
        "password_enc": "gAAAA_should_never_leak",
        "sslmode": "prefer",
        "allowed_tables": "invoices",
        "ask_notes": "outstanding → invoices.paid = false",
        "enabled": True,
        "deactivated_at": None,
        "last_tested_at": None,
        "last_test_ok": None,
        "last_test_detail": None,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    }
    out = public_connection_row(row)
    blob = str(out)
    assert "password" not in out
    assert "password_enc" not in out
    assert "gAAAA" not in blob
    assert out["ask_notes"].startswith("outstanding")


def test_ask_notes_prompt_empty_when_blank():
    from kuloko_api.structured_db import _ask_notes_prompt_text

    assert _ask_notes_prompt_text("") == ""
    assert _ask_notes_prompt_text("   ") == ""


def test_ask_notes_prompt_includes_admin_text():
    from kuloko_api.structured_db import _ask_notes_prompt_text

    block = _ask_notes_prompt_text(
        "outstanding → invoices.paid = false\nno street column"
    )
    assert "Connection Ask context" in block
    assert "invoices.paid = false" in block
    assert "no street column" in block


def test_ask_notes_prompt_truncates_long_text():
    from kuloko_api.structured_db import _ask_notes_prompt_text

    long = "x" * 7000
    block = _ask_notes_prompt_text(long)
    assert len(block) < 6500
    assert block.rstrip().endswith("…")


def test_resolve_ask_model_env_override(monkeypatch):
    import asyncio
    from kuloko_api import structured_db as sd

    class _S:
        structured_db_llm_model = "qwen2.5-coder:14b-instruct-q5_K_M"

    monkeypatch.setattr(sd, "get_settings", lambda: _S())
    tag, ctx = asyncio.run(sd.resolve_ask_model())
    assert tag == "qwen2.5-coder:14b-instruct-q5_K_M"
    assert ctx == 4096


def test_allowlist_error_names_allowed_set():
    from kuloko_api.structured_db import StructuredDbError, validate_select
    import pytest

    with pytest.raises(StructuredDbError, match="Currently allowed"):
        validate_select(
            "SELECT * FROM arrests",
            frozenset({"suspects", "cases"}),
        )


def test_extract_from_age_is_not_a_table_ref():
    from kuloko_api.structured_db import validate_select

    sql = """
    SELECT s.first_name, s.last_name
    FROM suspects s
    JOIN arrests a ON a.suspect_id = s.suspect_id
    WHERE a.arrest_date >= CURRENT_DATE - INTERVAL '1 year'
      AND EXTRACT(YEAR FROM age(s.dob)) BETWEEN 20 AND 30
    LIMIT 100
    """
    cleaned = validate_select(
        sql, frozenset({"suspects", "arrests", "cases"}),
    )
    assert "EXTRACT" in cleaned.upper()


def test_referenced_tables_ignores_extract_from():
    from kuloko_api.structured_db import referenced_tables

    refs = referenced_tables(
        "SELECT EXTRACT(YEAR FROM age(dob)) FROM suspects JOIN arrests ON true"
    )
    assert refs == {"suspects", "arrests"}
    assert "age" not in refs

    refs2 = referenced_tables(
        "SELECT EXTRACT(YEAR FROM s.dob) FROM suspects s"
    )
    assert refs2 == {"suspects"}
    assert "s" not in refs2


def test_with_effective_allowlist_falls_back_when_no_overlap(monkeypatch):
    from kuloko_api.structured_db import ConnectionTarget, with_effective_allowlist
    import kuloko_api.structured_db as sd

    target = ConnectionTarget(
        id="1",
        name="rapsheet",
        host="h",
        port=5432,
        dbname="rapsheet",
        username="reader",
        password="x",
        sslmode="prefer",
        allowed_tables=frozenset({"customers", "invoices"}),
    )
    monkeypatch.setattr(
        sd,
        "list_visible_public_tables",
        lambda _t: ["arrests", "suspects", "cases"],
    )
    effective = with_effective_allowlist(target)
    assert "arrests" in effective.allowed_tables
    assert "customers" not in effective.allowed_tables
