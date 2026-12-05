"""Conformance tests for the Kuloko Prep appliance contract.

Run against the mock during desktop-app development; run against the real
`kuloko-api` to prove it conforms. Everything asserted here is contractual
behaviour, not mock detail — if a test fails against the real appliance, the
appliance is wrong (or the contract document has changed and this file needs
updating alongside it).

    ./.venv/Scripts/python -m pytest test_contract.py -v
    KPREP_BASE=https://query.rag.local ./.venv/Scripts/python -m pytest test_contract.py

The mock-only control endpoints are used to force outcomes. Against a real
appliance those tests skip themselves.
"""

from __future__ import annotations

import hashlib
import json
import os
import time

import pytest
import requests

BASE = os.environ.get("KPREP_BASE", "http://127.0.0.1:8787")
IS_MOCK = "127.0.0.1" in BASE or "localhost" in BASE

BUILD_ID = "0.1.0"
DOCLING_VERSION = "2.127.0"

# A minimal structurally-valid DoclingDocument. Real extractions are the
# output of `DoclingDocument.export_to_dict()`; the shape asserted by the
# appliance's structural check is what matters here.
VALID_EXTRACTION = json.dumps(
    {
        "schema_name": "DoclingDocument",
        "version": "1.7.0",
        "name": "sample",
        "body": {"self_ref": "#/body", "children": []},
        "texts": [],
    }
).encode()


def _session(username: str = "analyst", password: str = "prep") -> requests.Session:
    s = requests.Session()
    r = s.post(f"{BASE}/api/auth/login", json={"username": username, "password": password})
    r.raise_for_status()
    return s


@pytest.fixture(autouse=True)
def _reset():
    if IS_MOCK:
        requests.post(f"{BASE}/api/mock/reset")
    yield


def _control(**kwargs):
    if not IS_MOCK:
        pytest.skip("mock-only control endpoint")
    requests.post(f"{BASE}/api/mock/control", json=kwargs).raise_for_status()


def _profile_hash(s: requests.Session) -> str:
    return s.get(f"{BASE}/api/prep/bootstrap").json()["extraction_profile"]["profile_hash"]


def _token(s: requests.Session, source: bytes, filename: str, rank: int, labels=()):
    r = s.post(
        f"{BASE}/api/prep/token",
        json={
            "source_sha256": hashlib.sha256(source).hexdigest(),
            "filename": filename,
            "classification_rank": rank,
            "label_keys": list(labels),  # WP-AC4a: changed on purpose (contract v3)
        },
    )
    r.raise_for_status()
    return r.json()["token"]


def _submit(s, source: bytes, extraction: bytes | None, manifest_overrides=None):
    token = _token(s, source, "sample.pdf", 30)
    manifest = {
        "schema": "kprep/1",
        "job_id": "job-test",
        "filename": "sample.pdf",
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "extraction_sha256": hashlib.sha256(extraction).hexdigest() if extraction else None,
        "docling_version": DOCLING_VERSION if extraction else None,
        "profile_hash": _profile_hash(s) if extraction else None,
        "build_id": BUILD_ID,
        "token": token,
        "classification_rank": 30,
        "label_keys": [],  # WP-AC4a: changed on purpose (contract v3)
        "prepared_at": "2026-09-16T12:00:00Z",
    }
    manifest.update(manifest_overrides or {})
    files = {"source": ("sample.pdf", source, "application/pdf")}
    if extraction is not None:
        files["extraction"] = ("extraction.json", extraction, "application/json")
    r = s.post(
        f"{BASE}/api/prep/submit",
        data={"manifest": json.dumps(manifest)},
        files=files,
    )
    r.raise_for_status()
    return r.json()


# ==========================================================================
# Session
# ==========================================================================

def test_login_succeeds_and_sets_session():
    s = _session()
    assert s.cookies.get("kuloko_session")


def test_login_rejects_bad_password_identically_to_unknown_user():
    a = requests.post(f"{BASE}/api/auth/login", json={"username": "analyst", "password": "wrong"})
    b = requests.post(f"{BASE}/api/auth/login", json={"username": "nobody", "password": "wrong"})
    assert a.status_code == b.status_code == 401
    assert a.json() == b.json(), "unknown user must be indistinguishable from bad password"


