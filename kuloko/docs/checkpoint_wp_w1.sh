#!/usr/bin/env bash
# ============================================================================
# WP-W1 checkpoint — Workflow Builder authoring (§6 of the WP-W1 kickoff).
# Authoring ONLY: these checks prove the definition round-trip, the honest
# Deploy stub, the C2-β no-oracle discipline in saved definitions, the
# agent.create server gate, and owner-scoping — and that NOTHING executes.
#
# RUN:  bash checkpoint_wp_w1.sh     (plain prompt, not after `bash`)
#
# FIXTURES — tests/wpw1_setup.py (rid w1chk), standing kestrel compartment:
#   docker exec -i -e SMOKE_RUN_ID=w1chk kuloko-api python - < tests/wpw1_setup.py
#   AUTHOR  zz-smoke-w1auth-<rid>  agent.create + documents.compartment; kestrel member
#   OTHER   zz-smoke-w1other-<rid> agent.create, NO coverage (owner-scope probe)
#   NON     zz-smoke-w1non-<rid>   query.run only (403 case)
# The EXIT trap deletes zz-smoke-w1 workflow rows directly (belt+braces; the
# script also deletes via the API to exercise workflow.deleted).
#
# WP-AC4a (2026-11-04, brief decision 3; docs/WP-AC4_Labels_Kickoff.md §4.6).
# MECHANICAL: a scoped node carries config.label_ids (a list; was
# config.compartment_id), including the refused heron reference.
# CHANGED ON PURPOSE — line 4's snapshot:
#   OLD: the save stamped ONE snapshot per node, config.compartment =
#        {id,key,label}; read as rq["compartment"]["key"/"label"].
#   NEW: config.labels is a LIST of {id,key,label} snapshots — asserted to be a
#        list with one item (one label chosen) whose key/label are kestrel's.
#   WHY: a node may carry several labels (A-12, decision 3). The no-oracle
#        lines (picker, 404 on an unassignable id, no name in refusals) are
#        unchanged.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"

