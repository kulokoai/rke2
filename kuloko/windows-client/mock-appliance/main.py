"""Kuloko Prep — mock appliance.

CONFIDENTIAL. Patent application in preparation. Do not distribute outside
Kuloko AI Foundry Inc.

WHAT THIS IS
------------
An executable specification of the appliance-side contract the Kuloko Prep
desktop app depends on. The desktop app is built against this; the Kuloko
core team implements the same behaviour in `kuloko-api`. Where this file and
`docs/APPLIANCE-CONTRACT.md` disagree, the prose document is the intent and
this file has a bug.

Field names and paths are proposals. The *behaviour* is not:

  1. The appliance is the only place a security decision is made. The desktop
     app never computes eligibility, never decides what a user may assign,
     and never asserts that its own output is trustworthy.
  2. Verify, then bypass. A prepared package is trusted only after the
     appliance has re-derived everything it can re-derive.
  3. Fallback is an acceptance, never a rejection. If the appliance decides to
     re-parse a document itself, the document is still ingested and the user
     is shown a success with the reason.
  4. No-oracle. A user must not be able to learn of the existence of a
     classification, a compartment, or a document that is outside their scope.
     "Not permitted" and "does not exist" must be indistinguishable.

WHAT THIS IS NOT
----------------
Not secure. Loopback only, plaintext passwords, an HMAC key generated at
startup. Every shortcut is marked MOCK-ONLY.

RUN
---
    pip install -r requirements.txt
    python -m uvicorn main:app --host 127.0.0.1 --port 8787

OpenAPI at http://127.0.0.1:8787/docs — the generated schema doubles as the
machine-readable contract.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
import uuid
from typing import Any, Literal

from fastapi import Cookie, FastAPI, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

import faces_mock
import fixtures

app = FastAPI(
    title="Kuloko Prep — mock appliance",
    # kprep-contract/2 (WP-AC2): document identities, `replace` on the
    # token, and register-lookup's `matches`. API level 4; WP-AC3a raised the
    # appliance to 5 (levels as a held set), no Prep contract change (A-5).
    # kprep-contract/3 (WP-AC4a, API level 6): labels, many per document —
    # `assignable_labels`, `defaults.label_keys`, token `label_keys`.
    version="kprep-contract/3",
    description=__doc__,
)

# MOCK-ONLY: the real appliance signs tokens with a key from its own secret
# store. Regenerating per-process is deliberate — it means a token cannot
# survive a mock restart, which is a cheap way to exercise the client's
# "token rejected, re-request" path.
_TOKEN_KEY = secrets.token_bytes(32)

SESSION_TTL_SECONDS = 60 * 60
TOKEN_TTL_SECONDS = 15 * 60

# How long a submitted document spends `accumulating` before it reaches a
# terminal state. The real appliance's chunk+embed pipeline takes genuinely
# variable time; a fixed delay here is enough to prove the desktop app polls
# rather than declaring "Done" on the submit response.
INGEST_DELAY_SECONDS = 6.0

# How many documents this appliance ingests AT ONCE. None means unlimited.
#
# Unlimited is the historical behaviour and stays the default, but it is a
# fiction worth naming: until this existed, every document's delay ran from
# its own submit, with no queue and no worker limit. Submit a thousand
# documents in one second and all thousand finalised six seconds later.
#
# That models an appliance with infinite capacity, and it FLATTERS a client
# that assumes concurrency. A desktop client measured against it looks fast
# whatever the real appliance does — 2,619 members would appear to finish in
# seconds here and take 4.4 hours against an appliance that ingests one at a
# time. The mock could not tell the difference, and neither could the suite.
#
# Set `ingest_workers` to model a bounded pool, so the difference is testable
# rather than assumed. The real `kuloko-api`'s number is a question for the
# core team; this is how the client's behaviour against any answer is checked.
INGEST_WORKERS = None


# ==========================================================================
# In-memory server state
# ==========================================================================

_sessions: dict[str, dict[str, Any]] = {}
_documents: dict[str, dict[str, Any]] = {}
_spent_tokens: set[str] = set()
_login_failures: dict[str, list[float]] = {}

# Test controls — see `POST /api/mock/control`. None means "behave normally".
_control: dict[str, Any] = {
    "force_handshake": None,      # ok | update-available | unsupported
    "force_outcome": None,        # accepted-bypass | accepted-fallback | rejected
    "force_outcome_reason": None,
    "force_token_refusal": None,  # a refusal reason string
    "force_status": None,         # accumulating | finalized | skipped_empty | failed | stalled
    "ingest_delay_seconds": None,
    "ingest_workers": None,       # None = unlimited; an int models a queue
    "latency_ms": 0,
    "expire_session": False,
}


# MOCK-ONLY: when set, every submitted package is written here so a developer
# can read what the client actually produced. See `_capture`.
#
# The real appliance must NOT implement this. It already stores the original
# and the extraction through its own retained-document path, with the access
# controls that go with them; this is a flat directory with none.
CAPTURE_DIR = os.environ.get("KPREP_CAPTURE_DIR")

# Keep in step with API_LEVEL in backend/kuloko_api/build_info.py, or the
# desktop will call the mock too old to use.
# 5 = WP-AC3a (levels as a held set). 6 = WP-AC4a (Prep contract v3: labels).
# 7 = WP-AC5a (Prep contract v4: case_handle, member_cases).
# 8 = WP-AC6 (case lifecycle; no Prep contract change).
# 9 = WP-AC5F-1 (organisation profile; no Prep contract change).
# 10 = WP-OR1 (previews, origins; Prep manifest may carry location).
MOCK_API_LEVEL = 10


def _readable(extraction: bytes) -> str:
    """Render a DoclingDocument into plain text, for eyeballing.

    Lossy on purpose — this is for a human checking "did it read the tables,
    did OCR pick up the scan", not for anything the pipeline consumes. The
    bytes the appliance actually chunks are the JSON, saved alongside.
    """
    try:
        doc = json.loads(extraction.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return "<not valid DoclingDocument JSON>"

    lines: list[str] = []
    for item in doc.get("texts", []):
        text = item.get("text", "")
        if not text:
            continue
        label = item.get("label", "")
        if label in ("section_header", "title"):
            lines.append(f"\n## {text}\n")
        else:
            lines.append(text)

    for table in doc.get("tables", []):
        lines.append("\n[table]")
        for cell in table.get("data", {}).get("table_cells", []):
            if cell.get("text"):
                lines.append(f"  {cell['text']}")

    return "\n".join(lines) if lines else "<no text extracted>"


def _capture(document_id: str, manifest: dict, source: bytes, extraction: bytes | None) -> None:
    """MOCK-ONLY. Write a submitted package somewhere a developer can read it.

    This exists because the desktop app deliberately provides no viewer for
    extraction output (FR-T6) — a viewer is how classified text reaches a
    screenshot. Verification belongs on the appliance side, which is where the
    content is going anyway.
    """
    if not CAPTURE_DIR:
        return
    folder = os.path.join(CAPTURE_DIR, f"{document_id}_{manifest.get('filename', 'document')}")
    os.makedirs(folder, exist_ok=True)

    with open(os.path.join(folder, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    with open(os.path.join(folder, "source" + os.path.splitext(manifest.get("filename", ""))[1]), "wb") as f:
        f.write(source)
    if extraction is not None:
        # The exact bytes that arrived — this is what the hash covers and what
        # the appliance would chunk.
        with open(os.path.join(folder, "extraction.json"), "wb") as f:
            f.write(extraction)
        # And a readable rendering of the same thing.
        with open(os.path.join(folder, "extraction.txt"), "w", encoding="utf-8") as f:
            f.write(_readable(extraction))


def _profile_hash() -> str:
    """Canonical hash of the extraction profile's options.

    Serialisation is pinned here because the sidecar must reproduce it byte
    for byte: JSON, sorted keys, no whitespace, UTF-8, SHA-256, lowercase hex.
    See `sidecar/profile.py` for the other half.
    """
    canonical = json.dumps(
        fixtures.EXTRACTION_PROFILE["options"],
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


fixtures.EXTRACTION_PROFILE["profile_hash"] = _profile_hash()


# ==========================================================================
# Session handling
# ==========================================================================

def _require_session(session: str | None) -> dict[str, Any]:
    """Resolve the session cookie to a user, or raise 401.

    Every prep endpoint calls this first. A 401 is the desktop app's signal to
    discard its in-memory credential and return the user to sign-in; it must
    never retry with the same cookie.
    """
    if _control["expire_session"]:
        raise HTTPException(status_code=401, detail="session expired")
    if not session or session not in _sessions:
        raise HTTPException(status_code=401, detail="not signed in")
    record = _sessions[session]
    if time.time() > record["expires_at"]:
        del _sessions[session]
        raise HTTPException(status_code=401, detail="session expired")
    return fixtures.USERS[record["username"]]


@app.middleware("http")
async def _inject_latency(request: Request, call_next):
    """Optional artificial latency, so the desktop app's progress and polling
    UI can be exercised against something slower than loopback."""
    delay = _control["latency_ms"]
    if delay:
        import asyncio

        await asyncio.sleep(delay / 1000.0)
    return await call_next(request)


# ==========================================================================
# POST /api/auth/login — the appliance's existing login
# ==========================================================================
#
# Included in the mock only because the desktop app has to sign in somehow.
# The REAL endpoint already exists in kuloko-api and is not part of the prep
# contract: the desktop app calls whatever the web app calls, with the same
# headers, and holds the resulting session in memory only (G-7).

class LoginBody(BaseModel):
    username: str
    password: str


@app.post("/api/auth/login")
def login(body: LoginBody, response: Response, request: Request) -> dict[str, Any]:
    # Rate limiting: the real appliance returns 429 after repeated failures.
    # The desktop app must surface "wait and retry" and must NOT auto-retry.
    now = time.time()
    recent = [t for t in _login_failures.get(body.username, []) if now - t < 60]
    _login_failures[body.username] = recent
    if len(recent) >= 5:
        return JSONResponse(
            status_code=429,
            content={"detail": "too many attempts"},
            headers={"Retry-After": "60"},
        )

    user = fixtures.USERS.get(body.username)
    if not user or not hmac.compare_digest(user["password"], body.password):
        _login_failures[body.username].append(now)
        # Identical response for unknown user and wrong password — knowing
        # which usernames exist is itself information.
        raise HTTPException(status_code=401, detail="invalid credentials")

    sid = secrets.token_urlsafe(32)
    _sessions[sid] = {
        "username": body.username,
        "expires_at": now + SESSION_TTL_SECONDS,
    }
    # HttpOnly so a compromised webview cannot read it; the desktop app keeps
    # the cookie in an in-memory jar and never writes it to disk.
    response.set_cookie(
        "kuloko_session", sid, httponly=True, samesite="strict", path="/"
    )
    return {"ok": True, "expires_in": SESSION_TTL_SECONDS}


@app.post("/api/auth/logout")
def logout(response: Response, kuloko_session: str | None = Cookie(default=None)):
    _sessions.pop(kuloko_session or "", None)
    response.delete_cookie("kuloko_session", path="/")
    return {"ok": True}


# ==========================================================================
# GET /api/prep/bootstrap — everything the app knows, for one session
# ==========================================================================

@app.get("/api/prep/bootstrap")
def bootstrap(kuloko_session: str | None = Cookie(default=None)) -> dict[str, Any]:
    """Return the complete, session-scoped picture the desktop app renders.

    This is the whole of G-2 in one call: identity, the customer's relabelled
    classification ladder, the *scoped assignable set*, the defaults, the
    capability slugs, the extraction profile, and the version policy.

    The app caches none of this. It is re-fetched on every sign-in and lives
    in memory for the life of the session. A compartment that is not in this
    response does not exist as far as the app is concerned — it is never
    rendered, never logged, never autocompleted, never written to a file.
    """
    user = _require_session(kuloko_session)

    assignable_classifications = [
        lbl for lbl in fixtures.LABELS if lbl["rank"] in user["assignable_ranks"]
    ]
    # Only the labels this user may assign (contract v3, WP-AC4a): the
    # need-to-know labels they hold plus any open label. A user without the
    # capability gets an empty list, and the app must render no picker at all
    # — not a disabled one, which would itself disclose that labels exist on
    # this appliance.
    assignable_labels = [
        {"key": fixtures.COMPARTMENTS[k]["key"], "label": fixtures.COMPARTMENTS[k]["label"],
         "visibility": fixtures.COMPARTMENTS[k]["visibility"]}
        for k in user["assignable_compartment_keys"]
    ]

    return {
        "user": {
            "id": user["id"],
            "username": user["username"],
            "display_name": user["display_name"],
        },
        "clearance": {
            "rank": user["clearance_rank"],
            "label": next(
                l["label"] for l in fixtures.LABELS if l["rank"] == user["clearance_rank"]
            ),
        },
        # The full ladder this customer uses, for display. Relabelable per
        # deployment: the app must render this text and must never hard-code
        # "Protected A/B/C" or any other ladder.
        "labels": fixtures.LABELS,
        "assignable_classifications": assignable_classifications,
        "assignable_labels": assignable_labels,
        # Contract v4 (WP-AC5a/b): "Restrict to…". A user on no case who may
        # not create one gets an empty list and False: no picker at all.
        "member_cases": [{"handle": h, "name": MOCK_CASES[h]["name"]}
                         for h in sorted(MOCK_CASES) if user["id"] in MOCK_CASES[h]["members"]],
        "may_create_case": "cases.create" in user["capabilities"],
        "defaults": {
            "classification_rank": user["default_classification_rank"],
            "label_keys": list(user["default_label_keys"]),
        },
        "capabilities": user["capabilities"],
        "policy": fixtures.POLICY,
        "extraction_profile": fixtures.EXTRACTION_PROFILE,
        "client_policy": fixtures.CLIENT_POLICY,
    }


# ==========================================================================
# POST /api/prep/handshake — version parity (G-5)
# ==========================================================================

class HandshakeBody(BaseModel):
    build_id: str
    docling_version: str
    profile_hash: str


@app.get("/api/version")
def version() -> dict[str, Any]:
    """The appliance's release and contract level (RELEASING.md §2), checked
    by the desktop before sign-in. Mirrors kuloko-api: no session needed."""
    return {"version": "0.0.0-mock", "api_level": MOCK_API_LEVEL}


@app.post("/api/prep/handshake")
def handshake(
    body: HandshakeBody, kuloko_session: str | None = Cookie(default=None)
) -> dict[str, Any]:
    """Decide whether this client build is allowed to pre-extract.

    The appliance decides — not the app. `unsupported` disables Process and
    Send entirely and tells the user to update from the appliance; it does not
    silently degrade to fallback, because a user who does not know their client
    is stale will not understand why everything is suddenly slow.

    `update-available` is advisory: processing continues.

    Note the third input, `profile_hash`. Matching the Docling *version* is not
    sufficient for parity — the same version with different options produces
    different text. The client reports the hash of the options it actually
    applied, and the appliance compares against its own.
    """
    _require_session(kuloko_session)

    if _control["force_handshake"]:
        forced = _control["force_handshake"]
        return {"status": forced, "message": f"forced by mock control: {forced}"}

    accepted = fixtures.CLIENT_POLICY["accepted_docling_versions"]
    if body.docling_version not in accepted:
        return {
            "status": "unsupported",
            "message": (
                f"This appliance accepts Docling {', '.join(accepted)}. "
                f"This client has {body.docling_version}. Update from the appliance."
            ),
        }
    if body.profile_hash != fixtures.EXTRACTION_PROFILE["profile_hash"]:
        return {
            "status": "unsupported",
            "message": (
                "This client's extraction profile does not match the appliance's. "
                "Update from the appliance."
            ),
        }
    if body.build_id < fixtures.CLIENT_POLICY["min_build"]:
        return {
            "status": "update-available",
            "message": "A newer version of Kuloko Prep is available from the appliance.",
        }
    return {"status": "ok", "message": "Client accepted."}


# ==========================================================================
# POST /api/prep/token — classification token
# ==========================================================================

class TokenBody(BaseModel):
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    filename: str
    classification_rank: int
    # Contract v3 (WP-AC4a): the label keys chosen. Empty = "No compartment
    # change" (a new document gets no label; a replace keeps its labels).
    label_keys: list[str] = Field(default_factory=list, max_length=64)
    # Contract v2: the identity of a visible document this file replaces.
    # Absent = a new document, given its own identity at submit.
    replace: str | None = Field(default=None, max_length=255)
    # Contract v4 (WP-AC5a/b): the restricted case. Absent = Not restricted.
    case_handle: str | None = Field(default=None, max_length=16)


# Contract v4: restricted cases, by handle. Members are user ids. A handle the
# user is not on is the same 404 as one that does not exist (D4).
MOCK_CASES: dict[str, dict[str, Any]] = {}


def _visible_register(user: dict[str, Any]) -> list[dict[str, Any]]:
    """The register as THIS user sees it: above-clearance and
    compartment-hidden documents are simply absent (D4)."""
    scope = user["assignable_compartment_keys"]
    return [
        e for e in fixtures.REGISTER
        if e["rank"] <= user["clearance_rank"]
        and (e["compartment_key"] is None or e["compartment_key"] in scope)
    ]


def _resolve_replace_target(user: dict[str, Any], identity: str) -> str:
    """The real appliance's order: visible (else the uniform 404 — hidden,
    above clearance and nonexistent are one answer), then not held (409)."""
    entry = next((e for e in _visible_register(user) if e["document"] == identity), None)
    if entry is None:
        raise HTTPException(status_code=404, detail="document not found")
    if entry["legal_hold"]:
        raise HTTPException(status_code=409, detail="under legal hold")
    return entry["document"]


def _mint_identity(display_name: str) -> str:
    """`<stem>__<12 lowercase hex>.<ext>` — the real appliance's shape."""
    stem, dot, ext = display_name.rpartition(".")
    if not dot or not stem:
        return f"{display_name}__{secrets.token_hex(6)}"
    return f"{stem}__{secrets.token_hex(6)}.{ext}"