def test_every_prep_endpoint_requires_a_session():
    anon = requests.Session()
    for method, path in [
        ("get", "/api/prep/bootstrap"),
        ("post", "/api/prep/handshake"),
        ("post", "/api/prep/token"),
        ("get", "/api/prep/register-lookup?filename=x.pdf"),
        ("get", "/api/prep/status/doc-whatever"),
    ]:
        r = getattr(anon, method)(f"{BASE}{path}", json={})
        assert r.status_code in (401, 422), f"{path} returned {r.status_code}"


def test_login_rate_limits_after_repeated_failures():
    for _ in range(6):
        r = requests.post(
            f"{BASE}/api/auth/login", json={"username": "analyst", "password": "wrong"}
        )
    assert r.status_code == 429
    assert "Retry-After" in r.headers


# ==========================================================================
# Bootstrap — the scoped assignable set
# ==========================================================================

def test_bootstrap_returns_the_whole_session_picture():
    b = _session().get(f"{BASE}/api/prep/bootstrap").json()
    for key in (
        "user", "clearance", "labels", "assignable_classifications",
        "assignable_labels", "defaults", "capabilities", "policy",
        "extraction_profile", "client_policy",
    ):
        assert key in b, f"bootstrap is missing '{key}'"
    assert b["extraction_profile"]["profile_hash"]
    assert b["extraction_profile"]["docling_version"]


def test_user_without_capability_gets_no_compartments():
    b = _session("constable").get(f"{BASE}/api/prep/bootstrap").json()
    assert b["assignable_labels"] == []
    assert "documents.compartment" not in b["capabilities"]


def test_assignable_set_is_bounded_by_clearance():
    b = _session("constable").get(f"{BASE}/api/prep/bootstrap").json()
    ceiling = b["clearance"]["rank"]
    ranks = [c["rank"] for c in b["assignable_classifications"]]
    assert ranks, "a user must be able to assign something"
    assert max(ranks) <= ceiling, "assignable set exceeds the user's clearance ceiling"


def test_default_classification_is_within_the_assignable_set():
    for user in ("analyst", "constable"):
        b = _session(user).get(f"{BASE}/api/prep/bootstrap").json()
        ranks = [c["rank"] for c in b["assignable_classifications"]]
        assert b["defaults"]["classification_rank"] in ranks
        assert b["defaults"]["label_keys"] == [], "no label by default (D8)"  # WP-AC4a: changed on purpose


def test_a_user_never_sees_a_compartment_outside_their_scope():
    """The strongest form of the no-oracle rule: op-selkirk exists on this
    appliance but appears nowhere in either user's bootstrap payload."""
    for user in ("analyst", "constable"):
        body = _session(user).get(f"{BASE}/api/prep/bootstrap").text
        assert "selkirk" not in body.lower()
        assert "Selkirk" not in body


# ==========================================================================
# Handshake
# ==========================================================================

def test_handshake_accepts_a_matching_client():
    s = _session()
    r = s.post(
        f"{BASE}/api/prep/handshake",
        json={
            "build_id": BUILD_ID,
            "docling_version": DOCLING_VERSION,
            "profile_hash": _profile_hash(s),
        },
    ).json()
    assert r["status"] == "ok"


def test_handshake_rejects_a_mismatched_docling_version():
    s = _session()
    r = s.post(
        f"{BASE}/api/prep/handshake",
        json={
            "build_id": BUILD_ID,
            "docling_version": "2.0.0",
            "profile_hash": _profile_hash(s),
        },
    ).json()
    assert r["status"] == "unsupported"
    assert r["message"], "unsupported must carry an actionable message"


def test_handshake_rejects_a_mismatched_profile_hash():
    """Version parity alone is insufficient — the same Docling with different
    options produces different text."""
    s = _session()
    r = s.post(
        f"{BASE}/api/prep/handshake",
        json={
            "build_id": BUILD_ID,
            "docling_version": DOCLING_VERSION,
            "profile_hash": "0" * 64,
        },
    ).json()
    assert r["status"] == "unsupported"


# ==========================================================================
# Token — the appliance re-validates the classification choice
# ==========================================================================

def test_token_binds_the_source_hash():
    s = _session()
    token = _token(s, b"hello", "a.pdf", 30)
    payload = json.loads(bytes.fromhex(token.split(".")[0]))
    assert payload["source_sha256"] == hashlib.sha256(b"hello").hexdigest()