RID="${RID:-w1chk}"
AUTHOR="${AUTHOR:-zz-smoke-w1auth-$RID}"
OTHER="${OTHER:-zz-smoke-w1other-$RID}"
NON="${NON:-zz-smoke-w1non-$RID}"
COMP_KEY="${COMP_KEY:-ia-case-kestrel}"
HERON_KEY="${HERON_KEY:-ia-case-heron}"     # active, author NOT a member

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
# api <jar> <method> <path> [json-body] — body + "\nHTTP <code>" split by api_split
api(){ local args=(-sk -b "$1" -w '\nHTTP %{http_code}' -X "$2" "$GATE$3" \
    -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1')
  [ $# -ge 4 ] && args+=(-d "$4")
  curl "${args[@]}"; }
api_split(){ CODE=$(tail -n1 <<<"$1" | sed 's/^HTTP //'); B=$(sed '$d' <<<"$1"); }

hdr "PRECHECK"
CID=$(q "SELECT id FROM compartments WHERE key='${COMP_KEY}' AND active;")
HID=$(q "SELECT id FROM compartments WHERE key='${HERON_KEY}' AND active;")
CLABEL=$(q "SELECT label FROM compartments WHERE key='${COMP_KEY}';")
HLABEL=$(q "SELECT label FROM compartments WHERE key='${HERON_KEY}';")
for v in CID HID CLABEL HLABEL; do
  [ -n "${!v}" ] || bad "$v unresolved — run the fixture setups (header) first"; done
[ "$FAIL" -eq 0 ] || exit 1
HASTBL=$(q "SELECT count(*) FROM information_schema.tables WHERE table_name='workflows';")
[ "$HASTBL" = "1" ] && ok "workflows table present (migration 0018)" || bad "workflows table missing"
note "kestrel id=$CID; heron id=$HID (author must never see heron's name)"

cleanup(){
  q "DELETE FROM workflows WHERE name LIKE 'zz-smoke-w1%';" >/dev/null
}
trap cleanup EXIT

JA=$(mktemp); echo "Login AUTHOR ($AUTHOR):"; login "$JA" "$AUTHOR"
JO=$(mktemp); echo "Login OTHER ($OTHER):"; login "$JO" "$OTHER"
JN=$(mktemp); echo "Login NON ($NON):"; login "$JN" "$NON"

# ── the §6.1 Compliance Review Agent definition (mockup graph) ──────────────
DEF=$(python3 - "$CID" <<'PYEOF'
import json, sys
cid = sys.argv[1]
nodes = [
  {"id":"n1","type":"new_document","label":"New Document","x":130,"y":80,
   "config":{"criterion":"incident report uploaded"}},
  {"id":"n2","type":"rag_query","label":"Policy Compliance Check","x":330,"y":160,
   "config":{"prompt":"Use-of-Force Policy Review","guardrail_threshold":72,
             "top_k":8,"classification_code":"PROTECTED_B","label_ids":[cid]}},
  {"id":"n3","type":"classify","label":"Classify Risk","x":510,"y":255,
   "config":{"categories":"High, Medium, Low","classification_code":"PROTECTED_B"}},
  {"id":"n4","type":"condition","label":"Risk Gate","x":510,"y":340,
   "config":{"branches":"High risk, Low risk"}},
  {"id":"n5","type":"human_checkpoint","label":"Human Checkpoint","x":270,"y":375,
   "config":{"assignee":"Sgt. Williams","escalation_hours":24}},
  {"id":"n6","type":"route_to_user","label":"Route to User","x":680,"y":370,
   "config":{"target":"records officer","label_ids":[cid]}},
]
edges = [
  {"from":"n1","to":"n2"},{"from":"n2","to":"n3"},{"from":"n3","to":"n4"},
  {"from":"n4","to":"n5","label":"High risk"},{"from":"n4","to":"n6","label":"Low risk"},
]
print(json.dumps({"name":"zz-smoke-w1-compliance-w1chk",
                  "classification_code":"PROTECTED_B",
                  "definition":{"nodes":nodes,"edges":edges}}))
PYEOF
)

hdr "1/8 — round-trip (§6.1): save the Compliance Review Agent, reload faithfully"
api_split "$(api "$JA" POST /api/workflows "$DEF")"
[ "$CODE" = "201" ] && ok "POST /api/workflows -> 201" || bad "create -> $CODE: $(head -c 200 <<<"$B")"
WID=$(python3 -c 'import json,sys;print(json.loads(sys.stdin.read()).get("id",""))' <<<"$B")
[ -n "$WID" ] || { bad "no workflow id returned"; exit 1; }
api_split "$(api "$JA" GET "/api/workflows/$WID")"
[ "$CODE" = "200" ] && ok "GET -> 200" || bad "reload -> $CODE"
FETCH1=$(BODY="$B" python3 <<'PYEOF'
import json, os
w = json.loads(os.environ["BODY"])["workflow"]
d = w["definition"]
checks = []
checks.append(("6 nodes back", len(d["nodes"]) == 6))
checks.append(("5 edges back", len(d["edges"]) == 5))
by = {n["id"]: n for n in d["nodes"]}
rq = by["n2"]["config"]
checks.append(("guardrail preserved", rq.get("guardrail_threshold") == 72))
checks.append(("top_k preserved", rq.get("top_k") == 8))
checks.append(("prompt preserved", rq.get("prompt") == "Use-of-Force Policy Review"))
checks.append(("positions preserved", by["n5"]["x"] == 270 and by["n5"]["y"] == 375))
labels = {(e["from"], e["to"]): e.get("label") for e in d["edges"]}
checks.append(("branch labels preserved",
               labels[("n4","n5")] == "High risk" and labels[("n4","n6")] == "Low risk"))
checks.append(("status draft", w["status"] == "draft"))
for name, okv in checks:
    print(("OK " if okv else "NO ") + name)
PYEOF
)
while read -r line; do
  case "$line" in OK\ *) ok "${line#OK }";; NO\ *) bad "${line#NO }";; esac
