#!/usr/bin/env python3
"""Seed a Kuloko appliance with the police demo (docs/demo/Police_Demo_RunSheet.md).

Run it AFTER the first run has applied the Police service starter set (the
roles Constable, Detective, Major Crime Supervisor, Records Officer and the
labels Patrol, Major Crime, Professional Standards must exist).

Everything goes through the ordinary, audited API — the same calls the
screens make. No database writes, no default credentials:
  * you sign in as an administrator (password typed, never stored);
  * you type ONE demo password (12+ characters) for the demo accounts;
  * each demo account is created with a random temporary password and then
    signs in and changes it to yours — the normal forced-change path.

Additive and idempotent: an account, document or case that already exists is
left as it is. --reset-passwords resets the demo accounts' passwords to the
one you type (admin "Reset password", then the forced change).

Usage (from any machine that can reach the appliance; Python 3.8+, stdlib only):
  python3 scripts/seed-police-demo.py --admin <your-admin-username>
  python3 scripts/seed-police-demo.py --admin <name> --gate https://query.rag.local
Environment (for unattended runs; never echoed): KULOKO_ADMIN_PW, KULOKO_DEMO_PW,
KULOKO_TOTP.
"""
from __future__ import annotations

import argparse
import getpass
import http.cookiejar
import json
import os
import secrets
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# ── the cast ────────────────────────────────────────────────────────────────
# Fictional people. `role` is a Police starter-set group.
CAST = [
    {"key": "reyes", "username": "demo-reyes", "name": "Sgt. Dana Reyes",
     "role": "Major Crime Supervisor",
     "story": "Opens the internal investigation and owns it. Sees all four levels."},
    {"key": "okafor", "username": "demo-okafor", "name": "Det. Sam Okafor",
     "role": "Detective",
     "story": "Deputy on the case. Sees the case and its documents."},
    {"key": "lindqvist", "username": "demo-lindqvist", "name": "Det. Alex Lindqvist",
     "role": "Detective",
     "story": "Same rank and labels as Okafor, NOT on the case: gets 'case not found'."},
    {"key": "patel", "username": "demo-patel", "name": "Cst. Jordan Patel",
     "role": "Constable",
     "story": "Front line: Unclassified and Protected A patrol material only."},
    {"key": "hale", "username": "demo-hale", "name": "Cst. Rob Hale",
     "role": "Constable",
     "story": "Subject of the internal investigation. Can never be added to it."},
    {"key": "moreau", "username": "demo-moreau", "name": "Casey Moreau",
     "role": "Records Officer",
     "story": "Custodian: sees the case code, owner and members, never its name or documents."},
]

CASE_TYPE = "Internal investigation"
CASE_NAME = "Exhibit 4471 discrepancy"

