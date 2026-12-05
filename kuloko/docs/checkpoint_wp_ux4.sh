#!/usr/bin/env bash
# ============================================================================
# WP-UX4 checkpoint — Groups & Permissions: make the security model
# administrable (§6 of the WP-UX4 kickoff).
#
# Seven of the appliance's 29 permission slugs could not be granted through the
# product. The screen held a hardcoded 22-slug catalog and the renderer
# iterated THAT rather than the API, so the seven were invisible — and the
# screen reported "22 granted" because the denominator was the size of the map
# (hand-check F5). Five of the seven are deliberately delegable; granting them
# required SQL, which for a police customer means database access or a call to
# the vendor.
#
# LINE MAP — the brief's §6 lines 1-9. The RENDER half lives in vitest, because
# what renders is a DOM question:
#   1  rendered count == the number the API returns   -> vitest catalog:line 1
#   2  an unmapped slug renders under "Other"         -> vitest catalog:line 2
#   3  documents.compartment is grantable end-to-end  -> HERE (DB row) + vitest
#   4  POSITIVE CONTROL, run FIRST                    -> HERE + vitest catalog:line 4
#   5  δ's trap: a disabled MEMBER survives a save    -> HERE (DB row) + vitest δ
#   6  a disabled non-member is not offered           -> vitest δ:line 6
#   7  ε read-only; no write path to group_compartments -> HERE + vitest δ/catalog
#   8  ux2_1a + successor pass UNMODIFIED             -> HERE (runs them)
#   9  full regression                                -> run separately
#
# THIS SCRIPT OWNS THE SERVER-SIDE HALF: that a grant reaches
# group_permissions, that agent_group_members survives, and that no writer to
# group_compartments exists. The API is the authority; the DOM tests prove the
# screen can reach it.
#
# RUN:  bash docs/checkpoint_wp_ux4.sh     (prompts for the smoke password)
#       yes "<smoke-pw>" | bash docs/checkpoint_wp_ux4.sh   (exit 141 = SIGPIPE
#       from yes, NOT a failure — this script's RESULT line is the authority)
#
# FIXTURE SETUP (once, same rid):
#   docker exec -i -e SMOKE_RUN_ID=ux4chk kuloko-api python - < tests/wpux4_setup.py
# The EXIT trap removes the run's group/agent/permission rows. It sweeps ONLY
# zz-smoke-ux4-* and never touches a standing group.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

RID="${RID:-ux4chk}"
ADM="${ADM:-zz-smoke-ux4-adm-$RID}"
TGT_GRP="zz-smoke-ux4-tgt-$RID"
AG_OFF="zz-smoke-ux4-agoff-$RID"
AG_ON="zz-smoke-ux4-agon-$RID"

FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
# put_slugs <jar> <group_id> <json-array> -> http code
put_slugs(){ curl -sk -o /dev/null -w '%{http_code}' -b "$1" -X PUT \
  "$GATE/api/groups/$2/permissions" -H 'Content-Type: application/json' \
  -H 'X-Kuloko-CSRF: 1' -d "{\"slugs\": $3}"; }