@app.post("/api/prep/token")
def issue_token(
    body: TokenBody, kuloko_session: str | None = Cookie(default=None)
) -> dict[str, Any]:
    """Bind a user, a specific file, and a classification choice.

    THIS is where the appliance re-validates the user's classification choice,
    applying exactly the rules it would apply to the same choice made through
    the web upload form. The desktop app has already shown the user a picker,
    but that picker was populated from `bootstrap` and is a display artefact —
    it is not a permission. A user who tampers with the app to request a
    classification above their ceiling is refused here.

    Refusals are the same refusals the web path would give, worded the same
    way, so the desktop app can show the appliance's reason verbatim and is
    never in the business of explaining a security decision it did not make.

    The token binds `source_sha256`, so it cannot be replayed against a
    different document.
    """
    user = _require_session(kuloko_session)

    if _control["force_token_refusal"]:
        raise HTTPException(status_code=403, detail=_control["force_token_refusal"])

    replace: str | None = None
    if body.replace:
        replace = _resolve_replace_target(user, body.replace)
        if os.path.splitext(body.filename)[1].lower() != os.path.splitext(replace)[1].lower():
            raise HTTPException(
                status_code=422,
                detail="A replacement must be the same file type as the document it replaces.",
            )

    if body.classification_rank not in user["assignable_ranks"]:
        raise HTTPException(
            status_code=403,
            detail="You may not assign that classification to a document.",
        )

    case_handle: str | None = None
    if body.case_handle:
        kase = MOCK_CASES.get(body.case_handle)
        if kase is None or user["id"] not in kase["members"]:
            raise HTTPException(status_code=404, detail="case not found")
        case_handle = body.case_handle

    label_keys = sorted(set(body.label_keys))
    if label_keys:
        # No-oracle, two ways round:
        #   * A user without the capability gets 404 — not 403 — because 403
        #     would confirm the label exists.
        #   * A user WITH the capability but with ANY chosen label out of
        #     scope gets the same 404 as a label that does not exist at all.
        # The two branches are separate only for readability; both must
        # produce byte-identical responses.
        if "documents.compartment" not in user["capabilities"]:
            raise HTTPException(status_code=404, detail="Not found.")
        if any(k not in user["assignable_compartment_keys"] for k in label_keys):
            raise HTTPException(status_code=404, detail="Not found.")

    jti = uuid.uuid4().hex
    expires_at = int(time.time()) + TOKEN_TTL_SECONDS
    claims = {
        "jti": jti,
        "sub": user["id"],
        "source_sha256": body.source_sha256,
        "filename": body.filename,
        "classification_rank": body.classification_rank,
        "label_keys": label_keys,
        "replace": replace,
        "case_handle": case_handle,
        "exp": expires_at,
    }
    payload = json.dumps(claims, sort_keys=True, separators=(",", ":")).encode()
    sig = hmac.new(_TOKEN_KEY, payload, hashlib.sha256).hexdigest()
    token = payload.hex() + "." + sig

    return {"token": token, "expires_at": expires_at}