# ── the documents (fictional) ───────────────────────────────────────────────
# level = classification code; label = starter-set label key or None; case =
# True for the restricted case. All uploaded by the supervisor (she holds
# every level and classification.downgrade, so she may file below her own).
DOCS = [
    {"file": "Northfield community bulletin - November.txt", "level": "UNCLASSIFIED",
     "label": None, "case": False, "text": """Northfield Police Service - Community Bulletin, November

Winter driving: from 15 November officers will run roadside checks for
winter tyres on the Ridge Road and the Harbour bypass. Drivers without
winter tyres will receive a warning on the first stop.

Coffee with a Cop returns to the Elm Street library on the first Saturday
of each month, 10:00 to 12:00. Officers from Ward 4 will attend.

Lost property: the front counter at Central Division now holds lost
property for 60 days. Bicycles are held at the Depot on Mill Lane.

The Service is recruiting auxiliary constables. Information evenings are
held on Thursdays at 19:00 in the Central Division community room.
"""},
    {"file": "Ward 4 patrol briefing - week 45.txt", "level": "PROTECTED_A",
     "label": "patrol", "case": False, "text": """Ward 4 Patrol Briefing - Week 45

Priority 1: a series of catalytic converter thefts from vehicles parked on
Carver Street and Linden Avenue between 01:00 and 04:00. Suspect vehicle is
a dark grey pickup with a ladder rack, partial plate KTR. Patrols are asked
to make extra passes of the Carver Street lot overnight.

Priority 2: repeated noise complaints at 112 Harbour Terrace. Attending
officers should note the names of any residents who answer and remind them
of the by-law. Do not enter without cause.

Officer safety: the dog at 40 Quarry Road is reported as aggressive. Call
for a second unit before approaching the side gate.

Shift change briefing moves to 06:45 for the rest of the month.
"""},
    {"file": "Harbour Street robbery - investigation summary.txt", "level": "PROTECTED_B",
     "label": "major-crime", "case": False, "text": """Major Crime Unit - Harbour Street Robbery, Investigation Summary

On 28 October at about 21:40 two masked men entered the Harbour Street
currency exchange and threatened the clerk with a knife. They left with
about 18,000 dollars in mixed currency in a blue sports bag.

CCTV from the parkade opposite shows a white hatchback leaving at 21:46
with no front plate. A witness on Pier Road heard the passenger call the
driver "Denny".

A pawn shop on Albert Street reported an attempt to sell euros in large
quantity on 2 November. The seller gave the name Dennis Marr. A production
order for the shop's camera footage was granted on 4 November.

Next steps: identify the hatchback through the parkade's licence-plate
reader, and interview the clerk again with a photo line-up.
"""},
    {"file": "Use of force review - Q3 summary.txt", "level": "PROTECTED_C",
     "label": "professional-standards", "case": False, "text": """Professional Standards - Use of Force Review, Third Quarter

Forty-one use of force reports were filed in the quarter, down from fifty-
three in the second quarter. Thirty-four involved physical control only.
Conducted energy weapons were drawn eleven times and deployed four times.

Two reports were referred for further review because the body-worn camera
was not activated before contact. Both officers have been reminded of the
activation policy and booked for refresher training in December.

No complaint in the quarter was substantiated. The review panel recommends
a change to the reporting form so that de-escalation attempts are recorded
in a structured field rather than free text.
"""},
    {"file": "Exhibit room audit - October.txt", "level": "PROTECTED_B",
     "label": None, "case": True, "text": """Exhibit Room Audit - October

The quarterly audit of the Central Division exhibit room was carried out on
24 October by Sgt. Reyes and the Records Office.

Finding 1: Exhibit 4471, a sealed bag recorded as holding 2,400 dollars in
cash seized on 12 August, was found with its seal cut and resealed. The bag
now holds 1,650 dollars. The difference is 750 dollars.

Finding 2: the exhibit room sign-out log shows Exhibit 4471 removed on
19 September at 23:10 and returned at 23:55. The entry is initialled "R.H."
No court date or lab request explains the removal.

Finding 3: the exhibit room door camera was offline from 22:30 to 00:30 on
19 September. The fault ticket was raised the next morning.

Recommendation: open an internal investigation, restrict it to the
investigating officers, and interview the property clerk on duty that night.
"""},
    {"file": "Interview notes - property clerk.txt", "level": "PROTECTED_B",
     "label": None, "case": True, "text": """Interview Notes - Property Clerk, 30 October

Interviewed by Det. Okafor, with Sgt. Reyes present.

The clerk on duty on 19 September confirms the exhibit room was opened at
about 23:00 by an officer who said he needed to photograph Exhibit 4471 for
a court disclosure package. The clerk did not see the bag being opened.

The clerk states the officer was in uniform and that the clerk "thinks it
was Rob" but did not check the warrant card because the officer was known
to them. The clerk did not know the door camera was offline.

The clerk was asked whether any court disclosure request for Exhibit 4471
exists. The clerk does not know of one. The Crown's office has been asked to
confirm in writing.

Follow-up: compare the sign-out initials with duty rosters for that night.
"""},
]

QUESTIONS = [
    "What happened to Exhibit 4471?",
    "What were the findings of the exhibit room audit?",
]