def test_token_refuses_a_classification_above_the_users_ceiling():
    s = _session("constable")  # ceiling 30
    r = s.post(
        f"{BASE}/api/prep/token",
        json={
            "source_sha256": hashlib.sha256(b"x").hexdigest(),
            "filename": "a.pdf",
            "classification_rank": 50,
            "label_keys": [],  # WP-AC4a: changed on purpose (contract v3)
        },
    )
    assert r.status_code == 403
    assert r.json()["detail"], "a refusal must carry the appliance's own reason text"


def test_compartment_outside_scope_is_404_not_403():
    """403 would confirm the compartment exists. It must be indistinguishable
    from a compartment that does not exist at all."""
    s = _session("analyst")  # holds the capability, but not op-selkirk
    real_but_out_of_scope = s.post(
        f"{BASE}/api/prep/token",
        json={
            "source_sha256": hashlib.sha256(b"x").hexdigest(),
            "filename": "a.pdf",
            "classification_rank": 30,
            "label_keys": ["op-selkirk"],  # WP-AC4a: changed on purpose
        },
    )
    imaginary = s.post(
        f"{BASE}/api/prep/token",
        json={
            "source_sha256": hashlib.sha256(b"x").hexdigest(),
            "filename": "a.pdf",
            "classification_rank": 30,
            "label_keys": ["op-does-not-exist"],  # WP-AC4a: changed on purpose
        },
    )
    assert real_but_out_of_scope.status_code == 404
    assert real_but_out_of_scope.status_code == imaginary.status_code
    assert real_but_out_of_scope.json() == imaginary.json()


def test_user_without_capability_cannot_assign_any_compartment():
    s = _session("constable")
    r = s.post(
        f"{BASE}/api/prep/token",
        json={
            "source_sha256": hashlib.sha256(b"x").hexdigest(),
            "filename": "a.pdf",
            "classification_rank": 30,
            "label_keys": ["op-northfield"],  # WP-AC4a: changed on purpose
        },
    )
    assert r.status_code == 404


# ==========================================================================
# Submit — verify, then bypass
# ==========================================================================

def test_valid_package_is_accepted_bypass():
    r = _submit(_session(), b"source bytes", VALID_EXTRACTION)
    assert r["outcome"] == "accepted-bypass"
    assert r["reason"] is None
    assert r["document_id"]


def test_absent_extraction_is_fallback_not_rejection():
    """A file whose local parse failed is sent source-only. That is a success."""
    r = _submit(_session(), b"source bytes", None)
    assert r["outcome"] == "accepted-fallback"
    assert r["reason"]


def test_tampered_extraction_is_fallback():
    s = _session()
    source = b"source bytes"
    token = _token(s, source, "sample.pdf", 30)
    manifest = {
        "schema": "kprep/1", "job_id": "j", "filename": "sample.pdf",
        "source_sha256": hashlib.sha256(source).hexdigest(),
        # hash of the ORIGINAL extraction...
        "extraction_sha256": hashlib.sha256(VALID_EXTRACTION).hexdigest(),
        "docling_version": DOCLING_VERSION, "profile_hash": _profile_hash(s),
        "build_id": BUILD_ID, "token": token,
        "classification_rank": 30, "label_keys": [],  # WP-AC4a: changed on purpose (contract v3)
        "prepared_at": "2026-09-16T12:00:00Z",
    }
    # ...but we send different bytes.
    r = s.post(
        f"{BASE}/api/prep/submit",
        data={"manifest": json.dumps(manifest)},
        files={
            "source": ("sample.pdf", source, "application/pdf"),
            "extraction": ("extraction.json", VALID_EXTRACTION + b" tampered", "application/json"),
        },
    ).json()
    assert r["outcome"] == "accepted-fallback"
    assert "match" in r["reason"].lower()


