"""WP3 exit tests — executed INSIDE the kuloko-api container:

    docker exec -i kuloko-api python - < tests/wp3_auth.py

Drives the real HTTP surface on 127.0.0.1:8000 and asserts audit rows via the
app engine (kuloko_api role, SELECT is granted). Creates/rewrites dedicated
run-scoped ephemeral zz-smoke-* users (swept by tests/wp_teardown.py); never touches real accounts. Prints "OK <desc>" per check;
exits non-zero on any failure.
"""

import asyncio
import os

RID = os.environ.get("SMOKE_RUN_ID", "local")
U_AUTH = f"zz-smoke-auth-{RID}"
U_LOCK = f"zz-smoke-lock-{RID}"
U_MCP = f"zz-smoke-mcp-{RID}"
import http.cookies
import json
import sys
import urllib.error
import urllib.request

import pyotp
from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

BASE = "http://127.0.0.1:8000"
PW = "correct-horse-battery-42"
BAD = "wrong-password-000"
NEW_PW = "an-entirely-new-pw-77"

failures = []


def ok(desc, cond):
    print(("OK  " if cond else "FAIL") + " " + desc)
    if not cond:
        failures.append(desc)


def req(method, path, body=None, cookie=None, headers=None):
    """Returns (status, json-or-None, set-cookie session token or None)."""
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Content-Type", "application/json")
    r.add_header("X-Kuloko-CSRF", "1")  # WP7 CSRF guard
    if cookie:
        r.add_header("Cookie", f"kuloko_session={cookie}")
    for k, v in (headers or {}).items():
        r.add_header(k, v)
    try:
        resp = urllib.request.urlopen(r)
        status, raw, hdrs = resp.status, resp.read(), resp.headers
    except urllib.error.HTTPError as e:
        status, raw, hdrs = e.code, e.read(), e.headers
    token = None
    for sc in hdrs.get_all("Set-Cookie") or []:
        c = http.cookies.SimpleCookie()
        c.load(sc)
        if "kuloko_session" in c:
            token = c["kuloko_session"].value or None
    try:
        payload = json.loads(raw) if raw else None
    except ValueError:
        payload = None
    return status, payload, token


async def setup():
    """Create/reset run-scoped ephemeral zz-smoke-* users (swept by tests/wp_teardown.py) and clear their rate-limit state."""
    eng = get_engine()
    users = {
        U_AUTH: dict(pw=PW, mcp=False),
        U_LOCK: dict(pw=PW, mcp=False),
        U_MCP: dict(pw=PW, mcp=True),
    }
    async with eng.begin() as conn:
        for name, cfg in users.items():
            await conn.execute(
                text(
                    "INSERT INTO users (username, display_name, password_hash, must_change_password) "
                    "VALUES (:u, :u, :h, :m) "
                    "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
                    "must_change_password = :m, totp_enabled = false, "
                    "totp_secret = NULL, is_active = true"
                ),
                {"u": name, "h": hash_password(cfg["pw"]), "m": cfg["mcp"]},
            )
    r = get_redis()
    for u in users:
        await r.delete(
            f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}"
        )
    # Clear per-IP state accumulated by previous smoke runs (tests share one IP).
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)


async def audit_count(action, username=None, since_id=0):
    eng = get_engine()
    q = "SELECT count(*) FROM audit_log WHERE action = :a AND id > :i"
    p = {"a": action, "i": since_id}
    if username:
        q += " AND detail->>'username' = :u"
        p["u"] = username
    async with eng.connect() as conn:
        return (await conn.execute(text(q), p)).scalar_one()


async def max_audit_id():
    async with get_engine().connect() as conn:
        return (await conn.execute(text("SELECT coalesce(max(id),0) FROM audit_log"))).scalar_one()