# ── a tiny HTTP client (stdlib only) ────────────────────────────────────────
class Client:
    def __init__(self, gate: str):
        self.gate = gate.rstrip("/")
        self.jar = http.cookiejar.CookieJar()
        ctx = ssl.create_default_context()
        ctx.check_hostname = False          # the appliance's certificate is its own
        ctx.verify_mode = ssl.CERT_NONE
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPSHandler(context=ctx),
            urllib.request.HTTPCookieProcessor(self.jar))

    def call(self, method: str, path: str, body=None, *, raw: bytes | None = None,
             content_type: str = "application/json"):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(self.gate + path, data=data, method=method)
        req.add_header("X-Kuloko-CSRF", "1")
        if data is not None:
            req.add_header("Content-Type", content_type)
        try:
            with self.opener.open(req, timeout=120) as r:
                txt = r.read().decode("utf-8", "replace")
                return r.status, (json.loads(txt) if txt.strip().startswith(("{", "[")) else txt)
        except urllib.error.HTTPError as e:
            txt = e.read().decode("utf-8", "replace")
            try:
                return e.code, json.loads(txt)
            except ValueError:
                return e.code, txt

    def upload(self, filename: str, text: str, fields: list[tuple[str, str]]):
        boundary = "----kuloko" + secrets.token_hex(12)
        parts = []
        for k, v in fields:
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        parts.append(
            (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
             "Content-Type: text/plain\r\n\r\n").encode() + text.encode() + b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        return self.call("POST", "/api/ingest/upload", raw=b"".join(parts),
                         content_type=f"multipart/form-data; boundary={boundary}")


def detail(body) -> str:
    if isinstance(body, dict):
        return str(body.get("detail") or body)
    return str(body)[:200]


def die(msg: str):
    print(f"\n  ✗ {msg}\n", file=sys.stderr)
    sys.exit(1)


def sign_in(gate: str, username: str, password: str, totp_env: bool = False) -> Client:
    c = Client(gate)
    code, body = c.call("POST", "/api/auth/login", {"username": username, "password": password})
    if code == 200 and isinstance(body, dict) and body.get("status") == "totp_required":
        otp = os.environ.get("KULOKO_TOTP") if totp_env else None
        otp = otp or input(f"  Authenticator code for {username}: ").strip()
        code, body = c.call("POST", "/api/auth/totp", {"challenge": body["challenge"], "code": otp})
    if code != 200:
        die(f"sign-in as {username} failed ({code}): {detail(body)}")
    return c


def ask_password(prompt: str, env: str, confirm: bool = False) -> str:
    if os.environ.get(env):
        return os.environ[env]
    pw = getpass.getpass(prompt)
    if confirm and getpass.getpass("  Type it again: ") != pw:
        die("the two passwords differ")
    return pw


# ── the seed ────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--gate", default="https://query.rag.local")
    ap.add_argument("--admin", required=True, help="an administrator's username")
    ap.add_argument("--reset-passwords", action="store_true",
                    help="set existing demo accounts' passwords to the one you type")
    ap.add_argument("--no-wait", action="store_true",
                    help="don't wait for the documents to finish indexing")
    a = ap.parse_args()

    print(f"\nKuloko police demo seed → {a.gate}\n")
    admin_pw = ask_password(f"  Password for {a.admin}: ", "KULOKO_ADMIN_PW")
    demo_pw = ask_password("  Demo password for the demo accounts (12+ characters): ",
                           "KULOKO_DEMO_PW", confirm=True)
    if len(demo_pw) < 12:
        die("the demo password must be at least 12 characters")

    adm = sign_in(a.gate, a.admin, admin_pw, totp_env=True)

    # 1. Preconditions: the Police starter set is there, cases are on.
    code, prof = adm.call("GET", "/api/appliance/profile")
    if code != 200:
        die(f"could not read the organisation profile ({code}): {detail(prof)}")
    if not prof.get("features", {}).get("restricted_cases", True):
        die("restricted cases are turned off. Admin → Organisation → turn them on, then run this again.")
    code, gbody = adm.call("GET", "/api/groups")
    if code != 200:
        die(f"could not list groups ({code}) — is {a.admin} an administrator?")
    groups = {g["name"]: g for g in gbody["groups"]}
    missing = sorted({p["role"] for p in CAST} - set(groups))
    if missing:
        die("these roles are missing: " + ", ".join(missing) +
            ".\n    Apply the Police service starter set first (Admin → Organisation → Run the starter set again).")
    code, cbody = adm.call("GET", "/api/compartments/manage")
    labels = {x["key"]: x["id"] for x in (cbody.get("compartments", []) if code == 200 else [])
              if x.get("active")}
    need = {d["label"] for d in DOCS if d["label"]}
    if not need <= set(labels):
        die("these labels are missing: " + ", ".join(sorted(need - set(labels))) +
            ". Apply the Police service starter set first.")
    print("  ✓ Police starter set found, restricted cases on")

    # The supervisor's role must be allowed to open this kind of case. A box
    # whose "Internal investigation" existed before the starter set (left
    # unchanged by it) may not list the role yet: ADD it, keeping the others.
    code, tbody = adm.call("GET", "/api/case-types")
    ctype = next((t for t in (tbody.get("case_types", []) if code == 200 else [])
                  if t["name"] == CASE_TYPE and t["active"] and t["restricted"]), None)
    if ctype is None:
        die(f"there is no active restricted kind of case called \"{CASE_TYPE}\". "
            "Apply the Police service starter set first.")
    sup = groups["Major Crime Supervisor"]["id"]
    have_roles = [r["id"] for r in ctype["roles"]]
    if sup not in have_roles:
        code, body = adm.call("PUT", f"/api/case-types/{ctype['id']}/roles",
                              {"group_ids": have_roles + [sup]})
        if code != 200:
            die(f"letting Major Crime Supervisor open \"{CASE_TYPE}\" failed ({code}): {detail(body)}")
        print(f"  ✓ Major Crime Supervisor may now open \"{CASE_TYPE}\" cases")

    # 2. The cast: create (random temporary password), then put in their role.
    code, ubody = adm.call("GET", "/api/users")
    users = {u["username"]: u for u in ubody["users"]}
    temp: dict[str, str] = {}
    for p in CAST:
        u = users.get(p["username"])
        if u is None:
            t = secrets.token_urlsafe(18)
            code, body = adm.call("POST", "/api/users", {
                "username": p["username"], "display_name": p["name"], "temp_password": t})
            if code != 201:
                die(f"create {p['username']} failed ({code}): {detail(body)}")
            temp[p["username"]] = t
            print(f"  ✓ {p['name']} ({p['username']}) created")
        elif not u["is_active"]:
            die(f"{p['username']} exists but is deactivated. Reactivate it in Admin → Users, or rename the cast.")
        elif a.reset_passwords:
            code, body = adm.call("POST", f"/api/users/{u['id']}/reset-password")
            if code != 200 or not body.get("temp_password"):
                die(f"reset {p['username']} failed ({code}): {detail(body)}")
            temp[p["username"]] = body["temp_password"]
            print(f"  ✓ {p['name']} ({p['username']}) password reset")
        else:
            print(f"  · {p['name']} ({p['username']}) already exists, left unchanged")

    code, ubody = adm.call("GET", "/api/users")
    users = {u["username"]: u for u in ubody["users"]}
    ids = {p["key"]: str(users[p["username"]]["id"]) for p in CAST}
    for role in sorted({p["role"] for p in CAST}):
        current = {str(u["id"]) for u in users.values() if role in (u.get("groups") or [])}
        wanted = {ids[p["key"]] for p in CAST if p["role"] == role}
        if wanted <= current:
            continue
        code, body = adm.call("PUT", f"/api/groups/{groups[role]['id']}/members",
                              {"user_ids": sorted(current | wanted)})
        if code != 200:
            die(f"adding people to {role} failed ({code}): {detail(body)}")
        print(f"  ✓ {role}: " + ", ".join(p["name"] for p in CAST
                                         if p["role"] == role and ids[p["key"]] not in current))

    # 3. Forced password change for the accounts we just created or reset.
    for username, t in temp.items():
        c = sign_in(a.gate, username, t)
        code, body = c.call("POST", "/api/auth/password",
                            {"current_password": t, "new_password": demo_pw})
        if code != 200:
            die(f"password change for {username} failed ({code}): {detail(body)}")
    if temp:
        print(f"  ✓ {len(temp)} demo account(s) now use your demo password")

    # 4. Sign in as the supervisor; the custodian must exist before a case.
    sessions: dict[str, Client] = {}

    def as_(key: str) -> Client:
        if key not in sessions:
            p = next(x for x in CAST if x["key"] == key)
            sessions[key] = sign_in(a.gate, p["username"], demo_pw)
        return sessions[key]

    try:
        reyes = as_("reyes")
    except SystemExit:
        die("the demo accounts already existed with a different password. Run again with --reset-passwords.")

    # 5. The ordinary documents (not in a case).
    def have(c: Client, name: str) -> bool:
        code, body = c.call("GET", "/api/documents?limit=1000&q=" + urllib.parse.quote(name))
        if code != 200:
            return False
        rows = body.get("documents") or body.get("items") or []
        return any(name in json.dumps(r) for r in rows)

    uploaded: list[str] = []

    def put(doc, case_handle=None):
        if have(reyes, doc["file"]):
            print(f"  · {doc['file']} already uploaded")
            return
        fields = [("classification", doc["level"])]
        if doc["label"]:
            fields.append(("labels", labels[doc["label"]]))
        if case_handle:
            fields.append(("case_handle", case_handle))
        code, body = reyes.upload(doc["file"], doc["text"], fields)
        if code not in (200, 201, 202):
            die(f"upload {doc['file']} failed ({code}): {detail(body)}")
        uploaded.append((body.get("filename") if isinstance(body, dict) else None) or doc["file"])
        print(f"  ✓ {doc['file']} uploaded ({doc['level'].replace('_', ' ').title()}"
              f"{', ' + doc['label'] if doc['label'] else ''}{', in the case' if case_handle else ''})")

    for d in DOCS:
        if not d["case"]:
            put(d)

    # 6. The restricted case: owner Reyes, deputy Okafor, subject Hale.
    code, mine = reyes.call("GET", "/api/cases/mine")
    handle = next((k["handle"] for k in (mine.get("cases", []) if code == 200 else [])
                   if k["name"] == CASE_NAME), None)
    if handle:
        print(f"  · case \"{CASE_NAME}\" already exists ({handle})")
    else:
        code, types = reyes.call("GET", "/api/case-types/creatable")
        tlist = types if isinstance(types, list) else (types.get("case_types") or types.get("types") or [])
        tid = next((t["id"] for t in tlist if t.get("name") == CASE_TYPE), None)
        if not tid:
            die(f"Sgt. Reyes may not create \"{CASE_TYPE}\" cases ({code}). "
                "Check Admin → Case types, and that Major Crime Supervisor holds cases.create.")
        code, body = reyes.call("POST", "/api/cases", {
            "case_type_id": tid, "name": CASE_NAME,
            "deputy_user_id": ids["okafor"],
            "member_user_ids": [], "subject_user_ids": [ids["hale"]]})
        if code != 201:
            die(f"create the case failed ({code}): {detail(body)}"
                + ("\n    Appoint a custodian: Admin → Organisation, or put someone in Records Officer."
                   if code == 409 else ""))
        handle = body["handle"]
        print(f"  ✓ case \"{CASE_NAME}\" opened ({handle}): owner Reyes, deputy Okafor, subject Hale")

    for d in DOCS:
        if d["case"]:
            put(d, handle)

    # 7. Wait for indexing so the demo's questions have something to find.
    if uploaded and not a.no_wait:
        print("\n  Waiting for the documents to finish indexing (the box must be in serve or ingest mode)…")
        pending = set(uploaded)
        deadline = time.time() + 15 * 60
        while pending and time.time() < deadline:
            for name in sorted(pending):
                code, ev = reyes.call("GET", "/api/ingestion/events?limit=100&display_name="
                                      + urllib.parse.quote(name))
                stages = {e.get("stage") for e in (ev.get("events", []) if code == 200 else [])}
                if "indexed" in stages:
                    pending.discard(name)
                    print(f"  ✓ indexed: {name}")
                elif stages & {"failed", "no_content"}:
                    pending.discard(name)
                    print(f"  ✗ did not index: {name} ({', '.join(sorted(stages))})")
            if pending:
                time.sleep(5)
        for name in sorted(pending):
            print(f"  … still indexing after 15 minutes: {name} (check Documents later)")

    # 8. A quick check of the story the demo tells.
    print("\n  Checking the demo's two key facts:")
    code, _ = as_("okafor").call("GET", f"/api/cases/{handle}")
    print(f"  {'✓' if code == 200 else '✗'} Det. Okafor (on the case) opens {handle} → {code}")
    code, body = as_("lindqvist").call("GET", f"/api/cases/{handle}")
    ok = code == 404 and "case not found" in json.dumps(body)
    print(f"  {'✓' if ok else '✗'} Det. Lindqvist (not on it) opens {handle} → {code} {detail(body)}")

    print(f"""
Done. The cast (all use the demo password you typed):

  {'Username':<16} {'Name':<24} {'Role':<24} Story""")
    for p in CAST:
        print(f"  {p['username']:<16} {p['name']:<24} {p['role']:<24} {p['story']}")
    print(f"""
  Case: "{CASE_NAME}" ({handle}), kind: {CASE_TYPE}
  Questions to ask as Okafor, then as Lindqvist:""")
    for q in QUESTIONS:
        print(f"    • {q}")
    print("\n  Run sheet: docs/demo/Police_Demo_RunSheet.md\n")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n  stopped")
        sys.exit(130)