def test_changed_source_is_fallback():
    """The file was edited on the share between token and upload."""
    s = _session()
    token = _token(s, b"original", "sample.pdf", 30)
    manifest = {
        "schema": "kprep/1", "job_id": "j", "filename": "sample.pdf",
        "source_sha256": hashlib.sha256(b"original").hexdigest(),
        "extraction_sha256": hashlib.sha256(VALID_EXTRACTION).hexdigest(),
        "docling_version": DOCLING_VERSION, "profile_hash": _profile_hash(s),
        "build_id": BUILD_ID, "token": token,
        "classification_rank": 30, "label_keys": [],  # WP-AC4a: changed on purpose (contract v3)
        "prepared_at": "2026-09-16T12:00:00Z",
    }
    r = s.post(
        f"{BASE}/api/prep/submit",
        data={"manifest": json.dumps(manifest)},
        files={
            "source": ("sample.pdf", b"CHANGED ON DISK", "application/pdf"),
            "extraction": ("extraction.json", VALID_EXTRACTION, "application/json"),
        },
    ).json()
    assert r["outcome"] == "accepted-fallback"


def test_structurally_invalid_extraction_is_fallback():
    r = _submit(_session(), b"source bytes", b"this is not DoclingDocument JSON")
    assert r["outcome"] == "accepted-fallback"
    assert "structural" in r["reason"].lower()


def test_stale_docling_version_is_fallback():
    r = _submit(
        _session(), b"source bytes", VALID_EXTRACTION,
        manifest_overrides={"docling_version": "2.0.0"},
    )
    assert r["outcome"] == "accepted-fallback"


def test_a_type_the_appliance_does_not_ingest_is_rejected():
    """The desktop app filters these out using the `accepted_types` this
    appliance published. That is a courtesy to the user, not a control — the
    app runs on the user's workstation and a modified one can send anything.

    So the appliance checks too, exactly as it re-checks a classification it
    already told the client about.

    `rejected` rather than `accepted-fallback`, because there is no fallback:
    the appliance cannot parse this type either. A genuine refusal, not a
    client-side problem.
    """
    s = _session()
    source = b"plain text"
    # `.7z` rather than `.zip`: zip is now an accepted type, because the client
    # may SELECT one to expand. It is refused at submit for a different and
    # stronger reason — see the container test below. Using it here would test
    # that rule while claiming to test this one.
    token = _token(s, source, "archive.7z", 30)
    manifest = {
        "schema": "kprep/1", "job_id": "j", "filename": "archive.7z",
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "extraction_sha256": hashlib.sha256(VALID_EXTRACTION).hexdigest(),
        "docling_version": DOCLING_VERSION, "profile_hash": _profile_hash(s),
        "build_id": BUILD_ID, "token": token,
        "classification_rank": 30, "label_keys": [],  # WP-AC4a: changed on purpose (contract v3)
        "prepared_at": "2026-09-16T12:00:00Z",
    }
    r = s.post(
        f"{BASE}/api/prep/submit",
        data={"manifest": json.dumps(manifest)},
        files={
            "source": ("archive.7z", source, "application/x-7z-compressed"),
            "extraction": ("extraction.json", VALID_EXTRACTION, "application/json"),
        },
    ).json()
    assert r["outcome"] == "rejected"
    assert ".7z" in r["reason"]


@pytest.mark.parametrize("filename", ["archive.zip", "mailbox.pst", "mailbox.ost"])
def test_a_container_is_never_ingested_as_a_document(filename):
    """The one outcome that cannot be walked back.

    An archive ingested whole has filed every document inside it at whatever
    classification the user picked for the archive — including documents that
    user may not be cleared to classify, and including documents nobody has
    ever looked at. Each member must arrive as its own submission with its own
    token and its own human-chosen classification.

    Enforced HERE and not only in the client, for the usual reason: the client
    runs on the user's workstation and a modified one can send anything.

    Added after a real defect. `zip`/`pst`/`ost` were added to
    `accepted_types` in preparation for the expansion workflow, before the
    client could expand anything — and a zip went up whole, passed the
    accepted-type check, and was ingested as one document at Restricted.
    """
    s = _session()
    source = b"PK\x03\x04 not really an archive"
    token = _token(s, source, filename, 30)
    manifest = {
        "schema": "kprep/1", "job_id": "j", "filename": filename,
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "extraction_sha256": hashlib.sha256(VALID_EXTRACTION).hexdigest(),
        "docling_version": DOCLING_VERSION, "profile_hash": _profile_hash(s),
        "build_id": BUILD_ID, "token": token,
        "classification_rank": 30, "label_keys": [],  # WP-AC4a: changed on purpose (contract v3)
        "prepared_at": "2026-09-16T12:00:00Z",
    }
    r = s.post(
        f"{BASE}/api/prep/submit",
        data={"manifest": json.dumps(manifest)},
        files={
            "source": (filename, source, "application/octet-stream"),
            "extraction": ("extraction.json", VALID_EXTRACTION, "application/json"),
        },
    ).json()
    assert r["outcome"] == "rejected", "a container must never be ingested whole"
    assert "own classification" in r["reason"]


