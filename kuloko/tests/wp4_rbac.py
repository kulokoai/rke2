"""WP4 exit tests — executed INSIDE the kuloko-api container:

    docker exec -i kuloko-api python - < tests/wp4_rbac.py

Covers: require(slug) 403 + authz.denied audit row; effective-permission
union + cache invalidation; admin CRUD (users, groups, membership, grants,
admin_only rule, system-group protections); GET /api/audit filters; and the
deactivated-user live-session death. Re-runnable: accounts are run-scoped ephemeral (zz-smoke-*),
swept by tests/wp_teardown.py at the end of each smoke run.

WP-AC3a: changed on purpose (A-14), check 2 below. OLD: PUT
/api/groups/{All Users}/ceiling {"code": ...} -> 409, no group_classifications
row, no group.ceiling.updated audit row. NEW: PUT /api/groups/{All Users}/levels
{"codes": [...]} -> 409, no group_levels row, no group.levels.updated audit row
(and the same 409 for Administrators). WHY: PUT /ceiling is gone (brief ε); a
group's levels are a set in group_levels. The refusal under test (system
groups' levels are fixed) is unchanged.
"""

import asyncio
import os

RID = os.environ.get("SMOKE_RUN_ID", "local")
U_ADM = f"zz-smoke-adm-{RID}"
U_USR = f"zz-smoke-usr-{RID}"
U_NEW = f"zz-smoke-new-{RID}"
G_NAME = f"zz-smoke-group-{RID}"
import http.cookies
import json
import sys
import urllib.error
import urllib.request

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import effective_permissions, invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

BASE = "http://127.0.0.1:8000"
PW = "rbac-driver-password-11"
failures = []


def ok(desc, cond):
    print(("OK  " if cond else "FAIL") + " " + desc)
    if not cond:
        failures.append(desc)


def req(method, path, body=None, cookie=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Content-Type", "application/json")
    r.add_header("X-Kuloko-CSRF", "1")  # WP7 CSRF guard
    if cookie:
        r.add_header("Cookie", f"kuloko_session={cookie}")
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


def login(username, password):
    s, b, tok = req("POST", "/api/auth/login", {"username": username, "password": password})
    return s, b, tok


async def db(sql, **params):
    async with get_engine().begin() as conn:
        result = await conn.execute(text(sql), params)
        return result.mappings().all() if result.returns_rows else None


async def scalar(sql, **params):
    async with get_engine().connect() as conn:
        return (await conn.execute(text(sql), params)).scalar_one()


async def setup():
    # U_ADM: member of Administrators (test scaffolding via DB).
    # U_USR: All Users only — zero permissions.
    for name in (U_ADM, U_USR):
        await db(
            "INSERT INTO users (username, display_name, password_hash) "
            "VALUES (:u, :u, :h) "
            "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
            "is_active = true, must_change_password = false, "
            "totp_enabled = false, totp_secret = NULL",
            u=name, h=hash_password(PW),
        )
        await db(
            "INSERT INTO group_members (group_id, user_id) "
            "SELECT g.id, u.id FROM groups g, users u "
            "WHERE g.name = 'All Users' AND u.username = :u ON CONFLICT DO NOTHING",
            u=name,
        )
    await db(
        "INSERT INTO group_members (group_id, user_id) "
        "SELECT g.id, u.id FROM groups g, users u "
        "WHERE g.name = 'Administrators' AND u.username = '" + U_ADM + "' "
        "ON CONFLICT DO NOTHING"
    )
    # U_USR must NOT be in any custom group from earlier runs.
    await db(
        "DELETE FROM group_members WHERE user_id = "
        "(SELECT id FROM users WHERE username = '" + U_USR + "') "
        "AND group_id NOT IN (SELECT id FROM groups WHERE name = 'All Users')"
    )
    # Drop leftover test group from previous runs.
    await db("DELETE FROM groups WHERE name = '" + G_NAME + "' AND NOT is_system")
    await invalidate_permissions()
    r = get_redis()
    for u in (U_ADM, U_USR, U_NEW):
        await r.delete(f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}")
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)


