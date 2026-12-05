"""Re-send regression: a document uploaded again shortly after it finished
must be ingested again — never silently lost.

    docker exec -i -e SMOKE_RUN_ID=demo kuloko-api python - < tests/redrop_check.py

Runs inside kuloko-api (its DB engine, its loopback HTTP) against the live
pipeline, as Cassie from tests/wpp1_setup.py (seed first). Uploads a fresh
uniquely named document, waits for it to finalize, then uploads the SAME
name again at once and requires that second generation to finalize too.

THE DEFECT (2026-10-04): the finalize reconciler treated "terminal row +
copy in pending/" as a crash-window leftover whenever the row had finished
in the last 10 minutes, and moved the NEW copy to processed/ while the
pipeline was still embedding it. The pipeline's report then arrived for a
file no longer in pending/ and was ignored as a "zombie". The re-send was
embedded but never recorded; Prep showed "Sent — waiting" for ever and a
direct re-upload's row never resolved.

Positive control is built in: the FIRST generation must finalize, or the
run is reported as INCONCLUSIVE (pipeline not working), never as a pass.
Exit 0 = pass, 1 = fail, 2 = inconclusive.

WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13): MECHANICAL ONLY. A new
upload is stored under a minted identity <stem>__<12 hex>.<ext>, returned as
the response's `filename`; the accounting row and pending/ path are keyed on
it. The re-send of THE SAME document is therefore a replace
(replace=<identity>): after AC2 a same-name upload is a second document, which
would never exercise the generation-2 race this check exists for. The verdict
logic is unchanged.
"""

import asyncio
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

from sqlalchemy import text

from kuloko_api.db import get_engine

RID = os.environ.get("SMOKE_RUN_ID", "demo")
USER = f"zz-smoke-p1-cassie-{RID}"
PASSWORD = "compartment-smoke-password-55"
API = "http://127.0.0.1:8000"
NAME = f"zz-redrop-{uuid.uuid4().hex[:8]}.txt"
BODY = (f"Re-send regression document {NAME}.\n" + "Kuloko re-drop check. " * 20).encode()
# Generous: the re-send may wait out the flow's 5-minute dedupe TTL.
DEADLINE_S = int(os.environ.get("REDROP_DEADLINE_S", "600"))

# The session cookie is Secure, and a cookie jar will not send it over this
# loopback http — so it is carried by hand.
session_cookie = None
# WP-AC2: the stored identity, read back from the first upload's response.
IDENT = NAME


def call(method, path, data=None, headers=None):
    global session_cookie
    h = {"X-Kuloko-CSRF": "1", **(headers or {})}
    if session_cookie:
        h["Cookie"] = session_cookie
    req = urllib.request.Request(API + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            for v in r.headers.get_all("Set-Cookie") or []:
                if v.startswith("kuloko_session="):
                    session_cookie = v.split(";", 1)[0]
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def upload(replace=None):
    boundary = uuid.uuid4().hex
    parts = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"classification\"\r\n\r\nPROTECTED_B\r\n".encode(),
    ]
    if replace:
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"replace\"\r\n\r\n{replace}\r\n".encode())
    parts += [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{NAME}\"\r\n"
        "Content-Type: text/plain\r\n\r\n".encode() + BODY + b"\r\n",
        f"--{boundary}--\r\n".encode(),
    ]
    return call("POST", "/api/ingest/upload", b"".join(parts),
                {"Content-Type": f"multipart/form-data; boundary={boundary}"})


async def row():
    async with get_engine().connect() as c:
        r = (await c.execute(text(
            "SELECT status, first_seen_at, finalized_at FROM ingest_files "
            "WHERE source_file = :n"), {"n": IDENT})).first()
        return r


async def wait_finalized(after_first_seen=None):
    t0 = time.time()
    while time.time() - t0 < DEADLINE_S:
        r = await row()
        if r and r[0] == "finalized" and (after_first_seen is None or r[1] > after_first_seen):
            return r
        await asyncio.sleep(5)
    return await row()


async def main():
    global IDENT
    s, b = call("POST", "/api/auth/login",
                json.dumps({"username": USER, "password": PASSWORD}).encode(),
                {"Content-Type": "application/json"})
    if s != 200:
        print(f"INCONCLUSIVE: login as {USER} -> {s} {b[:120]!r} (seed wpp1_setup.py first)")
        return 2

    s, b = upload()
    print(f"upload 1 ({NAME}) -> {s}")
    if s != 200:
        print(f"INCONCLUSIVE: upload refused ({b[:160]!r})")
        return 2
    try:
        IDENT = json.loads(b).get("filename") or ""
    except ValueError:
        IDENT = ""
    if not IDENT:
        print(f"INCONCLUSIVE: no identity in the upload response ({b[:160]!r})")
        return 2
    print(f"  stored as {IDENT}")
    first = await wait_finalized()
    if not first or first[0] != "finalized":
        print(f"INCONCLUSIVE: first generation never finalized ({first}); the pipeline itself is not working")
        return 2
    print(f"  generation 1 finalized (first_seen {first[1]:%H:%M:%S})")

    # At once: inside the reconciler's 10-minute "recent" window.
    s, b = upload(replace=IDENT)
    print(f"upload 2 (same document, replace, immediately) -> {s}")
    if s != 200:
        print(f"INCONCLUSIVE: re-upload refused ({b[:160]!r})")
        return 2

    # Make the race DETERMINISTIC. In production it fires only when the
    # reconciler's 60 s tick lands between the re-send reaching pending/ and
    # the pipeline's report — so whether a timing-based test reproduces it is
    # luck (it passed on the broken code when the report won by 7 s). Run
    # one reconciler pass ourselves at exactly that moment instead.
    from kuloko_api.routers import finalize
    pend = finalize._PENDING / IDENT
    t0 = time.time()
    while not pend.exists() and time.time() - t0 < 20:
        await asyncio.sleep(0.1)
    if not pend.exists():
        print("INCONCLUSIVE: the re-send never appeared in pending/ to race against")
        return 2
    await finalize._reconcile_once()
    print(f"  reconciler pass run while the re-send is in pending/ "
          f"(still there afterwards: {pend.exists()})")

    second = await wait_finalized(after_first_seen=first[1])
    if second and second[0] == "finalized" and second[1] > first[1]:
        print(f"PASS: re-send ingested as generation 2 (first_seen {second[1]:%H:%M:%S}, "
              f"finalized {second[2]:%H:%M:%S})")
        return 0
    print(f"FAIL: re-send never became a new generation within {DEADLINE_S}s "
          f"(row: {second}). The re-sent document was lost.")
    return 1


sys.exit(asyncio.run(main()))