def test_accepted_types_is_published_so_the_client_can_warn_early():
    """The client needs the list up front to badge unsupported files before the
    user presses Process — a round trip per file just to learn the appliance
    will refuse it is a poor experience on a batch of 500."""
    b = _session().get(f"{BASE}/api/prep/bootstrap").json()
    accepted = b["policy"]["accepted_types"]
    assert accepted, "the appliance must publish what it ingests"
    assert "pdf" in accepted
    # Plain text IS accepted. Docling routes .txt through its Markdown
    # backend, and police work is full of plain-text logs and device dumps.
    assert "txt" in accepted
    # Containers the client can expand ARE accepted, because the client must
    # be allowed to select one. They are not ingestable: `container_types`
    # names them, and submit rejects them outright.
    containers = b["policy"]["container_types"]
    assert set(containers) <= set(accepted), (
        "a container the client may not select is a container it cannot expand"
    )
    for container in containers:
        assert container in accepted

    # Containers with no reader stay out of both lists. They would be
    # ingested whole or not at all, and "not at all" is the right answer.
    for unreadable in ("7z", "rar", "tar"):
        assert unreadable not in accepted, f"{unreadable} cannot be expanded"


def test_replayed_token_is_rejected():
    s = _session()
    source = b"source bytes"
    token = _token(s, source, "sample.pdf", 30)
    manifest = {
        "schema": "kprep/1", "job_id": "j", "filename": "sample.pdf",
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "extraction_sha256": hashlib.sha256(VALID_EXTRACTION).hexdigest(),
        "docling_version": DOCLING_VERSION, "profile_hash": _profile_hash(s),
        "build_id": BUILD_ID, "token": token,
        "classification_rank": 30, "label_keys": [],  # WP-AC4a: changed on purpose (contract v3)
        "prepared_at": "2026-09-16T12:00:00Z",
    }
    files = lambda: {
        "source": ("sample.pdf", source, "application/pdf"),
        "extraction": ("extraction.json", VALID_EXTRACTION, "application/json"),
    }
    first = s.post(f"{BASE}/api/prep/submit", data={"manifest": json.dumps(manifest)}, files=files()).json()
    second = s.post(f"{BASE}/api/prep/submit", data={"manifest": json.dumps(manifest)}, files=files()).json()
    assert first["outcome"] == "accepted-bypass"
    assert second["outcome"] == "rejected"


def test_original_is_retained_regardless_of_outcome():
    """G-6: the appliance records the source hash whether it used the client's
    extraction or its own."""
    if not IS_MOCK:
        pytest.skip("provenance inspection is mock-only")
    s = _session()
    bypass = _submit(s, b"aaa", VALID_EXTRACTION)
    fallback = _submit(s, b"bbb", None)
    docs = requests.get(f"{BASE}/api/mock/state").json()["documents"]
    assert docs[bypass["document_id"]]["provenance"]["source_sha256"] == hashlib.sha256(b"aaa").hexdigest()
    assert docs[fallback["document_id"]]["provenance"]["source_sha256"] == hashlib.sha256(b"bbb").hexdigest()


def test_provenance_records_which_engine_produced_the_text():
    if not IS_MOCK:
        pytest.skip("provenance inspection is mock-only")
    s = _session()
    bypass = _submit(s, b"aaa", VALID_EXTRACTION)
    fallback = _submit(s, b"bbb", None)
    docs = requests.get(f"{BASE}/api/mock/state").json()["documents"]
    assert docs[bypass["document_id"]]["provenance"]["extraction_source"] == "client"
    assert docs[fallback["document_id"]]["provenance"]["extraction_source"] == "appliance"
    assert docs[fallback["document_id"]]["provenance"]["fallback_reason"]


# ==========================================================================
# Status — Sent is not Ingested
# ==========================================================================