async def main():
    await setup()
    base_id = await scalar("SELECT coalesce(max(id),0) FROM audit_log")

    _, _, admin_tok = login(U_ADM, PW)
    _, _, user_tok = login(U_USR, PW)
    ok("both test users logged in", bool(admin_tok and user_tok))

    # ── Exit test: standard user → 403 + authz.denied audit row ─────────────
    s, _, _ = req("GET", "/api/users", cookie=user_tok)
    denied = await scalar(
        "SELECT count(*) FROM audit_log WHERE action='authz.denied' AND id > :i "
        "AND detail->>'required' = 'users.manage'", i=base_id
    )
    ok("standard user GET /api/users → 403", s == 403)
    ok("… plus an authz.denied audit row (required=users.manage)", denied == 1)

    s, _, _ = req("GET", "/api/audit", cookie=user_tok)
    ok("standard user GET /api/audit → 403", s == 403)

    # ── /me carries effective permissions ────────────────────────────────────
    s, b, _ = req("GET", "/api/auth/me", cookie=admin_tok)
    from kuloko_api.seeds import PERMISSIONS  # seed truth, not a magic number
    ok(
        f"/me for admin lists all {len(PERMISSIONS)} seeded slugs",
        s == 200 and len(b.get("permissions", [])) == len(PERMISSIONS),
    )
    s, b, _ = req("GET", "/api/auth/me", cookie=user_tok)
    ok("/me for standard user lists no slugs", s == 200 and b.get("permissions") == [])

    # ── Users CRUD ───────────────────────────────────────────────────────────
    s, b, _ = req("GET", "/api/users", cookie=admin_tok)
    ok("admin lists users (includes groups array)",
       s == 200 and any(u["username"] == U_ADM and "Administrators" in u["groups"]
                        for u in b["users"]))

    s, b, _ = req("POST", "/api/users", {"username": U_NEW}, cookie=admin_tok)
    created_this_run = s == 201
    if created_this_run:
        temp = b["temp_password"]
        new_id = b["id"]
        ok("create user → 201 + one-time temp password", bool(temp))
    else:
        ok("create user → 409 on rerun (already exists)", s == 409)
        new_id = str(await scalar("SELECT id FROM users WHERE username='" + U_NEW + "'"))
        s, b, _ = req("POST", f"/api/users/{new_id}/reset-password", cookie=admin_tok)
        temp = b["temp_password"]
        ok("reset-password issues fresh temp password", s == 200 and bool(temp))

    s, b, tok_new = login(U_NEW, temp)
    ok("new/reset user logs in with temp password, must_change_password=true",
       s == 200 and b.get("must_change_password") is True)
    s, _, _ = req("GET", "/api/users", cookie=tok_new)
    ok("must_change_password user blocked from protected routes (403)", s == 403)

    s, _, _ = req("PATCH", f"/api/users/{new_id}", {"display_name": "RBAC New"}, cookie=admin_tok)
    ok("PATCH user display_name → 200", s == 200)

    # ── Groups: create, grant, membership, cache invalidation ───────────────
    s, b, _ = req("POST", "/api/groups", {"name": G_NAME}, cookie=admin_tok)
    gid = b["id"]
    ok("create group → 201", s == 201)

    uid_user = str(await scalar("SELECT id FROM users WHERE username='" + U_USR + "'"))
    perms_before = await effective_permissions(uid_user)

    s, _, _ = req("PUT", f"/api/groups/{gid}/members", {"user_ids": [uid_user]}, cookie=admin_tok)
    ok("PUT members → 200", s == 200)
    s, b, _ = req("PUT", f"/api/groups/{gid}/permissions",
                  {"slugs": ["query.run", "source.view"]}, cookie=admin_tok)
    ok("PUT permissions (non-admin slugs) → 200", s == 200)

    perms_after = await effective_permissions(uid_user)
    ok("effective set updated through cache (invalidation works)",
       perms_before == set() and perms_after == {"query.run", "source.view"})

    s, b, _ = req("PUT", f"/api/groups/{gid}/permissions",
                  {"slugs": ["query.run", "users.manage"]}, cookie=admin_tok)
    ok("admin_only slug to non-admin group → 409 (wireframe disabled-checkbox rule)",
       s == 409 and "users.manage" in json.dumps(b))
    ok("rejected grant did not stick",
       await effective_permissions(uid_user) == {"query.run", "source.view"})

    s, _, _ = req("PUT", f"/api/groups/{gid}/permissions", {"slugs": ["no.such.slug"]},
                  cookie=admin_tok)
    ok("unknown slug → 422", s == 422)

    # ── System-group protections ─────────────────────────────────────────────
    admins_gid = str(await scalar("SELECT id FROM groups WHERE name='Administrators'"))
    allusers_gid = str(await scalar("SELECT id FROM groups WHERE name='All Users'"))
    s, _, _ = req("DELETE", f"/api/groups/{admins_gid}", cookie=admin_tok)
    ok("DELETE system group → 409", s == 409)
    s, _, _ = req("PATCH", f"/api/groups/{admins_gid}", {"name": "Root"}, cookie=admin_tok)
    ok("rename system group → 409", s == 409)
    s, _, _ = req("PUT", f"/api/groups/{admins_gid}/members", {"user_ids": []}, cookie=admin_tok)
    ok("emptying Administrators → 409", s == 409)
    s, _, _ = req("PUT", f"/api/groups/{admins_gid}/permissions", {"slugs": []}, cookie=admin_tok)
    ok("editing Administrators permissions → 409", s == 409)
    s, _, _ = req("PUT", f"/api/groups/{allusers_gid}/members", {"user_ids": []}, cookie=admin_tok)
    ok("editing All Users membership → 409", s == 409)

    # ── WP-A1: agent membership — absent-field semantics, counts, system guard ─
    # An admin editing a group's USERS through the ordinary UI used to evict
    # every agent the group held, because GroupsScreen sent agent_ids on every
    # save and the field has whole-set semantics. It happened for real:
    # docs/WP-Agent_Coverage_Probe.md 4b. The SERVER was already correct (an
    # absent agent_ids means "leave agents alone", the D8 idiom also used at
    # models.py:209) — nothing asserted it, so it was one line from silent
    # regression. These lines pin it.
    #
    # Refusals write NO audit row, matching every existing 409 above
    # (WP-UX2.1a-0 ruling 2). Audit windowing uses an ID WATERMARK, never a ts
    # window — audit_log.ts is app-stamped and runs hours behind the DB clock.

    # POSITIVE CONTROL FIRST — line 7. Everything after it is a refusal or an
    # absence, and both pass for free when auth or the fixture is broken. The
    # probe this WP came from was fully vacuous on its first attempt for exactly
    # this reason, and only the positive control in the same output caught it.
    # db() not scalar(): scalar() opens a read-only connection and never commits,
    # so an INSERT through it is rolled back and the PUT below 422s on an agent
    # id that does not exist. That is what the positive control caught first.
    a1_agent = str((await db(
        "INSERT INTO agents (name, description, clearance_id, bounds) "
        "SELECT :n, 'WP-A1 assertion fixture', c.id, '{}'::jsonb FROM classifications c "
        "WHERE c.code = 'PROTECTED_B' "
        "ON CONFLICT (name) DO UPDATE SET enabled = true RETURNING id",
        n=f"zz-smoke-a1ag-{RID}"))[0]["id"])
    agent_rows = ("SELECT count(*) FROM agent_group_members WHERE group_id = "
                  "CAST(:g AS uuid)")
    s, b, _ = req("PUT", f"/api/groups/{gid}/members",
                  {"user_ids": [uid_user], "agent_ids": [a1_agent]}, cookie=admin_tok)
    ok("PC: agent_ids against a NON-system group → 200 and writes",
       s == 200 and await scalar(agent_rows, g=gid) == 1)
    ok("PC: response agent_member_count matches resulting rows",
       b.get("agent_member_count") == 1)

    # 1. α absent — the core assertion. user_ids changes; agents untouched.
    s, b, _ = req("PUT", f"/api/groups/{gid}/members",
                  {"user_ids": [uid_user]}, cookie=admin_tok)
    ok("α absent agent_ids → 200 and the agent row SURVIVES (the 4b fix)",
       s == 200 and await scalar(agent_rows, g=gid) == 1)
    ok("α absent agent_ids → response omits agent_member_count entirely",
       "agent_member_count" not in b)

    # 2. α explicit empty — [] still means "empty it".
    s, b, _ = req("PUT", f"/api/groups/{gid}/members",
                  {"user_ids": [uid_user], "agent_ids": []}, cookie=admin_tok)
    ok("α agent_ids: [] → 200 and the agent list IS emptied",
       s == 200 and await scalar(agent_rows, g=gid) == 0)
    ok("β count after explicit empty is read back as 0",
       b.get("agent_member_count") == 0)

    # 3. α populated — sets exactly that set.
    s, b, _ = req("PUT", f"/api/groups/{gid}/members",
                  {"user_ids": [uid_user], "agent_ids": [a1_agent]}, cookie=admin_tok)
    ok("α agent_ids: [X] → 200 and sets exactly [X]",
       s == 200 and await scalar(agent_rows, g=gid) == 1)
    ok("β member_count is read back from resulting state, not the request body",
       b.get("member_count") == await scalar(
           "SELECT count(*) FROM group_members WHERE group_id = CAST(:g AS uuid)", g=gid))

    # 6. δ — agent_ids against a SYSTEM group is refused, writes nothing, and
    #    audits nothing. user_ids semantics on the same group are unchanged
    #    (the three 409s above still pass, asserted before this block).
    wm = await scalar("SELECT coalesce(max(id), 0) FROM audit_log")
    s, _, _ = req("PUT", f"/api/groups/{admins_gid}/members",
                  {"user_ids": [uid_user], "agent_ids": [a1_agent]}, cookie=admin_tok)
    ok("δ agent_ids against Administrators → 409", s == 409)
    ok("δ → no agent_group_members row written for Administrators",
       await scalar(agent_rows, g=admins_gid) == 0)
    ok("δ → no audit row (consistent with every existing 409)",
       await scalar("SELECT count(*) FROM audit_log WHERE id > :w AND action = "
                    "'group.members.updated'", w=wm) == 0)
    s, _, _ = req("PUT", f"/api/groups/{admins_gid}/members",
                  {"user_ids": []}, cookie=admin_tok)
    ok("δ leaves user_ids semantics alone: emptying Administrators still → 409",
       s == 409)

    # 8. γ — the residual agents are disabled, hold zero group rows, and their
    #    runs/briefs survive. No hard deletes: agent_runs.agent_id is ON DELETE
    #    RESTRICT and C6 §3a makes runs/briefs derivative works.
    residual = ("checkpoint-desk", "Indiana Jones", "hv-desk-a", "hv-desk-b",
                "hv-alba-own", "hv2-research-desk", "hv3-research-desk")
    ok("γ all residual agents disabled",
       await scalar("SELECT count(*) FROM agents WHERE name = ANY(:n) AND enabled",
                    n=list(residual)) == 0)
    ok("γ residual agents hold ZERO group rows",
       await scalar("SELECT count(*) FROM agent_group_members m JOIN agents a "
                    "ON a.id = m.agent_id WHERE a.name = ANY(:n)",
                    n=list(residual)) == 0)
    ok("γ their runs survive intact (9)",
       await scalar("SELECT count(*) FROM agent_runs r JOIN agents a ON a.id = r.agent_id "
                    "WHERE a.name = ANY(:n)", n=list(residual)) == 9)
    ok("γ their briefs survive intact (9)",
       await scalar("SELECT count(*) FROM agent_run_briefs b JOIN agent_runs r "
                    "ON r.id = b.run_id JOIN agents a ON a.id = r.agent_id "
                    "WHERE a.name = ANY(:n)", n=list(residual)) == 9)
    ok("γ the two leftover W1 workflows are retired (status disabled)",
       await scalar("SELECT count(*) FROM workflows WHERE name IN "
                    "('Indiana Jones','Test Suite Cassie') AND status = 'disabled'") == 2)

    await db("DELETE FROM agent_group_members WHERE agent_id = CAST(:a AS uuid)", a=a1_agent)
    await db("DELETE FROM agents WHERE id = CAST(:a AS uuid)", a=a1_agent)

    # ── WP-UX2.1a-0: the cells this suite NEVER asserted ────────────────────
    # The hole in this suite predicted the hole in the guard — the two cells
    # never checked here (All Users + permissions, All Users + ceiling) were
    # exactly the two unguarded ones, and the compartment grant was unguarded
    # for both system groups. Evidence:
    # docs/WP-UX2.1a-0_Beta_Enumeration.md, WP-UX2.1a_Assumptions_Confirmed §8.1.
    #
    # Refusals write NO audit row (Mub's ruling 2, 2026-08-11): every 409 above
    # raises before `await audit(...)`, and these match that shape rather than
    # inventing a second refusal shape. Asserted with an ID WATERMARK, never a
    # `ts` window — audit_log.ts is app-stamped and runs hours behind the DB
    # clock, so a ts-windowed query returns nothing and "proves" anything.

    # POSITIVE CONTROL FIRST, and deliberately so: everything after this is a
    # refusal, and a refusal passes for free when auth or the fixture is broken.
    s, _, _ = req("PUT", f"/api/groups/{gid}/permissions",
                  {"slugs": ["query.run", "source.view", "prompt.use"]}, cookie=admin_tok)
    n_pc = await scalar(
        "SELECT count(*) FROM group_permissions WHERE group_id = CAST(:g AS uuid)", g=gid
    )
    ok("PC: NON-system permissions PUT → 200 and rows really change (3)",
       s == 200 and n_pc == 3)

    cmp_key = f"zz-smoke-ux21a0-{RID}"
    s, b, _ = req("POST", "/api/compartments",
                  {"key": cmp_key, "label": "WP-UX2.1a-0 guard fixture"}, cookie=admin_tok)
    cid = b.get("id") if isinstance(b, dict) else None
    ok("PC: run-scoped compartment created → 201", s == 201 and bool(cid))
    # 0 documents, so even a transient grant below exposes nothing.
    s, _, _ = req("PUT", f"/api/compartments/{cid}/groups/{gid}", cookie=admin_tok)
    n_pc = await scalar(
        "SELECT count(*) FROM group_compartments WHERE group_id = CAST(:g AS uuid) "
        "AND compartment_id = CAST(:c AS uuid)", g=gid, c=cid
    )
    ok("PC: compartment grant to a NON-system group → 200 and writes",
       s == 200 and n_pc == 1)

    # 1. All Users + permissions → 409, nothing written, NO audit row.
    wm = await scalar("SELECT coalesce(max(id), 0) FROM audit_log")
    s, _, _ = req("PUT", f"/api/groups/{allusers_gid}/permissions",
                  {"slugs": ["query.run"]}, cookie=admin_tok)
    ok("All Users permissions → 409 (was 200 + WROTE: the security fix)", s == 409)
    ok("All Users permissions → no row written",
       await scalar("SELECT count(*) FROM group_permissions WHERE group_id = CAST(:g AS uuid)",
                    g=allusers_gid) == 0)
    ok("All Users permissions → no audit row (matches the existing 409 shape)",
       await scalar("SELECT count(*) FROM audit_log WHERE id > :w AND action = "
                    "'group.permissions.updated'", w=wm) == 0)

    # 2. All Users + levels → 409, no write, no audit row. Guarded BEFORE it was
    #    ever asserted: unguarded, a real write here raises EVERY account's
    #    clearance, so the write path was never exercised on All Users.
    #    WP-AC3a (header): was PUT /ceiling {"code": "PROTECTED_B"}, checked
    #    against group_classifications and group.ceiling.updated.
    wm = await scalar("SELECT coalesce(max(id), 0) FROM audit_log")
    s, _, _ = req("PUT", f"/api/groups/{allusers_gid}/levels",
                  {"codes": ["UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B"]},
                  cookie=admin_tok)
    ok("All Users levels → 409 (was unguarded entirely)", s == 409)
    ok("All Users levels → no group_levels row",
       await scalar("SELECT count(*) FROM group_levels WHERE group_id = "
                    "CAST(:g AS uuid)", g=allusers_gid) == 0)
    ok("All Users levels → no audit row",
       await scalar("SELECT count(*) FROM audit_log WHERE id > :w AND action = "
                    "'group.levels.updated'", w=wm) == 0)
    s, _, _ = req("PUT", f"/api/groups/{admins_gid}/levels",
                  {"codes": ["UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B"]},
                  cookie=admin_tok)
    ok("Administrators levels → 409 (both system groups refused)", s == 409)

    # 3. Compartment grant → All Users refused, nothing written. This is the
    #    need-to-know bypass: every account covering the compartment abolishes
    #    it rather than widening it. compartments.manage is NOT admin_only.
    wm = await scalar("SELECT coalesce(max(id), 0) FROM audit_log")
    s, _, _ = req("PUT", f"/api/compartments/{cid}/groups/{allusers_gid}", cookie=admin_tok)
    ok("compartment grant to All Users → 409 (need-to-know bypass closed)", s == 409)
    ok("compartment grant to All Users → no group_compartments row",
       await scalar("SELECT count(*) FROM group_compartments WHERE group_id = "
                    "CAST(:g AS uuid)", g=allusers_gid) == 0)
    ok("compartment grant to All Users → no audit row",
       await scalar("SELECT count(*) FROM audit_log WHERE id > :w AND action = "
                    "'compartment.membership.granted'", w=wm) == 0)

    # 4. Compartment grant → Administrators STILL SUCCEEDS. Mub's ruling 1: the
    #    two system groups are NOT alike here. Administrators is a small
    #    admin-only group and holds cassie / ia-case-heron / ia-case-kestrel in
    #    live practice; All Users is everybody by construction. THIS LINE EXISTS
    #    TO STOP A FUTURE READER COLLAPSING THE TWO PREDICATES INTO ONE.
    n_before = await scalar(
        "SELECT count(*) FROM group_compartments WHERE group_id = CAST(:g AS uuid)",
        g=admins_gid
    )
    s, _, _ = req("PUT", f"/api/compartments/{cid}/groups/{admins_gid}", cookie=admin_tok)
    ok("compartment grant to Administrators → 200 (ruling 1: still permitted)", s == 200)
    ok("compartment grant to Administrators → row written",
       await scalar("SELECT count(*) FROM group_compartments WHERE group_id = "
                    "CAST(:g AS uuid)", g=admins_gid) == n_before + 1)

    # 5. Revoke stays UNGUARDED on both system groups — narrowing only, and the
    #    only route to clean up existing rows. Asymmetric on purpose.
    s, _, _ = req("DELETE", f"/api/compartments/{cid}/groups/{admins_gid}", cookie=admin_tok)
    ok("revoke from Administrators → 200 (cleanup path intact)", s == 200)
    ok("Administrators back to its pre-existing grants",
       await scalar("SELECT count(*) FROM group_compartments WHERE group_id = "
                    "CAST(:g AS uuid)", g=admins_gid) == n_before)
    s, _, _ = req("DELETE", f"/api/compartments/{cid}/groups/{allusers_gid}", cookie=admin_tok)
    ok("revoke from All Users → 404 not 409 (unguarded: nothing to revoke)", s == 404)

    # 6. Invariants (tests/smoke_phase0.sh:168-171) survived all of the above.
    ok("invariant: All Users still holds 0 slugs",
       await scalar("SELECT count(*) FROM group_permissions gp JOIN groups g ON "
                    "g.id = gp.group_id WHERE g.name = 'All Users'") == 0)
    nslugs = await scalar("SELECT count(*) FROM permissions")
    ok("invariant: Administrators still holds every slug",
       await scalar("SELECT count(*) FROM group_permissions gp JOIN groups g ON "
                    "g.id = gp.group_id WHERE g.name = 'Administrators'") == nslugs)

    # Fixture cleanup: the compartment holds no documents and no grants now, so
    # it deletes cleanly. wp_teardown sweeps zz-smoke ACCOUNTS, not compartments
    # — leaving one behind is how zz-pixel-check became permanent furniture.
    await db("DELETE FROM group_compartments WHERE compartment_id = CAST(:c AS uuid)", c=cid)
    await db("DELETE FROM compartments WHERE key = :k", k=cmp_key)
    ok("fixture compartment removed",
       await scalar("SELECT count(*) FROM compartments WHERE key = :k", k=cmp_key) == 0)

    # ── Exit test: deactivated user's live session dies on next request ─────
    s, _, _ = req("GET", "/api/auth/me", cookie=user_tok)
    ok("standard user session alive before deactivation", s == 200)
    s, _, _ = req("POST", f"/api/users/{uid_user}/deactivate", cookie=admin_tok)
    ok("deactivate → 200", s == 200)
    s, _, _ = req("GET", "/api/auth/me", cookie=user_tok)
    ok("deactivated user's live session dead on next request", s == 401)
    s, _, _ = login(U_USR, PW)
    ok("deactivated user cannot log in", s == 401)
    s, _, _ = req("PATCH", f"/api/users/{uid_user}", {"reactivate": True}, cookie=admin_tok)
    ok("reactivate via PATCH → 200", s == 200)

    # ── reset-totp ───────────────────────────────────────────────────────────
    await db("UPDATE users SET totp_enabled = true, totp_secret = 'x' WHERE id = :i",
             i=uid_user)
    s, _, _ = req("POST", f"/api/users/{uid_user}/reset-totp", cookie=admin_tok)
    cleared = await scalar(
        "SELECT count(*) FROM users WHERE id = :i AND totp_enabled = false "
        "AND totp_secret IS NULL", i=uid_user)
    ok("reset-totp clears secret + flag", s == 200 and cleared == 1)

    # ── Audit API: filters + pagination ──────────────────────────────────────
    s, b, _ = req("GET", "/api/audit?action=group.&limit=5", cookie=admin_tok)
    ok("audit filter action=group. returns only group events",
       s == 200 and b["items"] and all(i["action"].startswith("group.") for i in b["items"]))
    s, b, _ = req("GET", "/api/audit?success=false&limit=5", cookie=admin_tok)
    ok("audit filter success=false works",
       s == 200 and b["items"] and not any(i["success"] for i in b["items"]))
    uid_admin = str(await scalar("SELECT id FROM users WHERE username='" + U_ADM + "'"))
    s, b, _ = req("GET", f"/api/audit?actor={uid_admin}&limit=5", cookie=admin_tok)
    ok("audit filter by actor works",
       s == 200 and b["items"] and all(i["actor_username"] == U_ADM for i in b["items"]))
    s, b, _ = req("GET", "/api/audit?limit=1", cookie=admin_tok)
    ok("audit pagination (limit=1, total > 1)", s == 200 and len(b["items"]) == 1 and b["total"] > 1)

    # ── Cleanup: drop test group; verify cascade + invalidation ─────────────
    s, _, _ = req("DELETE", f"/api/groups/{gid}", cookie=admin_tok)
    ok("delete custom group → 200", s == 200)
    ok("group deletion strips its grants from members",
       await effective_permissions(uid_user) == set())

    # Every admin action audited? (user.created only fires on the run that
    # actually created U_NEW; re-runs exercise user.password.reset instead.)
    expected = ["user.updated", "user.deactivated", "user.totp.reset",
                "group.created", "group.deleted", "group.members.updated",
                "group.permissions.updated"]
    expected.append("user.created" if created_this_run else "user.password.reset")
    for action in expected:
        n = await scalar(
            "SELECT count(*) FROM audit_log WHERE action = :a AND id > :i",
            a=action, i=base_id)
        ok(f"admin action audited: {action}", n >= 1)

    print(f"\n{len(failures)} failure(s)")
    return 1 if failures else 0


sys.exit(asyncio.run(main()))