async def main():
    await setup()
    base_id = await max_audit_id()

    # 1. Bad password → 401 + audit row
    s, body, tok = req("POST", "/api/auth/login", {"username": U_AUTH, "password": BAD})
    ok("bad password → 401, no cookie", s == 401 and tok is None)
    n = await audit_count("auth.login.failure", U_AUTH, base_id)
    ok("bad password → auth.login.failure audit row", n == 1)

    # 2. Rapid failures → lockout + audit row (threshold 5, so 5 more bad tries)
    statuses = []
    for _ in range(5):
        s2, _, _ = req("POST", "/api/auth/login", {"username": U_LOCK, "password": BAD})
        statuses.append(s2)
    s3, _, _ = req("POST", "/api/auth/login", {"username": U_LOCK, "password": PW})
    ok("6th attempt locked out (429) even with the RIGHT password",
       statuses[:4] == [401] * 4 and s3 == 429)
    ok("lockout → auth.lockout audit row",
       await audit_count("auth.lockout", U_LOCK, base_id) == 1)

    # 3. Good login → session cookie works on /me
    s, body, tok = req("POST", "/api/auth/login", {"username": U_AUTH, "password": PW})
    ok("good login → 200 + session cookie", s == 200 and tok is not None)
    ok("login audited (auth.login.success)",
       await audit_count("auth.login.success", None, base_id) >= 1)
    s, body, _ = req("GET", "/api/auth/me", cookie=tok)
    ok("/me with cookie → 200 + correct user", s == 200 and body and body.get("username") == U_AUTH)
    s, _, _ = req("GET", "/api/auth/me", cookie="forged-token-000")
    ok("/me with forged token → 401", s == 401)
    s, _, _ = req("GET", "/api/auth/me")
    ok("/me without cookie → 401", s == 401)

    # 4. Logout revokes immediately
    s, _, _ = req("POST", "/api/auth/logout", {}, cookie=tok)
    ok("logout → 200", s == 200)
    s, _, _ = req("GET", "/api/auth/me", cookie=tok)
    ok("session dead immediately after logout", s == 401)
    ok("logout audited", await audit_count("auth.logout", None, base_id) >= 1)

    # 5. TOTP enrolment → next login requires challenge, not session
    _, _, tok = req("POST", "/api/auth/login", {"username": U_AUTH, "password": PW})
    s, body, _ = req("POST", "/api/auth/totp/enroll", {}, cookie=tok)
    secret = (body or {}).get("secret")
    ok("enroll returns secret + otpauth URI", s == 200 and secret and
       (body or {}).get("otpauth_uri", "").startswith("otpauth://"))
    s, _, _ = req("POST", "/api/auth/totp/enroll/verify",
                  {"code": pyotp.TOTP(secret).now()}, cookie=tok)
    ok("enroll verify with valid code → 200", s == 200)
    ok("enrolment audited (auth.totp.enrolled)",
       await audit_count("auth.totp.enrolled", None, base_id) == 1)

    s, body, tok2 = req("POST", "/api/auth/login", {"username": U_AUTH, "password": PW})
    challenge = (body or {}).get("challenge")
    ok("login with TOTP enabled → challenge, NOT a session",
       s == 200 and (body or {}).get("status") == "totp_required" and tok2 is None and challenge)
    s, _, _ = req("POST", "/api/auth/totp", {"challenge": challenge, "code": "000000"})
    ok("wrong TOTP code → 401", s == 401)
    s, body, tok3 = req("POST", "/api/auth/totp",
                        {"challenge": challenge, "code": pyotp.TOTP(secret).now()})
    ok("correct TOTP code → session established", s == 200 and tok3 is not None)
    s, body, _ = req("GET", "/api/auth/me", cookie=tok3)
    ok("TOTP session works on /me", s == 200 and body.get("totp_enabled") is True)

    # 6. must_change_password: change enforced flow + audit
    s, body, tokm = req("POST", "/api/auth/login", {"username": U_MCP, "password": PW})
    ok("mcp login → 200 with must_change_password=true",
       s == 200 and body.get("must_change_password") is True)
    s, _, _ = req("POST", "/api/auth/password",
                  {"current_password": BAD, "new_password": NEW_PW}, cookie=tokm)
    ok("password change with wrong current → 401", s == 401)
    s, _, _ = req("POST", "/api/auth/password",
                  {"current_password": PW, "new_password": "short"}, cookie=tokm)
    ok("weak new password → 422", s == 422)
    s, body, tokm2 = req("POST", "/api/auth/password",
                         {"current_password": PW, "new_password": NEW_PW}, cookie=tokm)
    ok("password change → 200, fresh session, flag cleared",
       s == 200 and tokm2 and body.get("must_change_password") is False)
    s, _, _ = req("GET", "/api/auth/me", cookie=tokm)
    ok("old session revoked by password change", s == 401)
    ok("password change audited", await audit_count("user.password.changed", None, base_id) >= 1)
    s, body, _ = req("POST", "/api/auth/login", {"username": U_MCP, "password": NEW_PW})
    ok("login with NEW password works", s == 200)

    print(f"\n{len(failures)} failure(s)")
    return 1 if failures else 0


sys.exit(asyncio.run(main()))