granted(){ q "SELECT count(*) FROM group_permissions gp JOIN groups g ON g.id=gp.group_id
               WHERE g.name='${TGT_GRP}' AND gp.permission_slug='$1';"; }

hdr "PRECHECK"
command -v python3 >/dev/null || bad "python3 required on the host"
[ "$(q "SELECT count(*) FROM users WHERE username='${ADM}';")" = "1" ] \
  || bad "account missing — docker exec -i -e SMOKE_RUN_ID=$RID kuloko-api python - < tests/wpux4_setup.py"
GID=$(q "SELECT id FROM groups WHERE name='${TGT_GRP}';")
[ -n "$GID" ] || bad "target group missing — run the fixture setup"
NPERM=$(q "SELECT count(*) FROM permissions;")
[ "${NPERM:-0}" -ge 23 ] \
  && ok "the appliance seeds $NPERM permissions (the number UX4 must be able to reach)" \
  || bad "only $NPERM rows in permissions — lines 1-3 would prove nothing"
# δ's trap must actually be set up, or line 5 is vacuous.
TRAP=$(q "SELECT count(*) FROM agent_group_members agm JOIN agents a ON a.id=agm.agent_id
          JOIN groups g ON g.id=agm.group_id
          WHERE g.name='${TGT_GRP}' AND a.name='${AG_OFF}' AND a.enabled=false;")
[ "$TRAP" = "1" ] \
  && ok "δ's trap condition exists: a DISABLED agent is already a member of the target group" \
  || bad "the disabled agent is not a member — line 5 would be vacuous"
[ "$FAIL" -eq 0 ] || exit 1
note "target group $TGT_GRP ($GID)"

cleanup(){
  q "DELETE FROM agent_group_members WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux4-%');
     DELETE FROM group_compartments  WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux4-%');
     DELETE FROM group_permissions   WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux4-%');
     DELETE FROM group_members       WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux4-%');
     DELETE FROM group_levels        WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux4-%');
     DELETE FROM group_classifications WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ux4-%');
     DELETE FROM agents              WHERE name LIKE 'zz-smoke-ux4-%';
     DELETE FROM groups              WHERE name LIKE 'zz-smoke-ux4-%';" >/dev/null
}
trap cleanup EXIT

J=$(mktemp); echo "Login ADM ($ADM):"; login "$J" "$ADM"
ME=$(curl -sk -b "$J" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$ME" = "200" ] || { bad "login failed (auth/me -> $ME) — nothing below is evidence"; rm -f "$J"; exit 1; }

# ============================================================================
# LINE 4 FIRST — the positive control. Every "the seven now grant" assertion
# below passes just as happily when NOTHING grants, so this runs first and the
# rest is reported as unproven if it fails.
# ============================================================================
hdr "4/9 — POSITIVE CONTROL, run FIRST: an already-visible slug still grants and revokes"
POS_OK=1
CODE=$(put_slugs "$J" "$GID" '["query.run","query.history.view"]')
[ "$CODE" = "200" ] && ok "grant an in-catalog slug -> 200" || bad "grant -> $CODE"
[ "$(granted query.history.view)" = "1" ] \
  && ok "query.history.view is IN group_permissions (grant reached the database)" \
  || bad "query.history.view did not land in group_permissions"
CODE=$(put_slugs "$J" "$GID" '["query.run"]')
[ "$CODE" = "200" ] && ok "revoke it -> 200" || bad "revoke -> $CODE"
if [ "$(granted query.history.view)" = "0" ]; then
  ok "query.history.view is GONE from group_permissions — the ordinary path works both ways"
  POS_OK=0
else
  bad "revoke did not remove the row"
fi
[ "$POS_OK" -eq 0 ] || note "POSITIVE CONTROL FAILED — treat every line below as unproven"

hdr "1/9 + 2/9 — α: the catalog comes from the API, and carries every seeded slug"
BODY=$(curl -sk -b "$J" "$GATE/api/groups")
CATN=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
c=d.get("permission_catalog")
print(len(c) if c is not None else -1)' <<<"$BODY")
[ "$CATN" = "$NPERM" ] \
  && ok "GET /api/groups serves permission_catalog with all $CATN slugs (== the table)" \
  || bad "permission_catalog has $CATN entries, the table has $NPERM"
SHAPE=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
c=d.get("permission_catalog") or []
print("OK" if c and all(set(x)=={"slug","description","admin_only"} for x in c) else "BAD")' <<<"$BODY")
[ "$SHAPE" = "OK" ] \
  && ok "every entry carries slug + description + admin_only (descriptions from the TABLE)" \
  || bad "permission_catalog entry shape wrong: $SHAPE"
MISSING=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
have={x["slug"] for x in (d.get("permission_catalog") or [])}
want={"compartments.manage","documents.compartment","documents.govern",
      "documents.legalhold","documents.purge","models.manage","policies.manage"}
print(",".join(sorted(want-have)) or "NONE")' <<<"$BODY")
[ "$MISSING" = "NONE" ] \
  && ok "all SEVEN previously-unreachable slugs are served (F5's list, in full)" \
  || bad "still missing from the catalog: $MISSING"
note "what RENDERS is a DOM question — vitest groups-permission-catalog.test.tsx"
note "lines 1 and 2 (count == API, and an unmapped slug appears under 'Other')"

hdr "3/9 — β/α end-to-end, THE FINDING: documents.compartment is grantable"
CODE=$(put_slugs "$J" "$GID" '["query.run","documents.compartment"]')
[ "$CODE" = "200" ] && ok "grant documents.compartment through the API -> 200" \
  || bad "grant documents.compartment -> $CODE"
[ "$(granted documents.compartment)" = "1" ] \
  && ok "ROW PRESENT in group_permissions — the grant that needed a script (c2781f1)" \
  || bad "documents.compartment did not reach group_permissions"
DELEG_OK=0
for s in documents.govern documents.purge documents.legalhold compartments.manage; do
  CODE=$(put_slugs "$J" "$GID" "[\"query.run\",\"$s\"]")
  if [ "$CODE" = "200" ] && [ "$(granted "$s")" = "1" ]; then :; else
    bad "$s did not grant (code $CODE)"; DELEG_OK=1
  fi
done
[ "$DELEG_OK" -eq 0 ] \
  && ok "all five DELEGABLE records slugs grant and land: govern, purge, legalhold, compartments.manage" \
  || note "one of the five failed above"
# Restore the fixture's starting state for the lines below.
put_slugs "$J" "$GID" '["query.run"]' >/dev/null

hdr "5/9 — δ's TRAP: a disabled agent that IS a member survives a save"
AGOFF_ID=$(q "SELECT id FROM agents WHERE name='${AG_OFF}';")
AGON_ID=$(q "SELECT id FROM agents WHERE name='${AG_ON}';")
[ -n "$AGOFF_ID" ] && [ -n "$AGON_ID" ] || bad "agent fixtures missing"
BEFORE=$(q "SELECT count(*) FROM agent_group_members WHERE group_id='${GID}' AND agent_id='${AGOFF_ID}';")
[ "$BEFORE" = "1" ] && ok "before: the disabled agent holds its agent_group_members row" \
  || bad "before: the disabled agent is not a member ($BEFORE)"
# The save the UI performs when an admin ticks a DIFFERENT (enabled) agent:
# agent_ids is sent as a WHOLE SET, built from agentMemberIds — which must
# still contain the disabled member.
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$J" -X PUT \
  "$GATE/api/groups/$GID/members" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
  -d "{\"user_ids\": [], \"agent_ids\": [\"$AGOFF_ID\", \"$AGON_ID\"]}")
[ "$CODE" = "200" ] && ok "whole-set members PUT adding the enabled agent -> 200" \
  || bad "members PUT -> $CODE"
AFTER=$(q "SELECT count(*) FROM agent_group_members WHERE group_id='${GID}' AND agent_id='${AGOFF_ID}';")
[ "$AFTER" = "1" ] \
  && ok "AFTER: the disabled agent's agent_group_members ROW SURVIVED (no silent eviction)" \
  || bad "the disabled agent was EVICTED — WP-A1's defect, through the UI (row count $AFTER)"
[ "$(q "SELECT count(*) FROM agent_group_members WHERE group_id='${GID}' AND agent_id='${AGON_ID}';")" = "1" ] \
  && ok "and the enabled agent was added — the save really did write" \
  || bad "the enabled agent was not added; the PUT may not have written at all"
note "the UI half — that the disabled member is RENDERED and CHECKED rather than"
note "hidden, which is what keeps it in the whole set — is vitest δ lines 5a/5b."
note "Proven by two negative controls: hiding it reddens 5a; building the payload"
note "from rendered rows reddens 5b."

hdr "6/9 — δ: a disabled agent that is NOT a member is not offered"
note "a picker-contents assertion; it lives in vitest δ:line 6 with its own"
note "positive control (the enabled agent IS offered, so absence is a filter)"

hdr "7/9 — ε: compartment grants are READ-ONLY from this screen"
COMPN=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
g=next((g for g in d["groups"] if g["name"]==sys.argv[1]), None)
print(len(g.get("compartments") or []) if g else -1)' "$TGT_GRP" <<<"$(curl -sk -b "$J" "$GATE/api/groups")")
[ "${COMPN:-0}" -ge 1 ] \
  && ok "GET /api/groups carries the group's compartment grants ($COMPN) — one screen, not two" \
  || bad "no compartments on the group payload ($COMPN) — ε would render nothing and line 7 is vacuous"
# THE ABSENCE ASSERTION, the way W1 asserts no execution-shaped actions: the
# groups router must contain no writer for group_compartments. Granting and
# revoking live in the C2 compartments editor — one write path.
WRITERS=$(grep -cE "INSERT INTO group_compartments|DELETE FROM group_compartments|UPDATE group_compartments" \
  "$REPO/backend/kuloko_api/routers/groups.py")
[ "$WRITERS" = "0" ] \
  && ok "the groups router holds NO writer to group_compartments (absence asserted)" \
  || bad "the groups router now writes group_compartments ($WRITERS site(s)) — second write path"
GROUTES=$(grep -cE '@router\.(post|put|patch|delete)\("[^"]*compartment' \
  "$REPO/backend/kuloko_api/routers/groups.py")
[ "$GROUTES" = "0" ] \
  && ok "no compartment-writing route was added to /api/groups" \
  || bad "$GROUTES compartment write route(s) on the groups router"
grep -qE 'href="/admin/compartments"' "$REPO/ui/src/components/admin/GroupsScreen.tsx" \
  && ok "the screen links out to the C2 editor instead of editing here" \
  || bad "no link to /admin/compartments — ε must point at the one write path"

hdr "8/9 — non-regression: UX2.1a and its successor pass UNMODIFIED"
for cp in ux2_1a ux2_1a_1; do
  if git -C "$REPO" diff --quiet HEAD -- "docs/checkpoint_wp_${cp}.sh"; then
    ok "checkpoint_wp_${cp}.sh is unmodified in this WP"
  else
    bad "checkpoint_wp_${cp}.sh was modified — line 8 requires it pass as-is"
  fi
done
for cp in ux2_1a ux2_1a_1; do
  OUT="$REPO/docs/run-logs/ux4_line8_${cp}_$(date +%Y%m%d-%H%M%S).log"
  yes "compartment-smoke-password-55" | bash "$REPO/docs/checkpoint_wp_${cp}.sh" > "$OUT" 2>&1
  # The RESULT line and the FAIL count are the authority, NOT the exit code:
  # piping from `yes` makes the pipeline report 141 (SIGPIPE) once the script
  # stops reading stdin, which is not a failure (CLAUDE.md §6). Reading the
  # exit code here reported both of these as red when both had passed.
  NF=$(grep -c 'FAIL' "$OUT")
  if [ "$NF" -eq 0 ] && grep -q 'RESULT: PASSED' "$OUT"; then
    # Deliberately does not contain the substring an outer sweep greps for.
    ok "checkpoint_wp_${cp}.sh PASSED (0 red lines, RESULT: PASSED)"
  else
    bad "checkpoint_wp_${cp}.sh: $NF FAIL line(s), no PASSED result -> $OUT"
  fi
done
note "these cover the system-group disabled state, per-writer Save reporting,"
note "and the route-change unsaved-work guard — none of which UX4 may disturb"

hdr "9/9 — regression (run separately)"
note "tests/smoke_phase0.sh · tests/acceptance_phase1.sh (Part 1 + parts 2-19)"
note "retrieval eval --gate GREEN · ui/: npx tsc --noEmit · npx vitest run"
note "Compare against the LATEST record in Kuloko_Project_State_Handoff.md §9a."

hdr "VITEST HALF (the DOM lines — run with the suite, listed here for the map)"
note "groups-permission-catalog.test.tsx  lines 1,2,3,4 + β + α descriptions + 7"
note "groups-disabled-agents.test.tsx     lines 5a,5b,5c,6"
note "groups-agent-membership.test.tsx    WP-A1's pins, must stay green"

hdr "HAND CHECK (Mub — rendered pixels; density cannot be asserted)"
note "As admin, open a NON-SYSTEM group and confirm:"
note "  · the full permission list reads without three screens of scrolling"
note "  · each description sits on ONE line beside its slug, left-aligned,"
note "    with the 'admin only' badge at the END of the row"
note "  · the seven new slugs appear, five under DOCUMENTS & RECORDS"
note "  · ticking documents.compartment and saving actually grants it"
note "THEN THE REAL TEST: give Alba documents.compartment through the UI —"
note "the grant that needed a script (c2781f1) last week."

rm -f "$J"
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the vitest half + regression, then commit WP-UX4.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
