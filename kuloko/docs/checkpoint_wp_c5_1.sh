#!/usr/bin/env bash
# ============================================================================
# WP-C5.1 checkpoint — management & UX surfacing (§6 of the WP-C5.1 kickoff):
# the post-upload compartment cue (C5.1-α) and agent-member display/edit on
# the groups surface (C5.1-β). NOT leak-gated (C5.1 adds no new visibility),
# but the two no-oracle lines that apply are hard FAILs: the cue must never
# name a compartment the actor could not assign, and the admin surface stays
# groups.manage-gated server-side.
#
# RUN:  bash checkpoint_wp_c5_1.sh     (plain prompt, not after `bash`)
#
# FIXTURES — BOTH setups, same rid (default c51chk):
#   docker exec -i -e SMOKE_RUN_ID=c51chk kuloko-api python - < tests/wpc2_compartment_setup.py
#   docker exec -i -e SMOKE_RUN_ID=c51chk kuloko-api python - < tests/wpc4_agent_setup.py
#   TAGGER  zz-smoke-c2tag-<rid>  documents.compartment + upload; kestrel MEMBER  (§6.1)
#   MANAGER zz-smoke-c2mgr-<rid>  compartments.manage + upload; NOT a member      (§6.2)
#   PLAIN   zz-smoke-c2non-<rid>  upload only, NO documents.compartment           (§6.3/6.4/6.7)
#   GRPMGR  zz-smoke-c4mgr-<rid>  groups.manage (+compartments.manage)            (§6.5/6.6)
#   AGENTS  zz-smoke-c4ag-granted-<rid> (member of zz-smoke-c4aggrp-<rid>),
#           zz-smoke-c4ag-plain-<rid>   (no group)
# Cue uploads are tiny run-scoped .txt docs (zz-smoke-c51-*); the EXIT trap
# purges their vectors, mapping rows, and files, and restores the agent
# group's membership — the standing kestrel fixture is never touched.
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13, A-15): MECHANICAL ONLY.
# A new upload is stored under a minted identity <stem>__<12 hex>.<ext>,
# returned as the response's `filename`; each upload's identity is read back
# (idof) and the DB check and the cleanup purge use it. No assertion changed:
# the §6.3 key pin ['filename', 'ok', 'size'] holds as is (A-15).
#
# WP-AC4a (2026-11-04, brief decision 3; docs/WP-AC4_Labels_Kickoff.md §4.4/4.6).
# MECHANICAL: uploads send the form field `labels` (repeat per id; was
# `compartment`). The tag read and the cleanup use document_labels (the app
# role, which runs the cleanup, lost DELETE on the frozen document_compartments).
# CHANGED ON PURPOSE — the cue shape (lines 1-2):
#   OLD: compartment_cue = {key, label, member}; read as cue["key"], cue["label"].
#   NEW: compartment_cue = {labels:[{key,label}], member}; read as the joined
#        list of keys / labels, which is the one key / label here (one label
#        chosen). `member` now means "holds EVERY label".
#   WHY: an upload may carry several labels (A-12, decision 3). The no-oracle
#        lines (3, 4: no cue, no name on refusals/uncompartmented) are unchanged.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"

RID="${RID:-c51chk}"
TAGGER="${TAGGER:-zz-smoke-c2tag-$RID}"
MANAGER="${MANAGER:-zz-smoke-c2mgr-$RID}"
PLAIN="${PLAIN:-zz-smoke-c2non-$RID}"
GRPMGR="${GRPMGR:-zz-smoke-c4mgr-$RID}"
AG_GRANTED="${AG_GRANTED:-zz-smoke-c4ag-granted-$RID}"
AG_PLAIN="${AG_PLAIN:-zz-smoke-c4ag-plain-$RID}"
AG_GROUP="${AG_GROUP:-zz-smoke-c4aggrp-$RID}"

