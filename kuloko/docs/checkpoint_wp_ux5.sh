#!/usr/bin/env bash
# ============================================================================
# WP-UX5 checkpoint — the administrator floor (§6 of the kickoff, revision 2).
#
# On 2026-08-22 a member save left Alba as the sole member of Administrators and
# stripped `admin` of every administrative capability. The appliance reported
# success. The guard in place was "cannot be emptied"; the set was never empty.
# docs/F8_AdminLockout_Incident.md is the record.
#
# WHAT THIS SCRIPT OWNS, AND WHAT IT DOES NOT
# ===========================================
# The rule counts administrators APPLIANCE-WIDE, so whether any given call
# crosses the floor depends on how many the box happens to have. That makes an
# end-to-end suite the wrong place to pin the ARITHMETIC: with an ambient count
# of three (measured — see the assumptions doc §0), nothing is ever refused,
# every route returns 200, and a checkpoint watching only for refusals reports
# "no refusal produced" as a pass.
#
#   the ARITHMETIC  -> tests/ux5_floor_predicate.py (12 cases, run here as
#                      line 1's first half). That is where the 1 -> 1 SWAP is
#                      pinned — the case revision 1 of the brief permitted and
#                      the case that actually happened.
#   the WIRING      -> HERE. That each of the four routes calls the guard at
#                      all, observed as real 409s against a controlled
#                      population.
#
# HOW THE POPULATION IS CONTROLLED, and why that is safe
# ======================================================
# `admin` is an active holder, is never touched, and must not be: its recorded
# password returns 401 and Administrators is the only system group granting the
# slug. So this script PARKS (deactivates) the OTHER fixture holders it does not
# want counted — never `admin`, only `zz-smoke-*` accounts — and restores every
# one of them in the EXIT trap. Deactivation is reversible and is the same flag
# the floor already counts on. The parked list is printed before and after.
#
# THE 1 -> 1 SWAP CANNOT BE EXERCISED END-TO-END, and that is stated rather than
# faked: with `admin` permanently active, the only sub-2 state reachable is
# exactly {admin}, so `B ⊄ A` never fires without touching Administrators.
# The predicate file carries that case.
#
# RUN:  bash docs/checkpoint_wp_ux5.sh     (prompts for the smoke password)
#       yes "<smoke-pw>" | bash docs/checkpoint_wp_ux5.sh   (exit 141 = SIGPIPE
#       from yes, NOT a failure — this script's RESULT line is the authority)
#
# FIXTURE SETUP (once, same rid):
#   docker exec -i -e SMOKE_RUN_ID=ux5chk kuloko-api python - < tests/wpux5_setup.py
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

RID="${RID:-ux5chk}"
ACTOR="zz-smoke-ux5-actor-$RID"
ACTOR_U="zz-smoke-ux5-actoru-$RID"
PW="compartment-smoke-password-55"

FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
gid(){ q "SELECT id FROM groups WHERE name='zz-smoke-ux5-$1-$RID';"; }
uid(){ q "SELECT id FROM users WHERE username='zz-smoke-ux5-$1-$RID';"; }
reseed(){ docker exec -i -e SMOKE_RUN_ID="$RID" kuloko-api python - \
  < "$REPO/tests/wpux5_setup.py" >/dev/null 2>&1; }

