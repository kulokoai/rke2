#!/usr/bin/env bash
# ============================================================================
# W1 step-42 fixture — build it, then PROVE it before anyone hand-checks it.
#
# WHY THIS EXISTS
# W1's step 42 is the compartment picker's no-oracle line and the only
# leak-sensitive check in docs/WP-W1_HandCheck_Cassie_Alba.md. It passed
# VACUOUSLY (WP-W1_HandCheck_Findings.md finding 4), for two independent
# reasons:
#   * the only compartment Cassie did not cover was zz-pixel-check, DORMANT
#     since 2026-07-26 and granted to no group — the picker hid it via the
#     lifecycle filter, not the no-oracle rule; and
#   * Cassie holds compartments.manage, and assignable_compartments returns
#     EVERY active compartment to a manager by design. No fixture can fix that.
#     Cassie is the wrong tester, not a badly-configured one.
#
# Alba is the right tester: All Users / Class Two Outside / Classification 1,
# no admin group, no compartments.manage. She lacked documents.compartment, so
# she never saw the picker at all. This script grants what she was missing:
#
#   1. documents.compartment  -> Class Two Outside   (she can see the picker)
#   2. ia-case-heron          -> Class Two Outside   (THE POSITIVE CONTROL —
#                                without it the picker is merely empty, which
#                                proves nothing either)
#   3. ia-case-kestrel        -> deliberately UNGRANTED (the check itself)
#
# Both grants go THROUGH THE API so both land in audit_log. (WP-A1's gamma went
# in as direct SQL and that is recorded as a shortcoming.) Only the ephemeral
# actor's own permission set is seeded by SQL, because groups.manage is
# admin_only and the API correctly refuses to grant it.
#
# RUN:  bash tests/step42_picker_fixture.sh 2>&1 | tee docs/run-logs/step42_fixture_$(date +%Y%m%d-%H%M%S).log
#
# Idempotent. Re-runnable. Removes its own ephemeral accounts on exit; the
# grants on Class Two Outside are the deliverable and PERSIST.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
API_CONTAINER="${API_CONTAINER:-kuloko-api}"
RID="${RID:-step42}"
PW="${PW:-compartment-smoke-password-55}"

ADM="zz-smoke-step42-adm-$RID"
SHADOW="zz-smoke-step42-shadow-$RID"
TARGET_GROUP="${TARGET_GROUP:-Class Two Outside}"
GRANT_KEY="${GRANT_KEY:-ia-case-heron}"      # the positive control
HIDDEN_KEY="${HIDDEN_KEY:-ia-case-kestrel}"  # the leak-sensitive check

FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }

login(){ # login <jar> <username>
  PW="$PW" python3 -c 'import json,os,sys;sys.stdout.write(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        -d @- -o /dev/null -w '%{http_code}'; }
api(){ # api <jar> <method> <path> [json-body]
  local args=(-sk -b "$1" -w '\nHTTP %{http_code}' -X "$2" "$GATE$3" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1')
  [ $# -ge 4 ] && args+=(-d "$4")
  curl "${args[@]}"; }
api_split(){ CODE=$(tail -n1 <<<"$1" | sed 's/^HTTP //'); B=$(sed '$d' <<<"$1"); }

JAR_ADM=$(mktemp); JAR_SH=$(mktemp)
cleanup(){
  rm -f "$JAR_ADM" "$JAR_SH"
  # Ephemeral actors only. The grants on the target group are the deliverable.
  q "DELETE FROM group_members WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'zz-smoke-step42-%');" >/dev/null
  q "DELETE FROM group_permissions WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-step42-%');" >/dev/null
  q "DELETE FROM group_levels WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-step42-%');" >/dev/null   # WP-AC3a
  q "DELETE FROM group_classifications WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-step42-%');" >/dev/null
  q "DELETE FROM users WHERE username LIKE 'zz-smoke-step42-%';" >/dev/null
  q "DELETE FROM groups WHERE name LIKE 'zz-smoke-step42-%';" >/dev/null
}
trap cleanup EXIT

# ── PRECHECK — everything the check turns on, before we change anything ──────
hdr "PRECHECK"
GID=$(q "SELECT id FROM groups WHERE name = '$TARGET_GROUP';")
HID=$(q "SELECT id FROM compartments WHERE key = '$GRANT_KEY' AND active;")
KID=$(q "SELECT id FROM compartments WHERE key = '$HIDDEN_KEY' AND active;")
HLABEL=$(q "SELECT label FROM compartments WHERE key = '$GRANT_KEY';")
KLABEL=$(q "SELECT label FROM compartments WHERE key = '$HIDDEN_KEY';")
for v in GID HID KID HLABEL KLABEL; do
  [ -n "${!v}" ] || bad "$v unresolved (target group / compartment missing or inactive)"
done
[ "$FAIL" -eq 0 ] || { echo; echo "RESULT: PRECHECK FAILED — fixture not built"; exit 1; }
note "$TARGET_GROUP = $GID"
note "$GRANT_KEY = $HID  (label: $HLABEL)  — positive control, MUST appear"
note "$HIDDEN_KEY = $KID  (label: $KLABEL)  — MUST NOT appear anywhere"

# Non-vacuity: both compartments active, so neither absence can be the
# lifecycle filter talking. Checked in the setup script too; asserted here
# because this is the script whose PASS lines get quoted.
[ -n "$HID" ] && [ -n "$KID" ] \
  && ok "both compartments ACTIVE — absence cannot be the dormancy filter" \
  || bad "a compartment is not active — the check would be vacuous"

ALBA_IN=$(q "SELECT count(*) FROM users u JOIN group_members gm ON gm.user_id=u.id JOIN groups g ON g.id=gm.group_id WHERE lower(u.username)='alba' AND g.name='$TARGET_GROUP';")
[ "$ALBA_IN" = "1" ] && ok "Alba is a member of $TARGET_GROUP" \
  || bad "Alba is NOT in $TARGET_GROUP — granting to it would not reach her"

ALBA_MGR=$(q "SELECT count(*) FROM users u JOIN group_members gm ON gm.user_id=u.id JOIN group_permissions gp ON gp.group_id=gm.group_id WHERE lower(u.username)='alba' AND gp.permission_slug='compartments.manage';")
[ "$ALBA_MGR" = "0" ] && ok "Alba does NOT hold compartments.manage (the reason she, not Cassie, is the tester)" \
  || bad "Alba holds compartments.manage — she would get every active compartment by design, exactly like Cassie"

WATERMARK=$(q "SELECT COALESCE(max(id),0) FROM audit_log;")
note "audit watermark id = $WATERMARK (id watermark, never a ts window — audit_log.ts is app-stamped)"

# ── SEED the ephemeral actors ───────────────────────────────────────────────
hdr "SEED ephemeral actors"
if SMOKE_RUN_ID="$RID" docker exec -i -e SMOKE_RUN_ID="$RID" "$API_CONTAINER" python - < "$(dirname "$0")/step42_actor_setup.py"; then
  ok "actor + shadow-Alba seeded"
else
  bad "actor seed failed"; echo; echo "RESULT: FAILED"; exit 1
fi

# ── GRANT 1 — documents.compartment, through the audited API ────────────────
hdr "GRANT 1 — documents.compartment -> $TARGET_GROUP (via API)"
C=$(login "$JAR_ADM" "$ADM")
[ "$C" = "200" ] && ok "actor login ($ADM) HTTP 200" || bad "actor login HTTP $C"

api_split "$(api "$JAR_ADM" GET /api/auth/me)"
for slug in groups.manage compartments.manage; do
  grep -q "\"$slug\"" <<<"$B" && ok "actor holds $slug" || bad "actor missing $slug"
done

# PUT /permissions is a REPLACE. Send the group's current set plus the new slug
# so the grant is additive and nothing standing is silently dropped.
BEFORE=$(q "SELECT string_agg(permission_slug, ',' ORDER BY permission_slug) FROM group_permissions WHERE group_id = '$GID';")
note "existing slugs on $TARGET_GROUP: $BEFORE"
BODY=$(BEFORE="$BEFORE" python3 -c '
import json, os
slugs = [s for s in os.environ["BEFORE"].split(",") if s]
slugs.append("documents.compartment")
print(json.dumps({"slugs": sorted(set(slugs))}))')

api_split "$(api "$JAR_ADM" PUT "/api/groups/$GID/permissions" "$BODY")"
[ "$CODE" = "200" ] && ok "PUT /api/groups/{id}/permissions HTTP 200" || bad "PUT permissions HTTP $CODE: $B"

AFTER=$(q "SELECT string_agg(permission_slug, ',' ORDER BY permission_slug) FROM group_permissions WHERE group_id = '$GID';")
grep -q 'documents.compartment' <<<"$AFTER" \
  && ok "$TARGET_GROUP now holds documents.compartment" \
  || bad "documents.compartment NOT written"
# Additive, not destructive: every slug the group already had is still there.
MISSING=$(BEFORE="$BEFORE" AFTER="$AFTER" python3 -c '
import os
b=set(s for s in os.environ["BEFORE"].split(",") if s)
a=set(s for s in os.environ["AFTER"].split(",") if s)
print(",".join(sorted(b-a)))')
[ -z "$MISSING" ] && ok "no pre-existing slug was dropped by the replace" \
  || bad "the replace DROPPED: $MISSING"

# ── GRANT 2 — the positive-control compartment, through the audited API ─────
hdr "GRANT 2 — $GRANT_KEY -> $TARGET_GROUP (via API)"
api_split "$(api "$JAR_ADM" PUT "/api/compartments/$HID/groups/$GID")"
GRANT_STATUS=""
case "$CODE" in
  200) note "grant response: $B"
       ok "PUT /api/compartments/{c}/groups/{g} HTTP 200"
       grep -q 'already-granted' <<<"$B" && GRANT_STATUS=already || GRANT_STATUS=new ;;
  *)   bad "compartment grant HTTP $CODE: $B" ;;
esac
GRANTED=$(q "SELECT count(*) FROM group_compartments WHERE group_id='$GID' AND compartment_id='$HID';")
[ "$GRANTED" = "1" ] && ok "$GRANT_KEY granted to $TARGET_GROUP" || bad "$GRANT_KEY grant row absent"

# ── THE THING THAT MUST NOT BE GRANTED ──────────────────────────────────────
hdr "THE CHECK'S SUBJECT"
KGRANT=$(q "SELECT count(*) FROM group_compartments WHERE group_id='$GID' AND compartment_id='$KID';")
[ "$KGRANT" = "0" ] && ok "$HIDDEN_KEY is NOT granted to $TARGET_GROUP (deliberate)" \
  || bad "$HIDDEN_KEY IS granted to $TARGET_GROUP — step 42 would be vacuous"

# ── VERIFY BY API, BEFORE ANYONE CLICKS ANYTHING ────────────────────────────
hdr "VERIFY — GET /api/compartments as shadow-Alba (real HTTPS, real deps)"
C=$(login "$JAR_SH" "$SHADOW")
[ "$C" = "200" ] && ok "shadow-Alba login HTTP 200" || bad "shadow-Alba login HTTP $C"

api_split "$(api "$JAR_SH" GET /api/auth/me)"
grep -q '"documents.compartment"' <<<"$B" \
  && ok "shadow-Alba holds documents.compartment (she reaches the picker at all)" \
  || bad "shadow-Alba lacks documents.compartment — the picker would 403, proving nothing"
grep -q '"compartments.manage"' <<<"$B" \
  && bad "shadow-Alba holds compartments.manage — the manager branch returns EVERY active compartment; vacuous" \
  || ok "shadow-Alba does NOT hold compartments.manage (non-manager branch — the one under test)"

api_split "$(api "$JAR_SH" GET /api/compartments)"
[ "$CODE" = "200" ] && ok "GET /api/compartments HTTP 200" || bad "GET /api/compartments HTTP $CODE: $B"
note "picker payload: $B"

grep -q "\"$GRANT_KEY\"" <<<"$B" \
  && ok "POSITIVE CONTROL: $GRANT_KEY IS present — the picker works and is not merely empty" \
  || bad "POSITIVE CONTROL FAILED: $GRANT_KEY absent — an empty picker proves nothing"

# The leak-sensitive assertion, checked three ways: key, label, and the raw
# body. A name is a leak wherever it appears — list, tooltip or error string.
grep -q "\"$HIDDEN_KEY\"" <<<"$B" \
  && bad "LEAK: $HIDDEN_KEY key present in the picker payload" \
  || ok "$HIDDEN_KEY key absent"
grep -qF "$KLABEL" <<<"$B" \
  && bad "LEAK: $HIDDEN_KEY label '$KLABEL' present in the picker payload" \
  || ok "$HIDDEN_KEY label '$KLABEL' absent"
grep -qi 'kestrel' <<<"$B" \
  && bad "LEAK: the substring 'kestrel' appears anywhere in the picker payload" \
  || ok "no 'kestrel' substring anywhere in the payload"

COUNT=$(python3 -c 'import json,sys; print(len(json.loads(sys.stdin.read())["compartments"]))' <<<"$B" 2>/dev/null)
note "shadow-Alba's picker returns $COUNT compartment(s)"

# ── THE SAME QUESTION, ASKED ABOUT ALBA HERSELF ─────────────────────────────
# The shadow proves the ENDPOINT. This proves the ANSWER for the real account
# the sheet names, in-process against her own user_id, through the same
# assignable_compartments the endpoint calls with the same manager flag.
hdr "VERIFY — assignable_compartments for the REAL Alba (in-process)"
ALBA_OUT=$(docker exec -i "$API_CONTAINER" python - <<'PY' 2>&1
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import effective_permissions
from kuloko_api.compartments import assignable_compartments


async def main():
    eng = get_engine()
    async with eng.connect() as conn:
        uid = (await conn.execute(
            text("SELECT id FROM users WHERE lower(username) = 'alba'")
        )).scalar_one()
        perms = await effective_permissions(uid)
        # Exactly how routers/compartments.py:list_compartments computes it.
        manager = "compartments.manage" in perms
        rows = await assignable_compartments(conn, uid, manager)
    print("MANAGER", manager)
    print("PICKER", ",".join(sorted(r["key"] for r in rows)))


asyncio.run(main())
PY
)
note "$(tr '\n' ' ' <<<"$ALBA_OUT")"
grep -q '^MANAGER False' <<<"$ALBA_OUT" \
  && ok "Alba resolves to manager=False (non-manager branch)" \
  || bad "Alba resolves to manager=True — she would see every active compartment"
grep -q "^PICKER .*$GRANT_KEY" <<<"$ALBA_OUT" \
  && ok "Alba's assignable set CONTAINS $GRANT_KEY" \
  || bad "Alba's assignable set is missing $GRANT_KEY"
grep -q "$HIDDEN_KEY" <<<"$ALBA_OUT" \
  && bad "LEAK: Alba's assignable set contains $HIDDEN_KEY" \
  || ok "Alba's assignable set does NOT contain $HIDDEN_KEY"

# ── THE GRANTS ARE AUDITED ──────────────────────────────────────────────────
hdr "AUDIT (id watermark > $WATERMARK)"
N=$(q "SELECT count(*) FROM audit_log WHERE id > $WATERMARK AND action = 'group.permissions.updated';")
[ "${N:-0}" -ge 1 ] && ok "audit row written: group.permissions.updated ($N)" \
  || bad "no group.permissions.updated audit row above the watermark — the grant was not audited"

# The compartment grant is IDEMPOTENT by design: a repeat writes no audit noise
# (routers/compartments.py:grant_membership). So the assertion is "this grant
# has audited provenance", not "this run wrote a row" — otherwise a re-run of
# an idempotent script reports a false failure. Either a new row above the
# watermark, or the original row that first created it.
N=$(q "SELECT count(*) FROM audit_log WHERE id > $WATERMARK AND action = 'compartment.membership.granted';")
if [ "${N:-0}" -ge 1 ]; then
  ok "audit row written this run: compartment.membership.granted ($N)"
else
  PRIOR=$(q "SELECT id || ' @ ' || ts FROM audit_log WHERE action = 'compartment.membership.granted' AND detail->>'key' = '$GRANT_KEY' AND detail->>'group_id' = '$GID' ORDER BY id LIMIT 1;")
  if [ -n "$PRIOR" ]; then
    note "grant pre-existed this run (API returned '$GRANT_STATUS'; idempotent, writes no audit noise)"
    ok "compartment.membership.granted has audited provenance: audit_log id $PRIOR"
  else
    bad "$GRANT_KEY is granted to $TARGET_GROUP but NO compartment.membership.granted row exists for it — unaudited grant"
  fi
fi
q "SELECT id || '  ' || action || '  ' || COALESCE(detail::text,'') FROM audit_log WHERE id > $WATERMARK ORDER BY id;" \
  | while IFS= read -r l; do [ -n "$l" ] && note "$l"; done

hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mRESULT: PASSED\033[0m — fixture built and verified. Step 42 is now testable by Alba.\n'
else
  printf '  \033[31mRESULT: FAILED (%d)\033[0m — do NOT hand the sheet over; step 42 would pass vacuously again.\n' "$FAIL"
fi
exit "$FAIL"
