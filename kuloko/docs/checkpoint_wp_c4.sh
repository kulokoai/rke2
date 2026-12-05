#!/usr/bin/env bash
# ============================================================================
# WP-C4 hand-checkpoint — agent compartment intersection scoping (§5 of the
# WP-C4 kickoff): the four-row AND truth table through the REAL agent query
# path, live revocation on BOTH sides of the intersection, no-oracle on agent
# output, D3 untagged non-regression, the query.history.admin negative check,
# and the audit rows.
#
# RUN:  bash checkpoint_wp_c4.sh     (plain prompt, not after `bash`)
#
# FIXTURES — tests/wpc4_agent_setup.py (SMOKE_RUN_ID=c4chk) against the
# STANDING ia-case-kestrel fixture:
#   docker exec -i -e SMOKE_RUN_ID=c4chk kuloko-api python - < tests/wpc4_agent_setup.py
#   MEM  zz-smoke-c4mem-c4chk   agent.run+query.run, kestrel member (covers X)
#   NON  zz-smoke-c4non-c4chk   agent.run+query.run, NO coverage
#   MGR  zz-smoke-c4mgr-c4chk   compartments.manage + groups.manage
#   AGENTS zz-smoke-c4ag-granted-c4chk (in zz-smoke-c4aggrp-c4chk, group
#   granted kestrel) / zz-smoke-c4ag-plain-c4chk (no group, no grant).
# Each agent run is ~1-2 min (bounds pinned to 1 sub-question); the full
# script runs TEN agent runs — expect ~15-25 minutes end to end.
# The EXIT trap restores both kestrel grants (aborts never leave the standing
# member revoked) and deletes the fixture agents' runs/briefs.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
API_CONTAINER="${API_CONTAINER:-kuloko-api}"

RID="${RID:-c4chk}"
MEM="${MEM:-zz-smoke-c4mem-$RID}"; NON="${NON:-zz-smoke-c4non-$RID}"; MGR="${MGR:-zz-smoke-c4mgr-$RID}"
MEMGRP="${MEMGRP:-zz-smoke-c4memgrp-$RID}"
AGGRP="${AGGRP:-zz-smoke-c4aggrp-$RID}"
AG_GRANTED="${AG_GRANTED:-zz-smoke-c4ag-granted-$RID}"
AG_PLAIN="${AG_PLAIN:-zz-smoke-c4ag-plain-$RID}"

COMP_KEY="${COMP_KEY:-ia-case-kestrel}"
COMP_LABEL="${COMP_LABEL:-IA Case — Kestrel}"
COMP_DOC="${COMP_DOC:-IA_Case_Kestrel_Brief.txt}"
CANARY="${CANARY:-tungsten-heron-4471}"
COMP_QUESTION="${COMP_QUESTION:-What is the evidence-locker reference phrase for File Kestrel?}"
UNCOMP_QUESTION="${UNCOMP_QUESTION:-What serious incident happened at Pier Walk and when?}"
# D3 is proven at the CITATION level (the untagged source appears in the
# findings), not by an answer word — the agent's planner rephrases the
# sub-question and the LLM paraphrases facts, so a word-probe is brittle
# where a cited-source probe is not. Any NVPRS briefing is untagged.
UNCOMP_SOURCE="${UNCOMP_SOURCE:-NVPRS}"
RUN_TIMEOUT_S="${RUN_TIMEOUT_S:-300}"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
get(){ curl -sk -b "$1" "$GATE$2"; }
jget(){ python3 -c 'import json,sys
try: print(json.load(sys.stdin).get(sys.argv[1],""))
except Exception: print("")' "$2" <<<"$1"; }

# restore-point: both standing grants back + fixture agents' runs removed,
# even on abort (the c3chk trap idiom — restore via kuloko_admin SQL).
cleanup(){
  q "INSERT INTO group_compartments (group_id, compartment_id)
     SELECT g.id, c.id FROM groups g, compartments c
     WHERE g.name IN ('${MEMGRP}','${AGGRP}') AND c.key = '${COMP_KEY}'
     ON CONFLICT DO NOTHING;" >/dev/null
  q "DELETE FROM agent_runs WHERE agent_id IN
     (SELECT id FROM agents WHERE name IN ('${AG_GRANTED}','${AG_PLAIN}'));" >/dev/null
}
trap cleanup EXIT

# run_and_wait <jar> <agent_id> <question>: POST the run, poll to a terminal
# status. Sets RUN_ID / RUN_STATUS / RUN_BODY (the full single-run JSON).
run_and_wait(){
  local jar="$1" aid="$2" question="$3" started resp
  resp=$(python3 -c 'import json,sys;print(json.dumps({"question":sys.argv[1]}))' "$question" \
    | curl -sk -b "$jar" -X POST "$GATE/api/agents/$aid/run" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-)
  RUN_ID=$(jget "$resp" run_id)
  [ -n "$RUN_ID" ] || { RUN_STATUS="start-failed"; RUN_BODY="$resp"; return 1; }
  started=$(date +%s)
  while :; do
    RUN_BODY=$(get "$jar" "/api/agents/runs/$RUN_ID")
    RUN_STATUS=$(jget "$RUN_BODY" status)
    case "$RUN_STATUS" in completed|partial|failed) return 0;; esac
    [ $(( $(date +%s) - started )) -lt "$RUN_TIMEOUT_S" ] || { RUN_STATUS="timeout"; return 1; }
    sleep 5
  done
}

