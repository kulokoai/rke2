"""WP-AC6 — case lifecycle: the pure parts (no database).

The review flag (NIST AC-2: overdue is read-time, nothing auto-revokes), the
route surface (every lifecycle action exists, custodian routes under
/api/custodian, owner/deputy routes under /api/cases/{handle}), and the
locked sentences. The database behaviour is checkpoint_wp_ac5a.sh 13-17.
"""

from datetime import datetime, timedelta, timezone

from kuloko_api.routers import cases


def _paths(method: str) -> set[str]:
    return {r.path for r in cases.router.routes if method in getattr(r, "methods", set())}


def test_overdue_only_for_live_states_past_due():
    past = datetime.now(timezone.utc) - timedelta(days=1)
    future = datetime.now(timezone.utc) + timedelta(days=1)
    assert cases._review_fields(past, "open")["overdue"] is True
    assert cases._review_fields(past, "closed")["overdue"] is True   # closed keeps its cycle
    assert cases._review_fields(past, "archived")["overdue"] is False
    assert cases._review_fields(past, "retired")["overdue"] is False
    assert cases._review_fields(future, "open")["overdue"] is False
    assert cases._review_fields(None, "open") == {"review_due": None, "overdue": False}


def test_lifecycle_routes_exist():
    post = _paths("POST")
    for p in ("/api/cases/{handle}/close", "/api/cases/{handle}/reopen",
              "/api/cases/{handle}/recertify", "/api/cases/{handle}/deputy",
              "/api/cases/{handle}/members/{user_id}/confirm",
              "/api/custodian/cases/{handle}/archive", "/api/custodian/cases/{handle}/reactivate",
              "/api/custodian/cases/{handle}/retire", "/api/custodian/cases/{handle}/owner",
              "/api/custodian/cases/{handle}/emergency-member"):
        assert p in post, p
    get = _paths("GET")
    assert "/api/custodian/cases/{handle}" in get
    assert "/api/custodian/cases/{handle}/reactivate-preview" in get


def test_custodian_routes_require_the_custodian_slug():
    # Every /api/custodian route depends on require("cases.custodian").
    for r in cases.router.routes:
        if not r.path.startswith("/api/custodian"):
            continue
        deps = [d.call for d in r.dependant.dependencies]
        names = " ".join(getattr(d, "__qualname__", repr(d)) for d in deps)
        assert "require" in names, (r.path, names)


def test_locked_sentences():
    assert cases.RETIRE_REFUSAL == "Retire is possible only once the case holds no documents."
    assert cases.EMERGENCY_REASON_MIN >= 10
    assert cases.DEFAULT_REVIEW_DAYS == 90