def test_submit_response_is_not_a_terminal_state():
    """The whole point of /status. `submit` returning 200 means custody, not
    completion."""
    _control(ingest_delay_seconds=30)
    s = _session()
    r = _submit(s, b"source bytes", VALID_EXTRACTION)
    st = s.get(f"{BASE}/api/prep/status/{r['document_id']}").json()
    assert st["status"] == "accumulating", "a just-submitted document must not be terminal"


def test_status_reaches_a_terminal_state():
    _control(ingest_delay_seconds=0)
    s = _session()
    r = _submit(s, b"source bytes", VALID_EXTRACTION)
    st = s.get(f"{BASE}/api/prep/status/{r['document_id']}").json()
    assert st["status"] in ("finalized", "skipped_empty", "failed", "stalled")


def test_status_carries_the_fallback_reason_through_to_ingestion():
    _control(ingest_delay_seconds=0)
    s = _session()
    r = _submit(s, b"source bytes", None)
    st = s.get(f"{BASE}/api/prep/status/{r['document_id']}").json()
    assert st["outcome"] == "accepted-fallback"
    assert st["fallback_reason"], "the user must still see why, after ingestion"


def test_another_users_document_is_not_found():
    s = _session("analyst")
    r = _submit(s, b"source bytes", VALID_EXTRACTION)
    other = _session("constable")
    assert other.get(f"{BASE}/api/prep/status/{r['document_id']}").status_code == 404


def test_every_terminal_status_can_be_observed():
    """The desktop app must render all of these; they must all be reachable."""
    s = _session()
    r = _submit(s, b"source bytes", VALID_EXTRACTION)
    for state in ("accumulating", "finalized", "skipped_empty", "failed", "stalled"):
        _control(force_status=state)
        assert s.get(f"{BASE}/api/prep/status/{r['document_id']}").json()["status"] == state


# ==========================================================================
# Register lookup
# ==========================================================================

def _lookup(s: requests.Session, filename: str) -> list[dict]:
    r = s.get(f"{BASE}/api/prep/register-lookup", params={"filename": filename})
    r.raise_for_status()
    return r.json()["matches"]


def test_register_lookup_finds_a_visible_duplicate():
    """Contract v2: a visible same-name document comes back as a Replace
    target, with its identity and current level."""
    s = _session()
    matches = _lookup(s, "quarterly-threat-assessment.pdf")
    assert len(matches) == 1
    m = matches[0]
    assert set(m) == {"document", "display_name", "level", "added_at", "added_by"}
    assert m["display_name"] == "quarterly-threat-assessment.pdf"
    assert set(m["level"]) == {"rank", "code", "label"}
    assert isinstance(m["level"]["rank"], int)


def test_register_lookup_hides_a_document_in_an_unseen_compartment():
    """No-oracle: a real document the user cannot see must look exactly like a
    filename that was never uploaded."""
    s = _session("analyst")  # cannot see op-selkirk
    hidden = s.get(
        f"{BASE}/api/prep/register-lookup", params={"filename": "selkirk-warrant.docx"}
    )
    miss = s.get(
        f"{BASE}/api/prep/register-lookup", params={"filename": "no-such-file-anywhere.docx"}
    )
    assert hidden.status_code == miss.status_code
    assert hidden.json() == miss.json() == {"matches": []}


def test_register_lookup_respects_compartment_scope_per_user():
    analyst = _session("analyst")  # can see op-northfield
    constable = _session("constable")  # cannot
    assert len(_lookup(analyst, "northfield-surveillance-log.pdf")) == 1
    assert _lookup(constable, "northfield-surveillance-log.pdf") == []


def test_register_lookup_hides_a_document_above_clearance():
    if not IS_MOCK:
        pytest.skip("mock fixture")
    assert len(_lookup(_session("analyst"), "annual-review.pdf")) == 1
    assert _lookup(_session("constable"), "annual-review.pdf") == []  # rank 50 > 30


def test_register_lookup_lists_every_visible_match():
    """Several documents share a display name: all are offered, each with its
    own identity, so the user can pick which one to replace."""
    if not IS_MOCK:
        pytest.skip("mock fixture")
    matches = _lookup(_session(), "case-notes.docx")
    assert len(matches) == 2
    assert len({m["document"] for m in matches}) == 2
    assert all(m["display_name"] == "case-notes.docx" for m in matches)