# assert helpers over RUN_BODY (+ the run's brief HTML when present):
# the compartmented doc is "present" when the canary phrase OR the fixture
# filename appears; "absent" needs BOTH gone from findings AND brief.
fetch_brief(){ get "$1" "/api/agents/runs/$RUN_ID/brief"; }
has_doc(){ grep -qiF -- "$CANARY" <<<"$1" || grep -qiF -- "$COMP_DOC" <<<"$1"; }

hdr "PRECHECK"
COMP_ID=$(q "SELECT id FROM compartments WHERE key='${COMP_KEY}';")
MEMGRP_ID=$(q "SELECT id FROM groups WHERE name='${MEMGRP}';")
AGGRP_ID=$(q "SELECT id FROM groups WHERE name='${AGGRP}';")
AG_GRANTED_ID=$(q "SELECT id FROM agents WHERE name='${AG_GRANTED}';")
AG_PLAIN_ID=$(q "SELECT id FROM agents WHERE name='${AG_PLAIN}';")
for v in COMP_ID MEMGRP_ID AGGRP_ID AG_GRANTED_ID AG_PLAIN_ID; do
  [ -n "${!v}" ] || bad "$v unresolved — run tests/wpc4_agent_setup.py (rid ${RID}) first"
done
[ "$FAIL" -eq 0 ] || { echo; echo "Fixture incomplete; aborting."; exit 1; }
JM=$(mktemp); echo "Login MEM ($MEM):"; login "$JM" "$MEM"
JN=$(mktemp); echo "Login NON ($NON):"; login "$JN" "$NON"
JG=$(mktemp); echo "Login MGR ($MGR):"; login "$JG" "$MGR"
mgr_put(){ curl -sk -o /dev/null -w '%{http_code}' -b "$JG" -X PUT \
  -H 'X-Kuloko-CSRF: 1' "$GATE$1"; }
mgr_del(){ curl -sk -o /dev/null -w '%{http_code}' -b "$JG" -X DELETE \
  -H 'X-Kuloko-CSRF: 1' "$GATE$1"; }

hdr "1/8 — the AND truth table, through the real agent run path (C4-α)"
note "row 1: agent granted X, invoker covers X  =>  retrieves"
run_and_wait "$JM" "$AG_GRANTED_ID" "$COMP_QUESTION"
ROW1_RUN_ID="$RUN_ID"
[ "$RUN_STATUS" = "completed" ] || [ "$RUN_STATUS" = "partial" ] \
  || bad "row 1 run did not finish cleanly (status=$RUN_STATUS)"
if has_doc "$RUN_BODY$(fetch_brief "$JM")"; then ok "row 1 (Yes/Yes): compartmented doc retrieved"
else bad "row 1 (Yes/Yes): canary/doc MISSING — over-block (member+granted agent must see it)"; fi

note "row 2: agent granted X, invoker does NOT cover X  =>  excluded"
run_and_wait "$JN" "$AG_GRANTED_ID" "$COMP_QUESTION"
ROW2_BODY="$RUN_BODY"; ROW2_BRIEF=$(fetch_brief "$JN")
[ "$RUN_STATUS" = "completed" ] || [ "$RUN_STATUS" = "partial" ] \
  || bad "row 2 run did not finish cleanly (status=$RUN_STATUS)"
if has_doc "$ROW2_BODY$ROW2_BRIEF"; then bad "row 2 LEAK: invoker borrowed the AGENT's grant (union, not intersection)"
else ok "row 2 (Yes/No): excluded — invoker cannot borrow the agent's grant"; fi