# The count the guard uses, read straight from the database.
capcount(){ q "SELECT count(DISTINCT u.id) FROM users u
  JOIN group_members gm ON gm.user_id=u.id
  JOIN group_permissions gp ON gp.group_id=gm.group_id
  WHERE gp.permission_slug='groups.manage' AND u.is_active;"; }
holders(){ q "SELECT string_agg(DISTINCT u.username, ',' ORDER BY u.username) FROM users u
  JOIN group_members gm ON gm.user_id=u.id
  JOIN group_permissions gp ON gp.group_id=gm.group_id
  WHERE gp.permission_slug='groups.manage' AND u.is_active;"; }

# park <username...> — deactivate every OTHER zz-smoke holder, keep these.
# NEVER touches `admin`, and never touches a non-zz-smoke account.
PARKED=""
park(){
  # Build the keep-list with an explicit sentinel rather than trimming a
  # trailing separator: the trim version produced `'a','b''` — one quote too
  # many — so the query errored, nothing was parked, and every floor assertion
  # then "failed" for want of a boundary that was never created.
  local keep="" v
  for v in "$@"; do keep="${keep}'${v}',"; done
  keep="${keep}'__never_a_username__'"
  local victims
  victims=$(q "SELECT string_agg(u.username, ' ') FROM (
      SELECT DISTINCT u.username FROM users u
        JOIN group_members gm ON gm.user_id=u.id
        JOIN group_permissions gp ON gp.group_id=gm.group_id
       WHERE gp.permission_slug='groups.manage' AND u.is_active
         AND u.username LIKE 'zz-smoke-%'
         AND u.username NOT IN ($keep)) u;")
  [ -z "$victims" ] && return 0
  for v in $victims; do
    q "UPDATE users SET is_active=false WHERE username='$v';" >/dev/null
    PARKED="$PARKED $v"
  done
}
unpark(){ for v in $PARKED; do q "UPDATE users SET is_active=true WHERE username='$v';" >/dev/null; done
  PARKED=""; }

login(){ read -rsp "password for $2: " P; echo >&2
  P="$P" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["P"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' \
      -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset P; }
PUTM(){ curl -sk -o /dev/null -w '%{http_code}' -b "$1" -X PUT "$GATE/api/groups/$2/members" \
  -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d "$3"; }
PUTP(){ curl -sk -o /dev/null -w '%{http_code}' -b "$1" -X PUT "$GATE/api/groups/$2/permissions" \
  -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d "$3"; }
DELG(){ curl -sk -o /dev/null -w '%{http_code}' -b "$1" -X DELETE "$GATE/api/groups/$2" \
  -H 'X-Kuloko-CSRF: 1'; }
DEACT(){ curl -sk -o /dev/null -w '%{http_code}' -b "$1" -X POST "$GATE/api/users/$2/deactivate" \
  -H 'X-Kuloko-CSRF: 1'; }

hdr "PRECHECK"
command -v python3 >/dev/null || bad "python3 required on the host"
[ "$(q "SELECT count(*) FROM users WHERE username='${ACTOR}';")" = "1" ] \
  || bad "fixtures missing — docker exec -i -e SMOKE_RUN_ID=$RID kuloko-api python - < tests/wpux5_setup.py"
ADM_BEFORE=$(q "SELECT count(*) FROM group_members gm JOIN groups g ON g.id=gm.group_id WHERE g.name='Administrators';")
note "Administrators membership at start: $ADM_BEFORE (this script never writes to it)"
note "capability holders now: $(capcount) — $(holders)"
[ "$FAIL" -eq 0 ] || exit 1

cleanup(){
  unpark
  reseed
  q "DELETE FROM agent_group_members WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux5-%');
     DELETE FROM group_compartments  WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux5-%');
     DELETE FROM group_permissions   WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux5-%');
     DELETE FROM group_members       WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux5-%');
     DELETE FROM group_levels        WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux5-%');
     DELETE FROM group_classifications WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux5-%');
     DELETE FROM agents  WHERE name LIKE 'zz-smoke-ux5-%';
     DELETE FROM groups  WHERE name LIKE 'zz-smoke-ux5-%';
     UPDATE users SET is_active = true WHERE username LIKE 'zz-smoke-%';" >/dev/null
  ADM_AFTER=$(q "SELECT count(*) FROM group_members gm JOIN groups g ON g.id=gm.group_id WHERE g.name='Administrators';")
  printf '  ----  Administrators membership at exit: %s (was %s)\n' "$ADM_AFTER" "$ADM_BEFORE"
  printf '  ----  every parked account reactivated\n'
}
trap cleanup EXIT

JA=$(mktemp); echo "Login groups-actor ($ACTOR):"; login "$JA" "$ACTOR"
JU=$(mktemp); echo "Login users-actor ($ACTOR_U):"; login "$JU" "$ACTOR_U"
for j in "$JA:$ACTOR" "$JU:$ACTOR_U"; do
  c=$(curl -sk -b "${j%%:*}" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "login failed for ${j##*:} (auth/me -> $c) — nothing below is evidence"; exit 1; }
done

# ============================================================================
# LINE 6 FIRST — the positive control. Every refusal below passes just as
# happily when auth is broken or a fixture is missing.
# ============================================================================
hdr "6/11 — POSITIVE CONTROL, run FIRST: an ordinary member save still writes"
reseed
PLAIN=$(gid plain); P1=$(uid p1)
CAP0=$(capcount)
CODE=$(PUTM "$JA" "$PLAIN" "{\"user_ids\": [\"$P1\"]}")
[ "$CODE" = "200" ] && ok "ordinary member save on an ordinary group -> 200" \
  || bad "ordinary member save -> $CODE"
N=$(q "SELECT count(*) FROM group_members WHERE group_id='$PLAIN';")
POS_OK=1
if [ "$N" = "1" ]; then ok "and it WROTE: the group now holds 1 member (was 2)"; POS_OK=0
else bad "member row count is '$N' (want 1) — the save did not write"; fi
[ "$(capcount)" = "$CAP0" ] \
  && ok "the administrator count did not move ($CAP0) — an ordinary group is not a granting group" \
  || bad "an ordinary member save changed the administrator count"
[ "$POS_OK" -eq 0 ] || note "POSITIVE CONTROL FAILED — treat every line below as unproven"

hdr "1/11 — α, the RULE: the arithmetic, including the 1 -> 1 swap"
reseed
PRED=$(docker exec -i kuloko-api python - < "$REPO/tests/ux5_floor_predicate.py" 2>&1)
PREDN=$(grep -c 'PASS' <<<"$PRED")
if grep -q '^0 failure' <<<"$PRED"; then
  ok "tests/ux5_floor_predicate.py: all cases green ($PREDN PASS lines)"
  grep -q 'SWAP to a different principal (the 2026-08-22 INCIDENT)  -> refused' <<<"$PRED" \
    && ok "THE INCIDENT: 1 -> 1 swap is REFUSED (revision 1 of the brief allowed it)" \
    || bad "the 1 -> 1 swap case is not asserted refused"
  grep -q 'keep the same principal (the anti-brick case)  -> allowed' <<<"$PRED" \
    && ok "ANTI-BRICK: 1 -> 1 keeping the same principal is ALLOWED — nothing bricks" \
    || bad "the anti-brick case is not asserted allowed"
  grep -q 'NON-VACUOUS' <<<"$PRED" \
    && ok "the case table is two-sided — a guard stuck refusing, or stuck allowing, fails it" \
    || bad "predicate suite is one-sided"
else
  bad "predicate suite FAILED:"; sed -n '1,25p' <<<"$PRED"
fi

hdr "2/11 + 5a/11 — α wiring: PUT /groups/{id}/members (the incident's route)"
reseed
G1=$(gid g1); A1=$(uid a1); ACTOR_ID=$(uid actor)
park "$ACTOR" "zz-smoke-ux5-a1-$RID"
note "parked:$PARKED"
note "holders now: $(capcount) — $(holders)"
# ALLOWED: drop A1 but keep the actor -> {admin, actor} = 2, floor not reached.
CODE=$(PUTM "$JA" "$G1" "{\"user_ids\": [\"$ACTOR_ID\"]}")
[ "$CODE" = "200" ] && ok "removing one administrator while two remain -> 200 (allowed)" \
  || bad "allowed case -> $CODE (want 200)"
reseed; park "$ACTOR" "zz-smoke-ux5-a1-$RID"
G1=$(gid g1)
BASE_AUDIT=$(q "SELECT coalesce(max(id),0) FROM audit_log;")
# REFUSED: empty the granting group -> {admin} = 1.
CODE=$(PUTM "$JA" "$G1" '{"user_ids": []}')
[ "$CODE" = "409" ] && ok "a save that would leave ONE administrator -> 409 REFUSED" \
  || bad "floor-crossing member save -> $CODE (want 409)"
NROWS=$(q "SELECT count(*) FROM group_members WHERE group_id='$G1';")
[ "${NROWS:-0}" -gt 0 ] \
  && ok "NO ROWS WRITTEN: the group still holds $NROWS member(s) — the transaction rolled back" \
  || bad "the refusal still emptied the group ($NROWS rows)"
NAUD=$(q "SELECT count(*) FROM audit_log WHERE id > ${BASE_AUDIT:-0} AND action='group.members.updated';")
[ "$NAUD" = "0" ] \
  && ok "NO AUDIT ROW for the refusal (ruling 2, a7f79df) — id watermark, not a ts window" \
  || bad "the refusal wrote $NAUD audit row(s)"

hdr "3/11 — α counts CAPABILITY, not the group"
reseed
G1=$(gid g1); A2=$(uid a2); ACTOR_ID=$(uid actor); A1=$(uid a1)
note "A2 holds groups.manage via BOTH g1 and g2; A1 only via g1"
CAP_BEFORE=$(capcount)
CODE=$(PUTM "$JA" "$G1" "{\"user_ids\": [\"$ACTOR_ID\", \"$A1\"]}")
CAP_AFTER=$(capcount)
[ "$CODE" = "200" ] \
  && ok "removing A2 from g1 -> 200: it still holds the slug through g2" \
  || bad "capability case -> $CODE (want 200)"
[ "$CAP_AFTER" = "$CAP_BEFORE" ] \
  && ok "the count did NOT move ($CAP_BEFORE): a user in two granting groups keeps capability" \
  || bad "count moved $CAP_BEFORE -> $CAP_AFTER; DISTINCT is not being applied"

hdr "4/11 — α excludes AGENTS: an agent cannot recover a lockout"
reseed
G1=$(gid g1)
AGN=$(q "SELECT count(*) FROM agent_group_members agm JOIN groups g ON g.id=agm.group_id
         JOIN agents a ON a.id=agm.agent_id WHERE g.id='$G1' AND a.enabled;")
[ "$AGN" = "1" ] && ok "positive control: an ENABLED agent is a member of the granting group" \
  || bad "the agent fixture is missing — this line would be vacuous"
park "$ACTOR"
note "holders: $(capcount) — $(holders)  (the agent is in g1 and is not among them)"
holders | grep -q "zz-smoke-ux5-ag-$RID" \
  && bad "the agent is being counted as an administrator" \
  || ok "the agent does NOT appear in the holder set — structurally excluded"
# With only {admin, actor} left, emptying g1 must still refuse: the agent in it
# counts for nothing.
G1=$(gid g1)
CODE=$(PUTM "$JA" "$G1" '{"user_ids": []}')
[ "$CODE" = "409" ] \
  && ok "emptying a granting group that still holds an AGENT is refused — the agent does not count" \
  || bad "the agent appears to satisfy the floor (-> $CODE)"

hdr "5b/11 — α wiring: POST /users/{id}/deactivate"
reseed
A1=$(uid a1)
park "zz-smoke-ux5-a1-$RID"     # holders: {admin, A1}; ACTOR_U holds users.manage only
note "holders: $(capcount) — $(holders)"
note "the actor here holds users.manage and NOT groups.manage — the §8.1 finding"
P1=$(uid p1)
CODE=$(DEACT "$JU" "$P1")
[ "$CODE" = "200" ] && ok "positive control: deactivating a NON-administrator -> 200" \
  || bad "deactivating an ordinary user -> $CODE (want 200)"
CODE=$(DEACT "$JU" "$A1")
[ "$CODE" = "409" ] \
  && ok "deactivating the last-but-one administrator -> 409 REFUSED" \
  || bad "deactivate crossed the floor -> $CODE (want 409)"
[ "$(q "SELECT is_active FROM users WHERE id='$A1';")" = "t" ] \
  && ok "and the account is STILL ACTIVE — the transaction rolled back" \
  || bad "the refusal deactivated the account anyway"

hdr "5c/11 — α wiring: PUT /groups/{id}/permissions (strip the slug)"
reseed
G1=$(gid g1)
park "$ACTOR"
note "holders: $(capcount) — $(holders)"
CODE=$(PUTP "$JA" "$G1" '{"slugs": ["query.run"]}')
[ "$CODE" = "409" ] \
  && ok "stripping groups.manage from the granting group -> 409 REFUSED" \
  || bad "permissions strip crossed the floor -> $CODE (want 409)"
[ "$(q "SELECT count(*) FROM group_permissions WHERE group_id='$G1' AND permission_slug='groups.manage';")" = "1" ] \
  && ok "the slug is STILL GRANTED — rolled back" \
  || bad "the refusal stripped the slug anyway"
note "reject_system_group already covers Administrators; this is the CUSTOMER"
note "granting group case — the arrangement UX5-δ proposes to create"

hdr "5d/11 — α wiring: DELETE /groups/{id} (group_members CASCADEs)"
reseed
G1=$(gid g1)
park "$ACTOR"
note "holders: $(capcount) — $(holders)"
CODE=$(DELG "$JA" "$G1")
[ "$CODE" = "409" ] && ok "deleting the granting group -> 409 REFUSED" \
  || bad "group delete crossed the floor -> $CODE (want 409)"
[ -n "$(q "SELECT id FROM groups WHERE id='$G1';")" ] \
  && ok "the group STILL EXISTS — rolled back before the CASCADE took the members" \
  || bad "the refusal deleted the group anyway"

hdr "7/11 — β: removal confirmation, diffed from the loaded baseline"
note "a window.confirm / window.prompt flow — asserted in vitest:"
note "  ui/src/__tests__/admin-floor-ui.test.tsx (β lines)"
note "count from the baseline not the payload · admin groups name the consequence"
note "· self-removal requires typing the username · removing nobody asks nothing"

hdr "8/11 — γ: the standing banner"
note "renders at one administrator, disappears at two, has NO dismiss control —"
note "vitest ui/src/__tests__/admin-floor-ui.test.tsx (γ lines)"
CODE=$(curl -sk -b "$JA" "$GATE/api/auth/me" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
print("HAS" if "admin_count" in d else "ABSENT")')
[ "$CODE" = "HAS" ] \
  && ok "GET /api/auth/me carries admin_count for a groups.manage holder" \
  || bad "admin_count missing for an entitled caller (-> $CODE)"
CODE=$(curl -sk -b "$JU" "$GATE/api/auth/me" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
print("HAS" if "admin_count" in d else "ABSENT")')
[ "$CODE" = "ABSENT" ] \
  && ok "and it is ABSENT for a caller without groups.manage — no field, no count" \
  || bad "admin_count disclosed to a non-administrator"

hdr "9/11 — ε: no infrastructure detail in user-facing copy"
note "landed separately as its own commit; asserted by"
note "ui/src/__tests__/honest-copy.test.ts (ESCALATED is empty, spec inverted)"

hdr "10/11 — non-regression (run separately)"
note "checkpoint_wp_ux2_1a.sh · checkpoint_wp_ux2_1a_1.sh · checkpoint_wp_ux4.sh"
note "must all pass UNMODIFIED"

hdr "11/11 — regression (run separately)"
note "tests/smoke_phase0.sh · tests/acceptance_phase1.sh · eval --gate · tsc · vitest"
note "Compare against the LATEST record in Kuloko_Project_State_Handoff.md §9a."

hdr "HAND CHECK (Mub — rendered pixels)"
note "NOTE THE CURRENT MEMBERS OF Administrators BEFORE STARTING (procedure §6)."
note "As admin: the banner is present and has no dismiss control; add a second"
note "administrator and watch it disappear; try to remove the last one and read"
note "the refusal; remove an ordinary member and read the count."

rm -f "$JA" "$JU"
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the vitest half + regression, then commit WP-UX5.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