def _verify_token(token: str) -> dict[str, Any]:
    """Recover and validate token claims. Raises 401/403 on any problem."""
    try:
        payload_hex, sig = token.split(".", 1)
        payload = bytes.fromhex(payload_hex)
    except ValueError:
        raise HTTPException(status_code=403, detail="Malformed classification token.")
    expected = hmac.new(_TOKEN_KEY, payload, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, sig):
        raise HTTPException(status_code=403, detail="Invalid classification token.")
    claims = json.loads(payload)
    if time.time() > claims["exp"]:
        raise HTTPException(
            status_code=403,
            detail="The classification token for this document expired. Try again.",
        )
    return claims


# ==========================================================================
# POST /api/prep/submit — the prepared package
# ==========================================================================

def _shape(extraction_bytes: bytes | None) -> dict[str, int] | None:
    """Counts only: text items, how many carry a time range (a transcript),
    pictures, and how many carry a timestamp (video frames). No content."""
    if extraction_bytes is None:
        return None
    try:
        doc = json.loads(extraction_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(doc, dict):
        return None

    def timed(items: list[dict]) -> int:
        return sum(
            1 for item in items
            if isinstance(item.get("source"), list)
            and any(isinstance(s, dict) and s.get("start_time") is not None for s in item["source"])
        )

    texts = doc.get("texts") or []
    pictures = doc.get("pictures") or []
    return {
        "texts": len(texts),
        "timed_texts": timed(texts),
        "pictures": len(pictures),
        "timed_pictures": timed(pictures),
    }


def _structural_check(extraction_bytes: bytes) -> str | None:
    """Re-derive what can be re-derived about the extraction output.

    Returns None if the output is structurally plausible, or a human-readable
    reason if it is not. This is NOT a trust decision made by the client — the
    client makes no claim at all. It is the appliance satisfying itself that
    what arrived is the shape of thing Docling produces before it feeds it to
    the chunker.

    The real appliance's check should be at least: valid UTF-8, parses as the
    DoclingDocument JSON schema, `version` within the accepted range, and the
    body/texts graph internally consistent (every reference resolves).
    """
    try:
        doc = json.loads(extraction_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        return f"extraction output is not valid DoclingDocument JSON ({e.__class__.__name__})"
    if not isinstance(doc, dict):
        return "extraction output is not a JSON object"
    for required in ("schema_name", "version", "body", "texts"):
        if required not in doc:
            return f"extraction output is missing required field '{required}'"
    if doc.get("schema_name") != "DoclingDocument":
        return f"unexpected schema_name '{doc.get('schema_name')}'"
    return None


@app.post("/api/prep/submit")
async def submit(
    manifest: str = Form(...),
    source: UploadFile = Form(...),
    extraction: UploadFile | None = Form(default=None),
    kuloko_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    """Accept one prepared package and decide its outcome.

    Order of operations is contractual. The appliance must not start trusting
    the supplied extraction before it has finished checking it, and must not
    reject a document merely because the check failed — a failed check means
    the appliance parses the original itself.

        1. Validate the session.
        2. Validate the classification token; it carries the classification,
           not the manifest. A manifest that disagrees with its token is
           ignored in favour of the token.
        3. Store the original. ALWAYS. Regardless of outcome. (G-6)
        4. If extraction is present:
             a. version and profile hash within policy?
             b. does the recomputed SHA-256 of the received source match the
                token's `source_sha256`?
             c. does the recomputed SHA-256 of the received extraction match
                the manifest's `extraction_sha256`?
             d. does the extraction pass structural checks?
           All pass  -> accepted-bypass: skip Docling, use the supplied output.
           Any fail   -> accepted-fallback with the reason.
           Absent     -> accepted-fallback ("no pre-extraction").
        5. Normalize, chunk, embed, write to the classification's collection,
           and record provenance.
        6. Respond. THE RESPONSE IS A RECEIPT OF ACCEPTANCE, NOT COMPLETION.
           The desktop app must poll /status to learn whether the document was
           actually ingested.

    `rejected` is reserved for things that are genuinely refusals: an expired
    session, a classification the appliance will not grant, a replayed token.
    A client-side problem is never a rejection.
    """
    user = _require_session(kuloko_session)

    try:
        man = json.loads(manifest)
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="manifest is not valid JSON")

    document_id = "doc-" + uuid.uuid4().hex[:12]
    source_bytes = await source.read()
    extraction_bytes = await extraction.read() if extraction is not None else None
    settled: dict[str, Any] = {"identity": None}

    def _finish(
        outcome: Literal["accepted-bypass", "accepted-fallback", "rejected"],
        reason: str | None,
    ) -> dict[str, Any]:
        # MOCK-ONLY, and only when KPREP_CAPTURE_DIR is set. Deliberately on
        # every outcome including `rejected`, because "why was this refused"
        # is exactly when you want to look at what was sent.
        _capture(document_id, man, source_bytes, extraction_bytes)

        _documents[document_id] = {
            "outcome": outcome,
            "reason": reason,
            "submitted_at": time.time(),
            "user_id": user["id"],
            # Contract v2: the identity this submission landed under (None
            # when it was refused before one was settled).
            "identity": settled["identity"],
            # Provenance. Note what is NOT recorded: no compartment label, no
            # extracted text, no filename-derived compartment hint.
            "provenance": {
                "extraction_source": "client" if outcome == "accepted-bypass" else "appliance",
                "docling_version": man.get("docling_version"),
                "profile_hash": man.get("profile_hash"),
                "source_sha256": hashlib.sha256(source_bytes).hexdigest(),
                "build_id": man.get("build_id"),
                "fallback_reason": reason if outcome == "accepted-fallback" else None,
            },
            # MOCK-ONLY: the extraction's SHAPE, never its text, so the
            # end-to-end tests can see that a video arrived as a transcript
            # plus frames (WP-PV1) without the mock recording content.
            "extraction_shape": _shape(extraction_bytes),
        }
        return {"document_id": document_id, "outcome": outcome, "reason": reason}

    # Test control: force any outcome on demand so the desktop app's fallback
    # and rejection paths can be built and exercised from day one.
    if _control["force_outcome"]:
        return _finish(
            _control["force_outcome"],
            _control["force_outcome_reason"] or "forced by mock control",
        )

    # --- 2. token ---------------------------------------------------------
    token = man.get("token")
    if not token:
        return _finish("rejected", "The package carried no classification token.")
    claims = _verify_token(token)
    if claims["sub"] != user["id"]:
        return _finish("rejected", "The classification token was issued to another user.")
    if claims["jti"] in _spent_tokens:
        return _finish("rejected", "This document has already been submitted.")
    _spent_tokens.add(claims["jti"])

    # --- 2a. the document's identity (contract v2) --------------------------
    #
    # Settled before anything is written. A replace re-runs the visibility and
    # hold checks (the token may be minutes old) and comes back `rejected`
    # with the same words the token would have used; a new document gets a
    # freshly minted identity, so a same-named upload overwrites nothing.
    if claims.get("replace"):
        try:
            identity = _resolve_replace_target(user, claims["replace"])
        except HTTPException as e:
            return _finish("rejected", str(e.detail))
    else:
        identity = _mint_identity(claims["filename"])
    settled["identity"] = identity

    # --- 2b. is this a type this appliance ingests at all? ----------------
    #
    # The desktop app already filters these out of its own queue, using the
    # `accepted_types` this appliance published in `bootstrap`. That is a
    # courtesy to the user, not a control: the app runs on the user's
    # workstation and a modified one can send whatever it likes.
    #
    # So the appliance checks too. This is the governing rule applied to file
    # types exactly as it is applied to classifications — the client displays
    # the appliance's answer, and the appliance enforces it.
    #
    # `rejected` rather than `accepted-fallback`, because there is no fallback
    # available: the appliance cannot parse this type either. It is a genuine
    # refusal, not a client-side problem.
    extension = claims["filename"].rsplit(".", 1)[-1].lower() if "." in claims["filename"] else ""
    if extension not in fixtures.POLICY["accepted_types"]:
        return _finish(
            "rejected",
            f"This appliance does not ingest .{extension} files.",
        )

    # --- 2c. a container is never a document ------------------------------
    #
    # `accepted_types` lists containers because the client may SELECT one.
    # It may not SUBMIT one. A container is expanded into its members and
    # each member arrives here as its own submission, with its own token and
    # its own human-chosen classification.
    #
    # Rejected, and rejected HERE rather than only in the client, because
    # accepting it is the one outcome that cannot be walked back: an archive
    # ingested whole has filed every document inside it at whatever
    # classification the user picked for the archive — including documents
    # that user may not be cleared to classify at all, and including documents
    # nobody has ever looked at. That is the §6.3 judgement, and it is the
    # exact thing this product exists not to do.
    #
    # Added after a real defect: `zip`/`pst`/`ost` were added to
    # `accepted_types` in preparation for the expansion workflow, before the
    # client could expand anything. A zip was submitted whole, passed the
    # check above, and was ingested as one document at Restricted. The
    # widening was correct; doing it before this check existed was not.
    if extension in fixtures.POLICY["container_types"]:
        return _finish(
            "rejected",
            f"A .{extension} file holds many documents, and each one needs its "
            "own classification. Open it in Kuloko Prep to list what is inside, "
            "then classify and send the items you need.",
        )

    # --- 3. store the original, always (G-6) ------------------------------
    # MOCK-ONLY: the real appliance writes to its retained-original store.
    actual_source_sha = hashlib.sha256(source_bytes).hexdigest()

    # --- 4. decide bypass vs fallback -------------------------------------
    if extraction_bytes is None:
        return _finish("accepted-fallback", "No pre-extraction was supplied.")

    if man.get("docling_version") not in fixtures.CLIENT_POLICY["accepted_docling_versions"]:
        return _finish(
            "accepted-fallback",
            f"Client Docling version {man.get('docling_version')} is outside policy.",
        )
    if man.get("profile_hash") != fixtures.EXTRACTION_PROFILE["profile_hash"]:
        return _finish(
            "accepted-fallback",
            "Client extraction profile does not match the appliance's.",
        )
    if actual_source_sha != claims["source_sha256"]:
        # The file changed between the token request and the upload. Common
        # and benign on a network share; the appliance simply parses what it
        # actually received rather than trusting an extraction of something
        # else.
        return _finish(
            "accepted-fallback",
            "The source document changed after it was prepared.",
        )
    actual_extraction_sha = hashlib.sha256(extraction_bytes).hexdigest()
    if actual_extraction_sha != man.get("extraction_sha256"):
        return _finish(
            "accepted-fallback",
            "The extraction output did not match its manifest hash.",
        )
    if (structural := _structural_check(extraction_bytes)) is not None:
        return _finish("accepted-fallback", f"Structural check failed: {structural}.")

    return _finish("accepted-bypass", None)


# ==========================================================================
# GET /api/prep/status/{document_id} — Sent is not Ingested
# ==========================================================================

def _finishes_at(document_id: str) -> float:
    """When this document's ingest completes, given the appliance's capacity.

    With unlimited workers each document's clock runs from its own submit and
    they all overlap. With a bounded pool they QUEUE: a document starts when a
    worker frees up, which for the (i)th document submitted is when the
    (i - workers)th finished.

        start_i  = max(submitted_at_i, finish_{i - workers})
        finish_i = start_i + delay

    Recomputed over the whole submission order rather than cached, because a
    mock is allowed to be slow and a stale cache here would be a bug that
    looked like an appliance behaviour. Documents are few and this runs on a
    status poll, not a hot path.
    """
    delay = _control["ingest_delay_seconds"]
    delay = INGEST_DELAY_SECONDS if delay is None else delay

    workers = _control["ingest_workers"]
    workers = INGEST_WORKERS if workers is None else workers
    if not workers or workers <= 0:
        # Unlimited: no queue, every clock runs independently.
        return _documents[document_id]["submitted_at"] + delay

    ordered = sorted(_documents.items(), key=lambda kv: kv[1]["submitted_at"])
    finishes: list[float] = []
    for index, (doc_id, doc) in enumerate(ordered):
        worker_free_at = finishes[index - workers] if index >= workers else 0.0
        start = max(doc["submitted_at"], worker_free_at)
        finishes.append(start + delay)
        if doc_id == document_id:
            return finishes[-1]
    return _documents[document_id]["submitted_at"] + delay


@app.get("/api/prep/status/{document_id}")
def status(
    document_id: str, kuloko_session: str | None = Cookie(default=None)
) -> dict[str, Any]:
    """Report where a submitted document actually is in the ingest pipeline.

    The desktop app polls this until a terminal state. This endpoint exists
    because `submit` returning 200 means only that the appliance took custody
    of the bytes — chunking, embedding and the write into the classification's
    collection all happen afterwards and can still fail. An app that shows
    "Done" on the submit response is lying to a user who may then delete their
    only copy.

    Terminal: finalized | skipped_empty | failed | stalled.
    Non-terminal: accumulating.

    `skipped_empty` is the appliance's judgement that a document yielded no
    usable text. The desktop app never makes this determination itself — it
    submits an empty extraction like any other and reports what comes back.
    """
    user = _require_session(kuloko_session)
    doc = _documents.get(document_id)
    # No-oracle: another user's document is indistinguishable from a document
    # that does not exist.
    if not doc or doc["user_id"] != user["id"]:
        raise HTTPException(status_code=404, detail="Not found.")

    if _control["force_status"]:
        state = _control["force_status"]
    else:
        state = "accumulating" if time.time() < _finishes_at(document_id) else "finalized"

    return {
        "status": state,
        "outcome": doc["outcome"],
        "fallback_reason": doc["reason"] if doc["outcome"] == "accepted-fallback" else None,
        "updated_at": time.time(),
    }


# ==========================================================================
# GET /api/prep/register-lookup — duplicate filename check
# ==========================================================================

@app.get("/api/prep/register-lookup")
def register_lookup(
    filename: str, kuloko_session: str | None = Cookie(default=None)
) -> dict[str, Any]:
    """Which documents THIS USER can see carry this display name?

    Contract v2 (WP-AC2, API level 4). Was `{"exists": bool}`; now
    `{"matches": [{document, display_name, level, added_at, added_by}]}`.
    A file name is only a display name: a new upload gets its own identity
    and overwrites nothing, so these are the choices for "Replace it / Keep
    both", and `document` is what the token's `replace` carries back.

    The no-oracle rule bites hard here. A document sitting in a compartment
    this user cannot see, or above their clearance, is simply absent — an
    empty list is identical to a genuine miss. Listing it would let anyone
    enumerate the register by guessing filenames, and a filename is often the
    most sensitive part of a classified document.
    """
    user = _require_session(kuloko_session)
    name = os.path.basename(filename or "")
    if not name or name != filename or name.startswith("."):
        return {"matches": []}
    labels = {lvl["rank"]: lvl["label"] for lvl in fixtures.LABELS}
    return {
        "matches": [
            {
                "document": e["document"],
                "display_name": e["display_name"],
                "level": {
                    "rank": e["rank"],
                    "code": f"R{e['rank']}",
                    "label": labels.get(e["rank"], str(e["rank"])),
                },
                "added_at": e["added_at"],
                "added_by": e["added_by"],
            }
            for e in _visible_register(user)
            if e["display_name"].lower() == name.lower()
        ]
    }


# ==========================================================================
# /api/faces/* — faces-contract/1 (a second contract, same sessions)
# ==========================================================================
#
# docs/Kuloko_Faces_API_Contract_PROPOSED.md; behaviour in faces_mock.py,
# conformance in test_faces_contract.py. Nothing in the Prep contract
# depends on it.

faces_mock.install(app, _require_session)


# ==========================================================================
# POST /api/mock/control — MOCK-ONLY test controls
# ==========================================================================
#
# Not part of the contract. The real appliance must NOT implement this.

class Control(BaseModel):
    force_handshake: Literal["ok", "update-available", "unsupported"] | None = None
    force_outcome: Literal["accepted-bypass", "accepted-fallback", "rejected"] | None = None
    force_outcome_reason: str | None = None
    force_token_refusal: str | None = None
    force_status: Literal[
        "accumulating", "finalized", "skipped_empty", "failed", "stalled"
    ] | None = None
    ingest_delay_seconds: float | None = None
    #: How many documents ingest at once. 0 or absent means unlimited.
    #:
    #: The control that makes the difference between a concurrent appliance
    #: and a serial one testable. A client that submits a batch and waits
    #: behaves identically against both until this is set.
    ingest_workers: int | None = None
    latency_ms: int | None = None
    expire_session: bool | None = None


@app.post("/api/mock/control", include_in_schema=False)
def set_control(body: Control) -> dict[str, Any]:
    """Force any outcome on demand. Fields left null are left unchanged;
    POST an explicit null via `reset` to clear."""
    for key, value in body.model_dump(exclude_unset=True).items():
        _control[key] = value
    return dict(_control)


@app.post("/api/mock/reset", include_in_schema=False)
def reset() -> dict[str, Any]:
    for key in _control:
        _control[key] = None
    _control["latency_ms"] = 0
    _control["expire_session"] = False
    _documents.clear()
    _spent_tokens.clear()
    _login_failures.clear()
    faces_mock.reset()
    return {"ok": True}


@app.get("/api/mock/state", include_in_schema=False)
def state() -> dict[str, Any]:
    """Inspect what the mock recorded — used by tests to assert provenance."""
    return {"control": dict(_control), "documents": _documents}