note "row 3: agent NOT granted X, invoker covers X  =>  excluded"
run_and_wait "$JM" "$AG_PLAIN_ID" "$COMP_QUESTION"
[ "$RUN_STATUS" = "completed" ] || [ "$RUN_STATUS" = "partial" ] \
  || bad "row 3 run did not finish cleanly (status=$RUN_STATUS)"
if has_doc "$RUN_BODY$(fetch_brief "$JM")"; then bad "row 3 LEAK: agent exceeded its grant via an entitled invoker"
else ok "row 3 (No/Yes): excluded — agent cannot exceed its own grant"; fi

note "row 4: neither side  =>  excluded"
run_and_wait "$JN" "$AG_PLAIN_ID" "$COMP_QUESTION"
if has_doc "$RUN_BODY$(fetch_brief "$JN")"; then bad "row 4 LEAK: doc visible with no grant on either side"
else ok "row 4 (No/No): excluded"; fi

hdr "2/8 — live revocation, INVOKER side (next run, no cached scope)"
CODE=$(mgr_del "/api/compartments/$COMP_ID/groups/$MEMGRP_ID")
[ "$CODE" = "200" ] && ok "invoker's membership revoked via C3 surface -> $CODE" || bad "revoke failed -> $CODE"
run_and_wait "$JM" "$AG_GRANTED_ID" "$COMP_QUESTION"
if has_doc "$RUN_BODY$(fetch_brief "$JM")"; then bad "REVOKED invoker still retrieves — stale/cached agent scope"
else ok "revoked invoker's NEXT run excludes the doc (resolver reads live)"; fi
CODE=$(mgr_put "/api/compartments/$COMP_ID/groups/$MEMGRP_ID")
[ "$CODE" = "200" ] && ok "invoker re-granted -> $CODE" || bad "re-grant failed -> $CODE"
run_and_wait "$JM" "$AG_GRANTED_ID" "$COMP_QUESTION"
if has_doc "$RUN_BODY$(fetch_brief "$JM")"; then ok "re-granted invoker's next run includes it again"
else bad "re-grant did not restore coverage (over-block)"; fi

hdr "3/8 — live revocation, AGENT side (same rule, other operand)"
CODE=$(mgr_del "/api/compartments/$COMP_ID/groups/$AGGRP_ID")
[ "$CODE" = "200" ] && ok "agent group's grant revoked via C3 surface -> $CODE" || bad "revoke failed -> $CODE"
run_and_wait "$JM" "$AG_GRANTED_ID" "$COMP_QUESTION"
if has_doc "$RUN_BODY$(fetch_brief "$JM")"; then bad "agent retrieves after its grant was REVOKED — stale/cached scope"
else ok "agent-side revocation excludes on the next run"; fi
CODE=$(mgr_put "/api/compartments/$COMP_ID/groups/$AGGRP_ID")
[ "$CODE" = "200" ] && ok "agent group re-granted -> $CODE" || bad "re-grant failed -> $CODE"
run_and_wait "$JM" "$AG_GRANTED_ID" "$COMP_QUESTION"
if has_doc "$RUN_BODY$(fetch_brief "$JM")"; then ok "agent re-grant restores coverage next run"
else bad "agent re-grant did not restore coverage (over-block)"; fi

hdr "4/8 — agent group membership: server-enforced + intact"
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JG" -X PUT \
  -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
  -d "{\"user_ids\": [], \"agent_ids\": [\"$AG_GRANTED_ID\"]}" \
  "$GATE/api/groups/$AGGRP_ID/members")
[ "$CODE" = "200" ] && ok "MGR (groups.manage) PUT agent_ids -> 200" || bad "MGR agent membership PUT -> $CODE"
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JM" -X PUT \
  -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
  -d "{\"user_ids\": [], \"agent_ids\": []}" \
  "$GATE/api/groups/$AGGRP_ID/members")