done <<<"$FETCH1"
# Fixed-point: PUT back exactly what GET returned; the stored definition
# must not drift on a no-change save (config snapshots re-stamp stably).
RT=$(python3 -c '
import json,sys
w=json.loads(sys.stdin.read())["workflow"]
print(json.dumps({"name":w["name"],"classification_code":w["classification"]["code"],
                  "definition":w["definition"]}))' <<<"$B")
api_split "$(api "$JA" PUT "/api/workflows/$WID" "$RT")"
[ "$CODE" = "200" ] && ok "PUT (same content) -> 200" || bad "resave -> $CODE"
api_split "$(api "$JA" GET "/api/workflows/$WID")"
D2=$(python3 -c 'import json,sys;print(json.dumps(json.loads(sys.stdin.read())["workflow"]["definition"],sort_keys=True))' <<<"$B")
D1=$(python3 -c 'import json,sys;print(json.dumps(json.loads(sys.stdin.read())["definition"],sort_keys=True))' <<<"$RT")
[ "$D1" = "$D2" ] && ok "save/reload is a FIXED POINT (byte-stable definition)" \
  || bad "definition drifted across a no-change save/reload"

hdr "2/8 — palette completeness (§6.2): all twelve node types persist"
ALL12=$(python3 <<'PYEOF'
import json
types = ["manual","schedule","new_document","webhook",
         "rag_query","classify","extract_fields","generate_draft",
         "human_checkpoint","condition","send_notification","route_to_user"]
nodes = [{"id": f"n{i+1}", "type": t, "label": t, "x": 40+i*30, "y": 40+i*20,
          "config": {}} for i, t in enumerate(types)]
edges = [{"from": f"n{i+1}", "to": f"n{i+2}"} for i in range(11)]
print(json.dumps({"name":"zz-smoke-w1-alltypes-w1chk",
                  "definition":{"nodes":nodes,"edges":edges}}))
PYEOF
)
api_split "$(api "$JA" POST /api/workflows "$ALL12")"
[ "$CODE" = "201" ] && ok "all-12-types workflow accepted (chained 11 edges)" || bad "all-types create -> $CODE: $(head -c 200 <<<"$B")"
WID12=$(python3 -c 'import json,sys;print(json.loads(sys.stdin.read()).get("id",""))' <<<"$B")
api_split "$(api "$JA" GET "/api/workflows/$WID12")"
N12=$(python3 -c 'import json,sys;d=json.loads(sys.stdin.read())["workflow"]["definition"];print(len(d["nodes"]),len({n["type"] for n in d["nodes"]}),len(d["edges"]))' <<<"$B")
[ "$N12" = "12 12 11" ] && ok "12 nodes / 12 distinct types / 11 edges round-trip" || bad "all-types round-trip wrong: $N12"
api_split "$(api "$JA" POST /api/workflows '{"name":"zz-smoke-w1-badtype-w1chk","definition":{"nodes":[{"id":"n1","type":"launch_missiles","label":"x","x":0,"y":0,"config":{}}],"edges":[]}}')"
[ "$CODE" = "422" ] && ok "unknown node type refused (422) — palette and persistence cannot drift" || bad "unknown type -> $CODE (want 422)"

hdr "3/8 — Deploy honestly stubbed (§6.3, W1-α): 501, no state change, audited"
api_split "$(api "$JA" POST "/api/workflows/$WID/deploy")"
[ "$CODE" = "501" ] && ok "POST /deploy -> 501 Not Implemented" || bad "deploy -> $CODE (want 501)"
grep -qi "not yet available" <<<"$B" && ok "refusal says WHY: 'execution not yet available'" \
  || bad "501 body lacks the honest message: $(head -c 120 <<<"$B")"
ST=$(q "SELECT status FROM workflows WHERE id='${WID}';")
[ "$ST" = "draft" ] && ok "status still 'draft' — deploy changed NO state" || bad "status drifted to '$ST'"
NAUD=$(q "SELECT count(*) FROM audit_log WHERE action='workflow.deploy.refused' AND target_id='${WID}';")
[ "${NAUD:-0}" -ge 1 ] && ok "refused deploy audited (workflow.deploy.refused)" || bad "deploy audit row missing"
NEXEC=$(q "SELECT count(*) FROM audit_log WHERE action LIKE 'workflow.%' AND action NOT IN
          ('workflow.created','workflow.updated','workflow.deleted','workflow.denied','workflow.deploy.refused');")
[ "${NEXEC:-0}" = "0" ] && ok "no execution-shaped audit actions exist — nothing ran (W1-α)" \
  || bad "unexpected workflow.* audit actions present"

hdr "4/8 — security-aware definitions (§6.4, W1-γ)"
api_split "$(api "$JA" GET "/api/workflows/$WID")"
SNAP=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())["workflow"]["definition"]
by={n["id"]:n for n in d["nodes"]}
rq=by["n2"]["config"]; rt=by["n6"]["config"]
# WP-AC4a: CHANGED ON PURPOSE (header). OLD: comp=rq.get("compartment") or {}
# (ONE {id,key,label} snapshot per node). NEW: config["labels"] is a LIST.
labs=rq.get("labels"); rlabs=rt.get("labels")
shape="list" if isinstance(labs, list) and isinstance(rlabs, list) else "not-a-list"
labs=labs if isinstance(labs, list) else []; rlabs=rlabs if isinstance(rlabs, list) else []
print("|".join([str(rq.get("classification_code")), ",".join(l.get("key","") for l in labs),
                ",".join(l.get("label","") for l in labs), ",".join(l.get("key","") for l in rlabs),
                shape, str(len(labs))]))' <<<"$B")
IFS='|' read -r RQCLS RQKEY RQLBL RTKEY RQSHAPE RQN <<<"$SNAP"
[ "$RQCLS" = "PROTECTED_B" ] && ok "rag_query carries classification context in the SAVED definition" \
  || bad "rag_query classification context missing (got '$RQCLS')"
[ "$RQSHAPE" = "list" ] && [ "$RQN" = "1" ] && [ "$RQKEY" = "$COMP_KEY" ] && [ "$RQLBL" = "$CLABEL" ] \
  && ok "rag_query carries the label snapshot as a LIST of {key,label} (one item: '$RQLBL')" \
  || bad "rag_query label snapshot wrong: shape='$RQSHAPE' n='$RQN' key='$RQKEY' label='$RQLBL'"
[ "$RTKEY" = "$COMP_KEY" ] && ok "route_to_user carries its compartment context too" \
  || bad "route_to_user compartment context missing"
# C2-β picker feed: author sees kestrel, never heron.
api_split "$(api "$JA" GET /api/compartments)"
grep -qF "$COMP_KEY" <<<"$B" && ok "author's picker offers ${COMP_KEY} (member)" || bad "picker missing ${COMP_KEY}"
{ grep -qF "$HERON_KEY" <<<"$B" || grep -qF "$HLABEL" <<<"$B"; } \
  && bad "LEAK: picker offered ${HERON_KEY} to a non-member" \
  || ok "picker never names ${HERON_KEY} (C2-β no-oracle holds)"
# Saving a reference to an unassignable ACTIVE compartment refuses like not-exists.
BADREF=$(python3 - "$HID" <<'PYEOF'
import json,sys
print(json.dumps({"name":"zz-smoke-w1-heron-w1chk","definition":{"nodes":[
  {"id":"n1","type":"rag_query","label":"x","x":0,"y":0,
   "config":{"label_ids":[sys.argv[1]]}}],"edges":[]}}))
PYEOF
)
api_split "$(api "$JA" POST /api/workflows "$BADREF")"
[ "$CODE" = "404" ] && ok "unassignable compartment reference -> 404 (indistinguishable from not-exists)" \
  || bad "heron reference -> $CODE (want 404)"
{ grep -qF "$HERON_KEY" <<<"$B" || grep -qF "$HLABEL" <<<"$B"; } \
  && bad "LEAK: refusal named heron" || ok "refusal carries no compartment name"
NOROW=$(q "SELECT count(*) FROM workflows WHERE name='zz-smoke-w1-heron-w1chk';")
[ "$NOROW" = "0" ] && ok "refused save wrote nothing" || bad "refused save left a row"
# Above-ceiling classification refuses (author ceiling = PROTECTED_B).
api_split "$(api "$JA" POST /api/workflows '{"name":"zz-smoke-w1-aboveceil-w1chk","classification_code":"PROTECTED_C","definition":{"nodes":[],"edges":[]}}')"
[ "$CODE" = "422" ] && ok "above-ceiling workflow classification -> 422" || bad "above-ceiling -> $CODE"
api_split "$(api "$JA" POST /api/workflows '{"name":"zz-smoke-w1-nodeceil-w1chk","definition":{"nodes":[{"id":"n1","type":"classify","label":"x","x":0,"y":0,"config":{"classification_code":"PROTECTED_C"}}],"edges":[]}}')"
[ "$CODE" = "422" ] && ok "above-ceiling NODE classification -> 422" || bad "above-ceiling node cls -> $CODE"
# Scope on a non-scoped node type refuses (definitions stay meaningful).
api_split "$(api "$JA" POST /api/workflows '{"name":"zz-smoke-w1-scopetrig-w1chk","definition":{"nodes":[{"id":"n1","type":"webhook","label":"x","x":0,"y":0,"config":{"classification_code":"PROTECTED_B"}}],"edges":[]}}')"
[ "$CODE" = "422" ] && ok "data scope on a trigger node -> 422 (only scoped types carry it)" || bad "trigger scope -> $CODE"

hdr "5/8 — authoring gate (§6.5): server-enforced 403 without agent.create"
api_split "$(api "$JN" GET /api/workflows)"
[ "$CODE" = "403" ] && ok "non-holder LIST -> 403" || bad "non-holder list -> $CODE"
api_split "$(api "$JN" POST /api/workflows '{"name":"zz-smoke-w1-nope","definition":{"nodes":[],"edges":[]}}')"
[ "$CODE" = "403" ] && ok "non-holder CREATE -> 403 (server-side, not a hidden button)" || bad "non-holder create -> $CODE"
api_split "$(api "$JN" POST "/api/workflows/$WID/deploy")"
[ "$CODE" = "403" ] && ok "non-holder DEPLOY -> 403 (gate before stub)" || bad "non-holder deploy -> $CODE"
NAUTH=$(q "SELECT count(*) FROM audit_log WHERE action='authz.denied'
           AND detail->>'required'='agent.create'
           AND detail->>'path' LIKE '/api/workflows%';")
[ "${NAUTH:-0}" -ge 2 ] && ok "denials audited (authz.denied x${NAUTH} on /api/workflows)" || bad "authz.denied rows missing"

hdr "6/8 — owner-scoping: another agent.create holder sees NOTHING of the author's"
api_split "$(api "$JO" GET /api/workflows)"
[ "$CODE" = "200" ] && ok "OTHER's own list -> 200" || bad "other list -> $CODE"
grep -qF "zz-smoke-w1-compliance" <<<"$B" && bad "LEAK: author's workflow in OTHER's list" \
  || ok "author's workflow absent from OTHER's list"
{ grep -qF "$COMP_KEY" <<<"$B" || grep -qF "$CLABEL" <<<"$B"; } \
  && bad "LEAK: compartment key/label in OTHER's list payload" \
  || ok "no compartment name in OTHER's list payload"
api_split "$(api "$JO" GET "/api/workflows/$WID")"
[ "$CODE" = "404" ] && ok "OTHER GET author's id -> 404 (no-oracle, not 403)" || bad "cross-owner GET -> $CODE (want 404)"
{ grep -qF "$COMP_KEY" <<<"$B" || grep -qF "$CLABEL" <<<"$B"; } \
  && bad "LEAK: 404 body carries the compartment name" || ok "404 body carries nothing"
api_split "$(api "$JO" DELETE "/api/workflows/$WID")"
[ "$CODE" = "404" ] && ok "OTHER DELETE author's id -> 404, nothing deleted" || bad "cross-owner DELETE -> $CODE"
STILL=$(q "SELECT count(*) FROM workflows WHERE id='${WID}';")
[ "$STILL" = "1" ] && ok "author's workflow row intact" || bad "cross-owner delete removed the row"

hdr "7/8 — audit + API delete"
for a in workflow.created workflow.updated workflow.deploy.refused workflow.denied; do
  N=$(q "SELECT count(*) FROM audit_log WHERE action='${a}';")
  [ "${N:-0}" -ge 1 ] && ok "audit: ${a} (${N})" || bad "audit action missing: ${a}"
done
api_split "$(api "$JA" DELETE "/api/workflows/$WID12")"
[ "$CODE" = "200" ] && ok "author deletes own workflow -> 200" || bad "own delete -> $CODE"
NDEL=$(q "SELECT count(*) FROM audit_log WHERE action='workflow.deleted' AND target_id='${WID12}';")
[ "${NDEL:-0}" -ge 1 ] && ok "delete audited (workflow.deleted)" || bad "workflow.deleted audit missing"

# UI gap audit WFL-11 (migration 0022): delete is SOFT, restorable by the
# owner only, and every save leaves a workflow_versions row.
SOFT=$(q "SELECT count(*) FROM workflows WHERE id='${WID12}' AND deleted_at IS NOT NULL;")
[ "$SOFT" = "1" ] && ok "WFL-11: delete kept the row (deleted_at stamped)" || bad "WFL-11: delete removed the row or did not stamp deleted_at"
api_split "$(api "$JA" GET "/api/workflows/$WID12")"
[ "$CODE" = "404" ] && ok "WFL-11: deleted workflow is 404 on the live GET" || bad "WFL-11: deleted workflow GET -> $CODE (want 404)"
api_split "$(api "$JA" GET "/api/workflows/deleted")"
grep -qF "$WID12" <<<"$B" && ok "WFL-11: positive control — owner's Recently deleted lists it" || bad "WFL-11: owner's deleted list missing it"
api_split "$(api "$JO" GET "/api/workflows/deleted")"
grep -qF "$WID12" <<<"$B" && bad "LEAK: author's deleted workflow in OTHER's deleted list" || ok "WFL-11: absent from OTHER's deleted list"
api_split "$(api "$JO" POST "/api/workflows/$WID12/restore")"
[ "$CODE" = "404" ] && ok "WFL-11: OTHER restore -> 404 (no-oracle)" || bad "WFL-11: cross-owner restore -> $CODE"
api_split "$(api "$JA" POST "/api/workflows/$WID12/restore")"
[ "$CODE" = "200" ] && ok "WFL-11: owner restore -> 200" || bad "WFL-11: owner restore -> $CODE"
api_split "$(api "$JA" POST "/api/workflows/$WID12/restore")"
[ "$CODE" = "404" ] && ok "WFL-11: restoring a live workflow -> 404" || bad "WFL-11: live restore -> $CODE"
NVER=$(q "SELECT count(*) FROM workflow_versions WHERE workflow_id='${WID}';")
[ "${NVER:-0}" -ge 1 ] && ok "WFL-11: saves left versions (${NVER})" || bad "WFL-11: no workflow_versions rows"
api_split "$(api "$JO" GET "/api/workflows/$WID/versions")"
[ "$CODE" = "404" ] && ok "WFL-11: OTHER versions list -> 404" || bad "WFL-11: cross-owner versions -> $CODE"
api_split "$(api "$JA" GET "/api/workflows/$WID/versions")"
[ "$CODE" = "200" ] && ok "WFL-11: positive control — owner versions list -> 200" || bad "WFL-11: owner versions -> $CODE"

hdr "8/8 — regression (run separately) + hand UI"
note "additive-only proof: classified_retrieve, /api/query, and C1–C5.1 untouched —"
note "  git diff 90a0279..HEAD -- backend/kuloko_api/retrieval.py backend/kuloko_api/routers/gateway.py"
note "  must be EMPTY; then checkpoint_wp_c1/c2/c2_1(6/6)/c3/c4/c5/c5_1 all green,"
note "  tests/acceptance_phase1.sh + retrieval eval GREEN, UI typecheck + vitest green."
note "HAND UI (Cassie/Alba): open Workflow Builder from the sidebar — palette drag +"
note "click place nodes; connect via right handle; select/configure/delete nodes and"
note "edges; branch labels render dashed gold; Save then reopen from the library and"
note "the graph is intact; Deploy is visibly disabled with 'execution not yet"
note "available'; a non-entitled user has no sidebar entry and the screen refuses."

for j in "$JA" "$JO" "$JN"; do rm -f "$j"; done
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines + hand UI, then commit WP-W1.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