# ==========================================================================
# Document identity and replace (contract v2)
# ==========================================================================

def _token_raw(s: requests.Session, source: bytes, filename: str, rank: int, replace=None):
    body = {
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "filename": filename,
        "classification_rank": rank,
    }
    if replace is not None:
        body["replace"] = replace
    return s.post(f"{BASE}/api/prep/token", json=body)


def test_api_level_is_6():
    # WP-AC4a: changed on purpose — Prep contract v3 (labels) is API level 6.
    assert requests.get(f"{BASE}/api/version").json()["api_level"] >= 6


# ==========================================================================
# Labels, many per document (contract v3, WP-AC4a)
# ==========================================================================

def test_bootstrap_labels_carry_visibility():
    b = _session("analyst").get(f"{BASE}/api/prep/bootstrap").json()
    assert b["assignable_labels"], "positive control: the analyst may label"
    for lab in b["assignable_labels"]:
        assert set(lab) == {"key", "label", "visibility"}
        assert lab["visibility"] in ("open", "need_to_know")
    assert "assignable_compartments" not in b
    assert "compartment_key" not in b["defaults"]


def test_token_accepts_several_labels():
    s = _session("analyst")
    keys = [lab["key"] for lab in s.get(f"{BASE}/api/prep/bootstrap").json()["assignable_labels"]]
    assert len(keys) >= 2, "fixture: the analyst is offered at least two labels"
    assert _token(s, b"two-labels", "a.pdf", 30, keys[:2])


def test_one_out_of_scope_label_refuses_the_whole_set_identically():
    """One unassignable key among held ones is the same 404 as one that does
    not exist — the set is refused whole, with no hint which key failed."""
    s = _session("analyst")

    def tok(keys):
        return s.post(f"{BASE}/api/prep/token", json={
            "source_sha256": hashlib.sha256(b"x").hexdigest(), "filename": "a.pdf",
            "classification_rank": 30, "label_keys": keys})

    assert tok(["op-northfield"]).status_code == 200  # positive control
    mixed = tok(["op-northfield", "op-selkirk"])
    imaginary = tok(["op-northfield", "op-does-not-exist"])
    assert mixed.status_code == 404
    assert mixed.status_code == imaginary.status_code
    assert mixed.json() == imaginary.json()


def test_replace_a_visible_document_is_tokenised():
    s = _session()
    target = _lookup(s, "quarterly-threat-assessment.pdf")[0]["document"]
    r = _token_raw(s, b"x", "quarterly-threat-assessment.pdf", 30, replace=target)
    assert r.status_code == 200, r.text


def test_replace_a_hidden_or_missing_document_is_one_404():
    """Hidden and nonexistent are one answer, byte for byte (D4)."""
    s = _session("analyst")  # cannot see op-selkirk
    hidden = _token_raw(s, b"x", "selkirk-warrant.docx", 30, replace="selkirk-warrant.docx")
    missing = _token_raw(s, b"x", "nothing.docx", 30, replace="nothing__000000000000.docx")
    assert hidden.status_code == missing.status_code == 404
    assert hidden.json() == missing.json() == {"detail": "document not found"}


def test_replace_a_held_document_is_409():
    if not IS_MOCK:
        pytest.skip("mock fixture")
    s = _session()
    held = next(m for m in _lookup(s, "case-notes.docx") if m["added_by"] == "Constable")
    r = _token_raw(s, b"x", "case-notes.docx", 30, replace=held["document"])
    assert r.status_code == 409
    assert r.json() == {"detail": "under legal hold"}


def test_replace_with_another_file_type_is_422():
    s = _session()
    target = _lookup(s, "quarterly-threat-assessment.pdf")[0]["document"]
    r = _token_raw(s, b"x", "quarterly-threat-assessment.docx", 30, replace=target)
    assert r.status_code == 422
    assert r.json()["detail"] == (
        "A replacement must be the same file type as the document it replaces."
    )


# ==========================================================================
# Forced outcomes — the desktop app's error paths must be buildable
# ==========================================================================

@pytest.mark.parametrize("outcome", ["accepted-bypass", "accepted-fallback", "rejected"])
def test_every_outcome_can_be_forced(outcome):
    _control(force_outcome=outcome, force_outcome_reason="forced for testing")
    r = _submit(_session(), b"source bytes", VALID_EXTRACTION)
    assert r["outcome"] == outcome