[ "$CODE" = "403" ] && ok "non-holder PUT agent_ids -> 403 (server-enforced)" || bad "non-holder PUT -> $CODE (want 403)"
ROWS=$(q "SELECT count(*) FROM agent_group_members agm
          JOIN agents a ON a.id = agm.agent_id
          WHERE agm.group_id = '${AGGRP_ID}' AND a.name = '${AG_GRANTED}';")
[ "$ROWS" = "1" ] && ok "agent_group_members row intact after both calls" || bad "membership row count=$ROWS (want 1)"

hdr "5/8 — no-oracle on agent output (D4): absence only, from row 2"
LEAK=0
for needle in "$CANARY" "$COMP_DOC" "$COMP_KEY" "$COMP_LABEL"; do
  if grep -qiF -- "$needle" <<<"$ROW2_BODY$ROW2_BRIEF"; then LEAK=1
    bad "non-covering run output contains '$needle'"; fi
done
[ "$LEAK" -eq 0 ] && ok "no hidden compartment name/key/doc/canary in the non-covering run's findings+brief"
note "(the word 'Kestrel' inside the invoker's OWN question echo is their input, not a leak)"
note "authoring picker: agent authoring has no document/source picker (AgentBody carries"
note "name/ceiling/model/bounds only — WP-C4_Assumptions_Confirmed.md §7.5); nothing to probe."

hdr "6/8 — D3 non-regression: untagged doc identical for covering and non-covering runs"
run_and_wait "$JM" "$AG_GRANTED_ID" "$UNCOMP_QUESTION"
grep -qiF -- "$UNCOMP_SOURCE" <<<"$RUN_BODY" && ok "covering invoker: untagged B source cited" \
  || bad "covering invoker lost the untagged source (over-block)"
run_and_wait "$JN" "$AG_GRANTED_ID" "$UNCOMP_QUESTION"
grep -qiF -- "$UNCOMP_SOURCE" <<<"$RUN_BODY" && ok "non-covering invoker: untagged B source cited (empty intersection only hides TAGGED docs)" \
  || bad "non-covering invoker lost the untagged source (compartment leaked into untagged docs)"

hdr "7/8 — query.history.admin stays unwired; briefs stay per-invoker"
HITS=$(docker exec "$API_CONTAINER" grep -rl --include='*.py' "query.history.admin" /app/kuloko_api 2>/dev/null | grep -v seeds.py | wc -l | tr -d ' ')
[ "$HITS" = "0" ] && ok "query.history.admin referenced ONLY in seeds.py in the running image (no endpoint)" \
  || bad "query.history.admin referenced outside seeds.py in the running image ($HITS file(s))"
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JN" "$GATE/api/agents/runs/$ROW1_RUN_ID")
[ "$CODE" = "404" ] && ok "another user's run -> 404 (per-invoker, no oracle)" || bad "cross-user run fetch -> $CODE (want 404)"
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JN" "$GATE/api/agents/runs/$ROW1_RUN_ID/brief")
[ "$CODE" = "404" ] && ok "another user's brief -> 404 (per-invoker, no oracle)" || bad "cross-user brief fetch -> $CODE (want 404)"

hdr "8/8 — audit (audit_log has no created_at -> id DESC)"
for action in compartment.membership.granted compartment.membership.revoked; do
  N=$(q "SELECT count(*) FROM audit_log al JOIN users u ON u.id = al.actor_user_id
         WHERE al.action='${action}' AND u.username='${MGR}'
         AND al.detail->>'key'='${COMP_KEY}';")
  [ "${N:-0}" -ge 2 ] && ok "audit: ${action} x${N} by ${MGR} (both sides)" \
    || bad "audit: ${action} rows missing for ${MGR} (found ${N:-0}, want >=2)"
done
N=$(q "SELECT count(*) FROM audit_log al JOIN users u ON u.id = al.actor_user_id
       WHERE al.action='group.members.updated' AND u.username='${MGR}'
       AND al.detail ? 'agent_member_count';")
[ "${N:-0}" -ge 1 ] && ok "audit: group.members.updated carries agent_member_count" \
  || bad "audit: no group.members.updated row with agent_member_count"
note "last agent.run.started compartment details (MEM rows non-empty, NON rows empty):"
q "SELECT al.id, u.username, al.detail->>'compartments' AS effective_set,
          al.detail->>'compartments_agent_count' AS agent_n,
          al.detail->>'compartments_invoker_count' AS invoker_n
   FROM audit_log al JOIN users u ON u.id = al.actor_user_id
   WHERE al.action='agent.run.started' AND u.username IN ('${MEM}','${NON}')
   ORDER BY al.id DESC LIMIT 6;" | sed 's/^/    /'
note "CONFIRM BY EYE: '${NON}' rows carry [] (empty intersection); '${MEM}' rows"
note "carry the kestrel id except during the two revocation windows."

rm -f "$JM" "$JN" "$JG"
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines (checkpoint_wp_c1/c2/c2_1/c3 +\n  full suite + retrieval eval, C1 leak gate armed) and the hand-UI pass, then commit WP-C4.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Intersection scoping not proven — do not commit.\n' "$FAIL"
fi
exit "$FAIL"