COMP_KEY="${COMP_KEY:-ia-case-kestrel}"
HERON_KEY="${HERON_KEY:-ia-case-heron}"        # active, tagger NOT a member (no-oracle probe)
DOC_MEM="zz-smoke-c51-cue-member-$RID.txt"
DOC_MGR="zz-smoke-c51-cue-manager-$RID.txt"
DOC_NONE="zz-smoke-c51-cue-none-$RID.txt"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
# upload <jar> <docname> [compartment_uuid] — prints body + code on the last
# line (command substitution is a subshell, so no variable side-channel);
# callers split with up_split.
upload(){ local args=(-sk -b "$1" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$TMPDOC;filename=$2;type=text/plain")
  [ -n "${3:-}" ] && args+=(-F "labels=$3")
  curl "${args[@]}"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
DOC_MEM_ID=""; DOC_MGR_ID=""; DOC_NONE_ID=""
# cue_field <body> <pyexpr over cue (may be None)>
cue_field(){ python3 -c '
import json,sys
try:
    cue=json.loads(sys.stdin.read()).get("compartment_cue")
    print(eval(sys.argv[1],{"cue":cue}))
except Exception: print("ERR")' "$2" <<<"$1"; }

hdr "PRECHECK"
CID=$(q "SELECT id FROM compartments WHERE key='${COMP_KEY}' AND active;")
HID=$(q "SELECT id FROM compartments WHERE key='${HERON_KEY}' AND active;")
CLABEL=$(q "SELECT label FROM compartments WHERE key='${COMP_KEY}';")
GID=$(q "SELECT id FROM groups WHERE name='${AG_GROUP}';")
AID_G=$(q "SELECT id FROM agents WHERE name='${AG_GRANTED}';")
AID_P=$(q "SELECT id FROM agents WHERE name='${AG_PLAIN}';")
for v in CID HID CLABEL GID AID_G AID_P; do
  [ -n "${!v}" ] || bad "$v unresolved — run BOTH fixture setups (header) first"; done
[ "$FAIL" -eq 0 ] || exit 1
note "kestrel id=$CID label='$CLABEL'; heron id=$HID; agent group id=$GID"
TMPDOC=$(mktemp); printf 'WP-C5.1 checkpoint cue fixture (run %s). No case content.\n' "$RID" > "$TMPDOC"

cleanup(){
  # Uploaded cue docs: vectors (purge machinery), mapping/tag rows, files.
  docker exec -i kuloko-api python - <<PYEOF
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
DOCS = ["${DOC_MEM_ID:-$DOC_MEM}", "${DOC_MGR_ID:-$DOC_MGR}", "${DOC_NONE_ID:-$DOC_NONE}"]
async def main():
    import pathlib, time
    # let the pipeline finish moving the tiny files before sweeping
    for _ in range(18):
        pend = [p for d in ("landing", "pending", "pending-code")
                for p in pathlib.Path(f"/mnt/data/shared/rag-files/{d}").glob("zz-smoke-c51-*")]
        if not pend: break
        time.sleep(5)
    removed = {}
    for doc in DOCS:
        names = await resolve_purge_names(doc)
        removed[doc] = await remove_vectors(names)
    async with get_engine().begin() as conn:
        for doc in DOCS:
            await conn.execute(text(
                "DELETE FROM document_labels WHERE document_name = :n"), {"n": doc})  # WP-AC4a (app role: document_compartments is frozen)
            await conn.execute(text(
                "DELETE FROM document_classifications WHERE document_name = :n"), {"n": doc})
    for d in ("landing", "pending", "pending-code", "processed", "failed", "meta"):
        for p in pathlib.Path(f"/mnt/data/shared/rag-files/{d}").glob("zz-smoke-c51-*"):
            p.unlink(missing_ok=True)
    print(f"c5.1 cleanup: {removed}")
asyncio.run(main())
PYEOF
  # Agent group membership back to fixture state (granted agent only).
  q "DELETE FROM agent_group_members WHERE group_id='${GID}';
     INSERT INTO agent_group_members (group_id, agent_id)
     VALUES ('${GID}','${AID_G}') ON CONFLICT DO NOTHING;" >/dev/null
  rm -f "$TMPDOC"
}
trap cleanup EXIT

JT=$(mktemp); echo "Login TAGGER ($TAGGER):"; login "$JT" "$TAGGER"
JM=$(mktemp); echo "Login MANAGER ($MANAGER):"; login "$JM" "$MANAGER"
JP=$(mktemp); echo "Login PLAIN ($PLAIN):"; login "$JP" "$PLAIN"
JG=$(mktemp); echo "Login GRPMGR ($GRPMGR):"; login "$JG" "$GRPMGR"

hdr "1/8 — cue, member case (§6.1): tagger IS a kestrel member"
up_split "$(upload "$JT" "$DOC_MEM" "$CID")"
DOC_MEM_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "member upload+tag -> 200" || bad "member upload -> $UP_CODE"
[ "$(cue_field "$B" '",".join(l["key"] for l in cue["labels"])')" = "$COMP_KEY" ] && ok "cue names the assigned compartment ($COMP_KEY)" \
  || bad "cue key wrong/missing: $(head -c 300 <<<"$B")"
[ "$(cue_field "$B" '",".join(l["label"] for l in cue["labels"])')" = "$CLABEL" ] && ok "cue carries the CURRENT label '$CLABEL' (chip grammar input)" \
  || bad "cue label mismatch (want '$CLABEL')"
[ "$(cue_field "$B" 'cue["member"]')" = "True" ] && ok "member=true — UI will NOT claim the doc is hidden from them" \
  || bad "member flag wrong for a covering member: $(cue_field "$B" 'cue')"
DBTAG=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${DOC_MEM_ID}';")
[ "$DBTAG" = "$CID" ] && ok "tag row written (C2 behaviour unchanged under the cue)" || bad "tag row missing (got '$DBTAG')"

hdr "2/8 — cue, manager-NOT-member case (§6.2 — the C3-finding scenario)"
up_split "$(upload "$JM" "$DOC_MGR" "$CID")"
DOC_MGR_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "manager upload+tag -> 200" || bad "manager upload -> $UP_CODE"
[ "$(cue_field "$B" '",".join(l["key"] for l in cue["labels"])')" = "$COMP_KEY" ] && ok "cue names the compartment the manager assigned" \
  || bad "cue key wrong/missing for manager: $(head -c 300 <<<"$B")"
[ "$(cue_field "$B" 'cue["member"]')" = "False" ] \
  && ok "member=false — drives 'will not appear in your own register' (managing ≠ membership, named where it bites)" \
  || bad "member flag wrong for a non-member manager: $(cue_field "$B" 'cue')"
MGRSET=$(q "SELECT count(*) FROM group_compartments gc
            JOIN group_members gm ON gm.group_id = gc.group_id
            JOIN users u ON u.id = gm.user_id WHERE u.username='${MANAGER}';")
[ "$MGRSET" = "0" ] && ok "manager truly covers nothing (fixture sanity — member=false is the C1 resolver's answer)" \
  || bad "fixture drift: manager has ${MGRSET} compartment grant(s)"

hdr "3/8 — cue, uncompartmented (§6.3): NO cue, response as today (D8)"
up_split "$(upload "$JP" "$DOC_NONE")"
DOC_NONE_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "uncompartmented upload -> 200" || bad "uncompartmented upload -> $UP_CODE"
grep -qF '"compartment_cue"' <<<"$B" && bad "cue key present on an uncompartmented upload (D8 violation)" \
  || ok "no compartment_cue key — decoration branch never taken"
KEYS=$(python3 -c 'import json,sys;print(sorted(json.loads(sys.stdin.read()).keys()))' <<<"$B" 2>/dev/null)
[ "$KEYS" = "['filename', 'ok', 'size']" ] && ok "response keys exactly {filename,ok,size} — the raw pipeline passthrough" \
  || bad "uncompartmented response shape drifted: $KEYS"
grep -qiF 'compartment' <<<"$B" && bad "substring 'compartment' in the uncompartmented response" \
  || ok "no 'compartment' substring anywhere in the body (byte-identical class)"

hdr "4/8 — cue no-oracle (§6.4): refused assignments produce NO cue, NO name"
up_split "$(upload "$JT" "zz-smoke-c51-noattempt-$RID.txt" "$HID")"   # member of kestrel, NOT heron
[ "$UP_CODE" = "404" ] && ok "tagger + unassignable ACTIVE compartment (heron) -> 404 (indistinguishable from not-exists)" \
  || bad "unassignable-compartment upload -> $UP_CODE (want 404)"
{ grep -qF '"compartment_cue"' <<<"$B" || grep -qF "$HERON_KEY" <<<"$B"; } \
  && bad "refusal leaked a cue or the heron key: $(head -c 200 <<<"$B")" \
  || ok "refusal body carries no cue and no compartment name"
up_split "$(upload "$JP" "zz-smoke-c51-noattempt-$RID.txt" "$CID")"   # no documents.compartment at all
[ "$UP_CODE" = "403" ] && ok "non-holder + compartment -> 403 (C2-α unchanged)" || bad "non-holder upload -> $UP_CODE"
grep -qF '"compartment_cue"' <<<"$B" && bad "403 body carried a cue" || ok "no cue on the 403 path either"
NOROW=$(q "SELECT count(*) FROM document_classifications WHERE document_name LIKE 'zz-smoke-c51-noattempt-%';")
[ "$NOROW" = "0" ] && ok "refused uploads created no document rows" || bad "refused upload left ${NOROW} mapping row(s)"

hdr "5/8 — agent-member display (§6.5): GET /api/groups carries agent_members"
LG=$(curl -sk -b "$JG" "$GATE/api/groups")
AGROW=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
g=next((g for g in d.get("groups",[]) if g.get("name")==sys.argv[1]),None)
print(json.dumps(g.get("agent_members")) if g else "NOGROUP")' "$AG_GROUP" <<<"$LG")
grep -qF "\"$AID_G\"" <<<"$AGROW" && grep -qF "$AG_GRANTED" <<<"$AGROW" \
  && ok "agent group lists its agent member {id,name} distinctly from user members" \
  || bad "agent_members wrong for ${AG_GROUP}: $AGROW"
NUSERS=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
g=next((g for g in d.get("groups",[]) if g.get("name")==sys.argv[1]),None)
print(g["member_count"] if g else "NOGROUP")' "$AG_GROUP" <<<"$LG")
[ "$NUSERS" = "0" ] && ok "user member_count untouched (0) — agents are NOT counted as users" \
  || bad "member_count drifted on the agent group: $NUSERS"

hdr "6/8 — agent-member edit (§6.6): add/remove via the members PUT (UI path)"
CODE=$(printf '{"user_ids":[],"agent_ids":["%s","%s"]}' "$AID_G" "$AID_P" \
  | curl -sk -o /dev/null -w '%{http_code}' -b "$JG" -X PUT "$GATE/api/groups/$GID/members" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-)
[ "$CODE" = "200" ] && ok "ADD: PUT agent_ids [granted,plain] -> 200" || bad "add PUT -> $CODE"
N=$(q "SELECT count(*) FROM agent_group_members WHERE group_id='${GID}';")
[ "$N" = "2" ] && ok "agent_group_members now 2" || bad "agent rows after add: $N (want 2)"
CODE=$(printf '{"user_ids":[],"agent_ids":["%s"]}' "$AID_G" \
  | curl -sk -o /dev/null -w '%{http_code}' -b "$JG" -X PUT "$GATE/api/groups/$GID/members" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-)
[ "$CODE" = "200" ] && ok "REMOVE: PUT agent_ids [granted] -> 200" || bad "remove PUT -> $CODE"
LEFT=$(q "SELECT a.name FROM agent_group_members agm JOIN agents a ON a.id=agm.agent_id
          WHERE agm.group_id='${GID}';")
[ "$LEFT" = "$AG_GRANTED" ] && ok "only the granted agent remains (whole-set semantics)" || bad "post-remove membership: '$LEFT'"
CODE=$(printf '{"user_ids":[]}' \
  | curl -sk -o /dev/null -w '%{http_code}' -b "$JG" -X PUT "$GATE/api/groups/$GID/members" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-)
N=$(q "SELECT count(*) FROM agent_group_members WHERE group_id='${GID}';")
[ "$CODE" = "200" ] && [ "$N" = "1" ] && ok "agent_ids ABSENT -> agent memberships untouched (C4 None semantics hold for old callers)" \
  || bad "user-only PUT disturbed agent rows (code=$CODE rows=$N)"
NAUD=$(q "SELECT count(*) FROM audit_log WHERE action='group.members.updated'
          AND target_id='${GID}' AND detail ? 'agent_member_count';")
[ "${NAUD:-0}" -ge 2 ] && ok "add+remove audited with agent_member_count (${NAUD} row(s))" \
  || bad "agent membership audit rows missing (found ${NAUD:-0})"
CODE=$(printf '{"user_ids":[],"agent_ids":["%s"]}' "$AID_P" \
  | curl -sk -o /dev/null -w '%{http_code}' -b "$JP" -X PUT "$GATE/api/groups/$GID/members" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-)
[ "$CODE" = "403" ] && ok "no groups.manage -> PUT 403 server-side (not just a hidden button)" \
  || bad "non-manager agent PUT -> $CODE (want 403)"
LEFT=$(q "SELECT a.name FROM agent_group_members agm JOIN agents a ON a.id=agm.agent_id
          WHERE agm.group_id='${GID}';")
[ "$LEFT" = "$AG_GRANTED" ] && ok "403 wrote nothing" || bad "membership changed on a 403: '$LEFT'"

hdr "7/8 — admin-surface no-oracle (§6.7): non-manager sees NO groups payload"
BODY=$(curl -sk -w '\n%{http_code}' -b "$JP" "$GATE/api/groups")
CODE=$(tail -n1 <<<"$BODY"); BODY=$(sed '$d' <<<"$BODY")
[ "$CODE" = "403" ] && ok "GET /api/groups without groups.manage -> 403" || bad "non-manager GET /api/groups -> $CODE"
{ grep -qF "$AG_GROUP" <<<"$BODY" || grep -qF "$AG_GRANTED" <<<"$BODY"; } \
  && bad "refusal body leaked a group/agent name" || ok "no group or agent name in the refusal"

hdr "8/8 — regression (run separately) + hand UI"
note "bash docs/checkpoint_wp_c1/c2/c2_1/c3/c4/c5.sh -> all green (c2_1 must be 6/6)"
note "tests/acceptance_phase1.sh + retrieval eval -> GREEN, C1 leak gate armed"
note "HAND UI (Cassie/Alba): manager opens Groups -> agent members render with the"
note "'agent' chip and add/remove works; uploader tagging on upload sees the cue"
note "with accurate member/not-member wording; an uncompartmented upload shows the"
note "plain done row exactly as before; a non-entitled viewer sees no admin surface."

for j in "$JT" "$JM" "$JP" "$JG"; do rm -f "$j"; done
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines + hand UI, then commit WP-C5.1.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