def test_session_expiry_can_be_forced_mid_session():
    s = _session()
    _control(expire_session=True)
    assert s.get(f"{BASE}/api/prep/bootstrap").status_code == 401


# ==========================================================================
# Ingest capacity
# ==========================================================================
#
# Until `ingest_workers` existed, every document's delay ran from its own
# submit with no queue and no limit: submit a thousand and all thousand
# finalised together. That models infinite capacity, and it FLATTERS a client
# that assumes concurrency — a batch would look fast here and take hours
# against an appliance that ingests one at a time, with nothing in the suite
# noticing. These pin the difference so it is testable rather than assumed.

def _submit_batch(s, n: int, delay: float, workers: int | None) -> list[str]:
    requests.post(f"{BASE}/api/mock/control", json={
        "ingest_delay_seconds": delay, "ingest_workers": workers,
    })
    ids = []
    for i in range(n):
        source = f"batch-{i}".encode()
        token = _token(s, source, f"batch{i}.eml", 30)
        manifest = {
            "schema": "kprep/1", "job_id": "batch", "filename": f"batch{i}.eml",
            "source_sha256": hashlib.sha256(source).hexdigest(),
            "extraction_sha256": hashlib.sha256(VALID_EXTRACTION).hexdigest(),
            "docling_version": DOCLING_VERSION, "profile_hash": _profile_hash(s),
            "build_id": BUILD_ID, "token": token,
            "classification_rank": 30, "label_keys": [],  # WP-AC4a: changed on purpose (contract v3)
            "prepared_at": "2026-09-17T12:00:00Z",
        }
        r = s.post(
            f"{BASE}/api/prep/submit",
            data={"manifest": json.dumps(manifest)},
            files={
                "source": (f"batch{i}.eml", source, "application/octet-stream"),
                "extraction": ("extraction.json", VALID_EXTRACTION, "application/json"),
            },
        ).json()
        ids.append(r["document_id"])
    return ids


def _statuses(s, ids: list[str]) -> list[str]:
    return [s.get(f"{BASE}/api/prep/status/{d}").json()["status"] for d in ids]


def test_unlimited_workers_finish_together():
    """The historical behaviour, kept as the default: no queue at all."""
    s = _session()
    ids = _submit_batch(s, 4, delay=0.4, workers=0)
    time.sleep(0.8)
    assert all(x == "finalized" for x in _statuses(s, ids)), (
        "with unlimited capacity every document's clock runs from its own submit"
    )


def test_one_worker_finishes_them_in_order():
    """A serial appliance. The fourth document waits for the first three.

    This is the case that decides whether mailbox ingest is viable at all: at
    6 s each, 2,619 members is 4.4 hours ON THE APPLIANCE, and no client change
    can shorten it.
    """
    s = _session()
    ids = _submit_batch(s, 4, delay=0.5, workers=1)

    # Immediately: nothing is done, and only the first is even being worked on.
    assert _statuses(s, ids) == ["accumulating"] * 4

    time.sleep(0.75)
    done = _statuses(s, ids)
    assert done[0] == "finalized", "the first document should be through"
    assert done[3] == "accumulating", "the last must still be queued behind it"

    # And they complete in submission order rather than all at once.
    time.sleep(1.6)
    assert _statuses(s, ids)[:3] == ["finalized"] * 3


def test_two_workers_are_twice_as_quick_as_one():
    """Capacity is what sets the floor, and it is now measurable."""
    s = _session()

    ids = _submit_batch(s, 4, delay=0.5, workers=2)
    time.sleep(1.2)  # 4 documents, 2 at a time, 0.5s each -> ~1.0s
    assert all(x == "finalized" for x in _statuses(s, ids))

    ids = _submit_batch(s, 4, delay=0.5, workers=1)
    time.sleep(1.2)  # the same batch serially needs ~2.0s
    assert "accumulating" in _statuses(s, ids), (
        "a serial appliance must still be working when a 2-worker one is done"
    )


def test_capacity_defaults_to_unlimited_so_existing_behaviour_is_unchanged():
    b = _session().get(f"{BASE}/api/mock/state").json()
    assert b["control"]["ingest_workers"] is None
