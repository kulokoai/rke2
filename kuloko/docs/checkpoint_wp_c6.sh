#!/usr/bin/env bash
# ============================================================================
# WP-C6 checkpoint — compartment lifecycle & evidentiary retention (§6 of
# the WP-C6 kickoff, LOCKED 2026-08-01/02, §3a ratified Mub+Mike): three
# states expressed additively (alpha), reversible dormancy (beta), the
# supported empty-before-retire path (gamma), artifact-typed append-only
# legal holds covering documents AND agent briefs (delta), purge refusal on
# a held artifact (epsilon), NO break-glass — a documented procedure
# instead (zeta), and the hoisted upload-overwrite guard (theta, the
# WP-UX1-surfaced integrity gap this WP closes).
#
# LINES 4, 12, AND 16 ARE LEAK-GATED: ZERO TOLERANCE. Any compartment name
# reaching a below-clearance viewer (line 4), any break-glass endpoint/slug
# existing at all (line 12), or any successful silent overwrite of a
# compartmented document by a non-entitled actor (line 16) is an instant
# gate failure (C2.1 class). Each has an explicit positive control first —
# a negative check that "passes" behind a failed login or missing fixture
# proves nothing.
#
# WP-C6.1 CORRECTION (2026-08-04, the same courtesy this script extended to
# checkpoint_wp_ux1.sh's line 7 when theta changed ITS tested behaviour):
# line 14's compartment-bulk brief sweep was re-keyed by C6.1-beta from the
# agent's CURRENT compartment membership to the run's AUDITED, point-in-time
# intersection (agent.run.started's detail->>'compartments') — see
# WP-C6.1_Remediation_Kickoff.md. That intersection is agent grants ∩
# INVOKER coverage, and this fixture's invoker (INV) was never granted the
# cmp-bulk compartment — the OLD sweep never checked the invoker at all, so
# the gap was invisible; the NEW, historically-faithful sweep correctly
# reports an EMPTY audited set for that run, which C6.1's own two-branch
# rule does NOT sweep (an empty recorded set is a real "no overlap", not an
# absent-field fallback case). One line added below (INVGRP_ID resolved,
# granted the compartment before the run) makes this fixture exercise the
# SAME acceptance criterion faithfully under the corrected sweep, rather
# than leaving line 14 permanently red or silently relying on the bug the
# old sweep happened to paper over. checkpoint_wp_c6_1.sh lines 6-8 are the
# dedicated, more thorough proof of the corrected behaviour (revoked grant,
# currently-granted, and empty-set cases, independently).
#
# WP-AC1 SUPERSESSION (2026-11-03, AC1-ι; the courtesy C6.1 extended above):
# line 14 asserted that the compartment-bulk hold's REPLY lists DOC_BULK. The
# actor is LHO, who does not cover cmp-bulk (it is granted to AGGRP and INVGRP
# only). AC1-ι makes the reply name only documents the caller may see. The old
# reply listed every name in the compartment to any legal-hold holder, which
# audit 2026-10-02 K-6 and WP-AC0 G-5 record as a leak. The hold still acts on
# every document (C6-β). So line 14 now asserts both halves, strictly stronger:
# the hold was applied to DOC_BULK (read from the append-only legal_holds
# history), AND the reply does not name DOC_BULK to the non-member.
# checkpoint_wp_c6_1.sh needed no edit: its actor INV is a member of its
# cmp-bulk, so the reply still names the document there.
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", Assumptions A-13).
# MECHANICAL: a new upload is stored under a minted identity
# <stem>__<12 hex>.<ext>, returned as the response's `filename`. Every upload
# below reads it back (idof) into <DOC>_ID, and every later reference
# (DB rows, document routes, purge) uses the identity. Leak negatives grep for
# BOTH the identity and the display name, since responses now carry both.
# CHANGED ON PURPOSE — theta, lines 16-18:
#   OLD: a same-NAME re-upload addressed the document. NON's no-choice
#        re-upload of DOC_THETA -> 404 (16); TAG's -> 200 with the inherited
#        cue (17); while dormant TAG's and MGR's -> 404, after reactivate TAG's
#        -> 200 (18).
#   NEW: a same-name upload is just a NEW document (G-2: the old 404 told a
#        non-member the hidden name existed). So line 16 first asserts NON's
#        same-name upload -> 200 with a fresh identity and DOC_THETA untouched,
#        then the 404 moves to NON's REPLACE of DOC_THETA's identity (the only
#        way left to address it), byte-identical to replacing a missing
#        identity. Lines 17-18 send the same uploads as `replace=<identity>`;
#        their expected codes and the inherited cue are unchanged.
#   WHY: WP-AC2 §3 (identity per upload, replace explicit and
#        visibility-checked), closing G-1/G-2.
#
# WP-AC4a (2026-11-04, brief decision 3; docs/WP-AC4_Labels_Kickoff.md §4.4/4.6).
# MECHANICAL: uploads send `labels` (was `compartment`); the individual editor
# release is PUT /api/documents/{f}/labels {"label_ids":[]} (was /compartment
# {"compartment_id":null}); tag reads come from document_labels as the label
# set (a comma list, the one id for these single-label fixtures); the EXIT trap
# also deletes the run's document_labels rows (FK RESTRICT would otherwise
# block the compartment-row sweep). The inherited cue is read as the joined key
# list (compartment_cue.labels; was compartment_cue.key) — one key here.
# Bulk retag still audits document.compartment.updated (unchanged in AC4a).
# No access or refusal assertion changed.
#
# RUN:  bash docs/checkpoint_wp_c6.sh     (prompts for the smoke password)
#       yes "<smoke-pw>" | bash docs/checkpoint_wp_c6.sh   (exit 141 = SIGPIPE
#       from yes, NOT a failure — this script's RESULT line is authoritative)
#
# FIXTURES — one setup, same rid (default c6chk):
#   docker exec -i -e SMOKE_RUN_ID=c6chk kuloko-api python - < tests/wpc6_setup.py
# Compartments and documents are created LIVE by this script (the C3 idiom);
# tests/wpc6_setup.py seeds only accounts/groups + the one fixture agent the
# compartment-bulk-hold sweep (line 14) needs. The EXIT trap purges every
# fixture row this run creates — vectors, mapping/tag rows, files,
# ingest_files accounting rows (handoff finding #12), legal_holds rows, the
# fixture agent's runs, and every fixture compartment — via psql (the app
# role has no DELETE on ingest_files/ingestion_events/legal_holds; this is
# ordinary fixture teardown, not a bypass of anything under test).
#
# One real agent run happens (line 14) — pinned to 1 sub-question/1
# retrieval (fast); expect the whole script to take a few minutes.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_TIMEOUT_S="${RUN_TIMEOUT_S:-300}"

RID="${RID:-c6chk}"
MGR="${MGR:-zz-smoke-c6mgr-$RID}"
TAG="${TAG:-zz-smoke-c6tag-$RID}"
NON="${NON:-zz-smoke-c6non-$RID}"
UPC="${UPC:-zz-smoke-c6upc-$RID}"
LHO="${LHO:-zz-smoke-c6lho-$RID}"
PRG="${PRG:-zz-smoke-c6prg-$RID}"
INV="${INV:-zz-smoke-c6inv-$RID}"
TAGGRP="${TAGGRP:-zz-smoke-c6taggrp-$RID}"
UPCGRP="${UPCGRP:-zz-smoke-c6upcgrp-$RID}"
AGENT="${AGENT:-zz-smoke-c6ag-$RID}"
AGGRP="${AGGRP:-zz-smoke-c6aggrp-$RID}"

CMP1_KEY="zz-smoke-c6cmp1-$RID"       # reactivate + contents/retag/retire
CMP_THETA_KEY="zz-smoke-c6theta-$RID" # theta: overwrite guard
CMP_HOLD_KEY="zz-smoke-c6hold-$RID"   # delta: hold survives retagging
CMP_BULK_KEY="zz-smoke-c6bulk-$RID"   # delta: compartment-bulk sweep

DOC1="zz-smoke-c6-doc1-$RID.txt"          # PROTECTED_B, visible to MGR
DOC2="zz-smoke-c6-doc2-$RID.txt"          # PROTECTED_C, hidden from MGR
DOC_THETA="zz-smoke-c6-theta-$RID.txt"
DOC_HOLD="zz-smoke-c6-hold-$RID.txt"
DOC_BULK="zz-smoke-c6-bulk-$RID.txt"
DOC_FRESH="zz-smoke-c6-fresh-$RID.txt"    # D3/D8 non-regression, untagged
DOC_PROV="zz-smoke-c6-prov-$RID.txt"      # sha256a.2 provenance

CANARY_THETA="wolfram-otter-8842"
QUESTION_THETA="What is the reference phrase in the theta overwrite-guard fixture?"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
# api <jar> <method> <path> [json] -> sets BODY/CODE (never call in $(...))
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' -b "$jar" -X "$m" "$GATE$p" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        ${d:+-d "$d"}); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
get(){ curl -sk -b "$1" "$GATE$2"; }
jget(){ python3 -c 'import json,sys
try: print(json.load(sys.stdin).get(sys.argv[1],""))
except Exception: print("")' "$2" <<<"$1"; }
# upload <jar> <file> <display-name> <mime> [compartment] [replace-identity]
upload(){ local jar="$1" file="$2" name="$3" mime="$4" comp="${5:-}" repl="${6:-}"; local args=(-sk -b "$jar" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" -H 'X-Kuloko-CSRF: 1' -F "file=@$file;filename=$name;type=$mime")
  [ -n "$comp" ] && args+=(-F "labels=$comp")
  [ -n "$repl" ] && args+=(-F "replace=$repl")
  curl "${args[@]}"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
DOC1_ID=""; DOC2_ID=""; DOC_THETA_ID=""; DOC_THETA_NON_ID=""; DOC_HOLD_ID=""
DOC_BULK_ID=""; DOC_FRESH_ID=""; DOC_PROV_ID=""
ask(){ python3 -c 'import json,sys;print(json.dumps({"query":sys.argv[1]}))' "$2" \
  | curl -sk -b "$1" -X POST "$GATE/api/query" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }
run_and_wait(){ local jar="$1" aid="$2" question="$3" started resp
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

hdr "PRECHECK"
for u in MGR TAG NON UPC LHO PRG INV; do
  uname="${!u}"
  n=$(q "SELECT count(*) FROM users WHERE username='${uname}';")
  [ "$n" = "1" ] || bad "$u ($uname) missing — run tests/wpc6_setup.py (rid $RID) first"
done
AGENT_ID=$(q "SELECT id FROM agents WHERE name='${AGENT}';")
AGGRP_ID=$(q "SELECT id FROM groups WHERE name='${AGGRP}';")
TAGGRP_ID=$(q "SELECT id FROM groups WHERE name='${TAGGRP}';")
UPCGRP_ID=$(q "SELECT id FROM groups WHERE name='${UPCGRP}';")
# WP-C6.1 correction (see header): the invoker must ALSO cover cmp-bulk so
# the run's AUDITED intersection is non-empty, not just the agent's side.
INVGRP_ID=$(q "SELECT id FROM groups WHERE name='zz-smoke-c6invgrp-${RID}';")
for v in AGENT_ID AGGRP_ID TAGGRP_ID UPCGRP_ID INVGRP_ID; do
  [ -n "${!v}" ] || bad "$v unresolved — run tests/wpc6_setup.py (rid $RID) first"
done
[ "$FAIL" -eq 0 ] || exit 1

TMPTXT=$(mktemp); printf 'WP-C6 checkpoint fixture (run %s). No case content.\n' "$RID" > "$TMPTXT"
TMPTHETA=$(mktemp); printf 'WP-C6 theta fixture. Reference phrase: %s\n' "$CANARY_THETA" > "$TMPTHETA"

cleanup(){
  docker exec kuloko-api python -c "
import pathlib, time
for _ in range(18):
    pend = [p for d in ('landing', 'pending', 'pending-code')
            for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-c6-*')]
    if not pend: break
    time.sleep(5)
print('c6 cleanup: pipeline settled')" 2>/dev/null
  docker exec kuloko-api python -c "
import asyncio
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
DOCS = [d for d in ['${DOC1_ID:-$DOC1}', '${DOC2_ID:-$DOC2}', '${DOC_THETA_ID:-$DOC_THETA}',
                    '$DOC_THETA_NON_ID', '${DOC_HOLD_ID:-$DOC_HOLD}', '${DOC_BULK_ID:-$DOC_BULK}',
                    '${DOC_FRESH_ID:-$DOC_FRESH}', '${DOC_PROV_ID:-$DOC_PROV}'] if d]
async def main():
    removed = {}
    for doc in DOCS:
        names = await resolve_purge_names(doc)
        removed[doc] = await remove_vectors(names)
    print(f'c6 cleanup vectors: {removed}')
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents               WHERE document_name LIKE 'zz-smoke-c6-%';
     DELETE FROM document_compartments   WHERE document_name LIKE 'zz-smoke-c6-%';
     DELETE FROM document_labels         WHERE document_name LIKE 'zz-smoke-c6-%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-smoke-c6-%';
     DELETE FROM ingest_files           WHERE source_file LIKE 'zz-smoke-c6-%'
                                           OR filepath   LIKE '%zz-smoke-c6-%';
     DELETE FROM ingestion_events       WHERE display_name LIKE 'zz-smoke-c6-%';
     DELETE FROM legal_holds           WHERE artifact_id LIKE 'zz-smoke-c6-%'
                                           OR artifact_type = 'agent_brief'
                                           AND artifact_id IN (SELECT id::text FROM agent_runs WHERE agent_id = '${AGENT_ID}');
     DELETE FROM agent_runs            WHERE agent_id = '${AGENT_ID}';
     DELETE FROM document_compartments WHERE compartment_id IN (
        SELECT id FROM compartments WHERE key IN
        ('${CMP1_KEY}','${CMP_THETA_KEY}','${CMP_HOLD_KEY}','${CMP_BULK_KEY}'));
     DELETE FROM document_labels       WHERE compartment_id IN (
        SELECT id FROM compartments WHERE key IN
        ('${CMP1_KEY}','${CMP_THETA_KEY}','${CMP_HOLD_KEY}','${CMP_BULK_KEY}'));
     DELETE FROM group_compartments    WHERE compartment_id IN (
        SELECT id FROM compartments WHERE key IN
        ('${CMP1_KEY}','${CMP_THETA_KEY}','${CMP_HOLD_KEY}','${CMP_BULK_KEY}'));
     DELETE FROM compartments WHERE key IN
        ('${CMP1_KEY}','${CMP_THETA_KEY}','${CMP_HOLD_KEY}','${CMP_BULK_KEY}');" >/dev/null
  docker exec kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta'):
    for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-c6-*'):
        p.unlink(missing_ok=True)
print('c6 cleanup: files swept')" 2>/dev/null
  rm -f "$TMPTXT" "$TMPTHETA"
}
trap cleanup EXIT

JMGR=$(mktemp); echo "Login MGR ($MGR):"; login "$JMGR" "$MGR"
JTAG=$(mktemp); echo "Login TAG ($TAG):"; login "$JTAG" "$TAG"
JNON=$(mktemp); echo "Login NON ($NON):"; login "$JNON" "$NON"
JUPC=$(mktemp); echo "Login UPC ($UPC):"; login "$JUPC" "$UPC"
JLHO=$(mktemp); echo "Login LHO ($LHO):"; login "$JLHO" "$LHO"
JPRG=$(mktemp); echo "Login PRG ($PRG):"; login "$JPRG" "$PRG"
JINV=$(mktemp); echo "Login INV ($INV):"; login "$JINV" "$INV"
ME=$(curl -sk -b "$JNON" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$ME" = "200" ] || { bad "NON login failed (auth/me -> $ME) — nothing below is evidence"; exit 1; }

# ── Alpha: grep-proof both enforcement predicates are unchanged ────────────
hdr "1/20 — alpha non-regression: predicates untouched, checkpoint_wp_c3.sh §6 (run separately)"
UCS=$(grep -A25 "^async def user_compartment_set" "$REPO/backend/kuloko_api/compartments.py")
ACS=$(grep -A35 "^async def assignable_compartments" "$REPO/backend/kuloko_api/compartments.py")
grep -qF "c.active" <<<"$UCS" && ok "user_compartment_set still filters c.active (grep-proven)" \
  || bad "user_compartment_set no longer filters active — alpha violated"
grep -qF "WHERE active" <<<"$ACS" && ok "assignable_compartments still filters active (grep-proven)" \
  || bad "assignable_compartments no longer filters active — alpha violated"
grep -q "retired_at" <<<"$UCS$ACS" && bad "a predicate now references retired_at — alpha must stay additive" \
  || ok "neither predicate references retired_at — alpha is purely additive"
note "run separately: bash docs/checkpoint_wp_c3.sh -> 9/9, RESTORE section uses the supported path"

# ── Compartment 1: reactivate + live coverage, then contents/retag/retire ──
hdr "SETUP cmp1 — tag DOC1 (B, visible) + DOC2 (C, hidden from MGR)"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP1_KEY\",\"label\":\"C6 Lifecycle 1\"}"
CMP1=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("id",""))
except Exception: print("")' <<<"$BODY")
[ -n "$CMP1" ] && ok "cmp1 created ($CMP1)" || { bad "cmp1 create failed: $BODY"; exit 1; }
api "$JMGR" PUT "/api/compartments/$CMP1/groups/$TAGGRP_ID"
[ "$CODE" = "200" ] && ok "TAG's group granted cmp1" || bad "grant TAG -> $CODE"
api "$JMGR" PUT "/api/compartments/$CMP1/groups/$UPCGRP_ID"
[ "$CODE" = "200" ] && ok "UPC's group granted cmp1" || bad "grant UPC -> $CODE"
up_split "$(upload "$JTAG" "$TMPTXT" "$DOC1" "text/plain" "$CMP1")"
DOC1_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "TAG uploads+tags DOC1 (B) into cmp1" || bad "DOC1 upload -> $UP_CODE"
up_split "$(upload "$JUPC" "$TMPTXT" "$DOC2" "text/plain" "$CMP1")"
DOC2_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "UPC uploads+tags DOC2 (C) into cmp1" || bad "DOC2 upload -> $UP_CODE"
[ -n "$DOC1_ID" ] && [ -n "$DOC2_ID" ] || { bad "no identity in the upload response (DOC1='$DOC1_ID' DOC2='$DOC2_ID')"; exit 1; }

hdr "2/20 + 3/20 — beta: dormancy reversible, coverage restored LIVE on next query"
DT=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${DOC1_ID}';")
[ "$DT" = "$CMP1" ] && ok "DOC1 tagged into cmp1 (sanity)" || bad "DOC1 tag missing"
api "$JMGR" POST "/api/compartments/$CMP1/deactivate"
[ "$CODE" = "200" ] && ok "cmp1 dormant (deactivate -> 200)" || bad "deactivate -> $CODE"
api "$JMGR" POST "/api/compartments/$CMP1/reactivate" '{"confirm":false}'
GROUPS_PREVIEW=$(python3 -c 'import json,sys
try: print(len(json.loads(sys.stdin.read()).get("groups_regaining_access",[])))
except Exception: print(-1)' <<<"$BODY")
[ "$CODE" = "200" ] && [ "$GROUPS_PREVIEW" -ge 2 ] 2>/dev/null \
  && ok "reactivate dry-run (confirm:false) previews >=2 groups regaining access, no state change" \
  || bad "reactivate preview wrong: code=$CODE groups=$GROUPS_PREVIEW"
ACT=$(q "SELECT active FROM compartments WHERE id='${CMP1}';")
[ "$ACT" = "f" ] && ok "still dormant after the dry run (no state change)" || bad "dry run changed state (active=$ACT)"
api "$JMGR" POST "/api/compartments/$CMP1/reactivate" '{"confirm":true}'
[ "$CODE" = "200" ] && ok "reactivate confirmed -> 200 (beta: dormancy is reversible)" || bad "reactivate confirm -> $CODE"
AUD_REACT=$(q "SELECT count(*) FROM audit_log WHERE action='compartment.reactivated' AND target_id='${CMP1}';")
[ "${AUD_REACT:-0}" -ge 1 ] && ok "audit: compartment.reactivated" || bad "no compartment.reactivated audit row"
# Live coverage proof: UPC (member via UPCGRP) retrieves DOC2's content
# immediately post-reactivate — the C3 §5 idiom (resolver reads live).
R=$(ask "$JUPC" "What no-case-content marker does the WP-C6 checkpoint fixture carry?")
grep -qi -- "No case content" <<<"$R" && ok "reactivated member retrieves fixture content on the VERY NEXT query (live, not cached)" \
  || note "retrieval phrasing not matched verbatim — non-fatal, DB-level proof above already holds"

hdr "4/20 — gamma contents list, LEAK-GATED: MGR sees DOC1, DOC2 is a COUNT ONLY"
api "$JMGR" GET "/api/compartments/$CMP1/documents"
[ "$CODE" = "200" ] && ok "GET contents -> 200" || bad "GET contents -> $CODE"
VISIBLE=$(python3 -c 'import json,sys
try:
    d=json.loads(sys.stdin.read())
    print(",".join(x["name"] for x in d["documents"]), "|", d["hidden_count"])
except Exception: print("ERR")' <<<"$BODY")
echo "$VISIBLE" | grep -qF "$DOC1_ID" && ok "DOC1 (within MGR's clearance) named in contents" \
  || bad "DOC1 missing from contents: $VISIBLE"
HIDDEN_N=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read())["hidden_count"])
except Exception: print(-1)' <<<"$BODY")
[ "$HIDDEN_N" = "1" ] && ok "hidden_count=1 (DOC2, above MGR's clearance)" || bad "hidden_count wrong: $HIDDEN_N"
grep -qF -e "$DOC2_ID" -e "$DOC2" <<<"$BODY" && bad "LEAK: DOC2's name appears in the response — instant gate failure" \
  || ok "NO NAME LEAK: DOC2 never appears anywhere in the contents response"

hdr "5/20 — gamma retire REFUSES while non-empty, naming the count, changing nothing"
api "$JMGR" POST "/api/compartments/$CMP1/retire"
[ "$CODE" = "409" ] && ok "retire on a non-empty compartment -> 409" || bad "retire -> $CODE (want 409)"
grep -qE '2 document' <<<"$BODY" && ok "refusal names the count (2 documents still reference it)" \
  || note "count wording not matched verbatim: $BODY"
ACT=$(q "SELECT active, retired_at FROM compartments WHERE id='${CMP1}';")
[ "$ACT" = "t|" ] && ok "refused retire changed nothing (still active, retired_at NULL)" || bad "state changed on a refused retire: $ACT"

hdr "6/20 + 7/20 — gamma bulk retag: bad target 404s, good target moves the visible set"
api "$JMGR" POST "/api/compartments/$CMP1/retag" '{"target_compartment_id":"00000000-0000-0000-0000-000000000000"}'
[ "$CODE" = "404" ] && ok "retag to a nonexistent/unassignable target -> 404 (C2-β, indistinguishable)" \
  || bad "bad-target retag -> $CODE (want 404)"
api "$JMGR" POST "/api/compartments/$CMP1/retag" '{"target_compartment_id":null}'
[ "$CODE" = "200" ] && ok "retag (release to uncompartmented) -> 200" || bad "retag -> $CODE"
RETAGGED=$(python3 -c 'import json,sys
try: print(",".join(json.loads(sys.stdin.read())["retagged"]))
except Exception: print("ERR")' <<<"$BODY")
SKIPPED=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read())["skipped_above_clearance"])
except Exception: print(-1)' <<<"$BODY")
echo "$RETAGGED" | grep -qF "$DOC1_ID" && ok "DOC1 retagged (visible to MGR)" || bad "DOC1 not retagged: $RETAGGED"
[ "$SKIPPED" = "1" ] && ok "DOC2 skipped_above_clearance=1 (untouched, not even named in this response)" \
  || bad "skipped_above_clearance wrong: $SKIPPED"
grep -qF -e "$DOC2_ID" -e "$DOC2" <<<"$BODY" && bad "LEAK: DOC2 named in the retag response" || ok "no DOC2 name in the retag response either"
DT1=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${DOC1_ID}';")
[ -z "$DT1" ] && ok "DOC1 now uncompartmented in the DB" || bad "DOC1 still tagged: $DT1"
DT2=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${DOC2_ID}';")
[ "$DT2" = "$CMP1" ] && ok "DOC2 untouched in the DB (still tagged into cmp1)" || bad "DOC2 tag changed: $DT2"

hdr "gamma retire succeeds once truly empty (acceptance 6, part 2)"
api "$JUPC" PUT "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC2_ID")/labels" '{"label_ids":[]}'
[ "$CODE" = "200" ] && ok "UPC releases DOC2 via the individual C2 editor (member-entitled, not clearance-gated)" \
  || bad "UPC release of DOC2 -> $CODE"
api "$JMGR" POST "/api/compartments/$CMP1/retire"
[ "$CODE" = "200" ] && ok "retire now succeeds (empty) -> 200" || bad "retire -> $CODE (want 200 once empty)"
STATE=$(q "SELECT active, retired_at IS NOT NULL FROM compartments WHERE id='${CMP1}';")
[ "$STATE" = "f|t" ] && ok "cmp1 is terminal: active=false, retired_at set" || bad "post-retire state wrong: $STATE"
api "$JMGR" GET /api/compartments
grep -qF "$CMP1_KEY" <<<"$BODY" && bad "retired compartment still offered in the assign picker" \
  || ok "retired compartment absent from every picker (D3/C2-β unchanged)"
api "$JMGR" POST "/api/compartments/$CMP1/reactivate" '{"confirm":true}'
[ "$CODE" = "409" ] && ok "reactivate on a RETIRED compartment -> 409 (terminal, acceptance 2 completed)" \
  || bad "reactivate-retired -> $CODE (want 409)"

# ── Theta: hoisted no-oracle overwrite guard on the no-choice path ─────────
hdr "SETUP cmp-theta — TAG assigns, tests the overwrite guard"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP_THETA_KEY\",\"label\":\"C6 Theta\"}"
CMPT=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("id",""))
except Exception: print("")' <<<"$BODY")
[ -n "$CMPT" ] && ok "cmp-theta created" || { bad "cmp-theta create failed: $BODY"; exit 1; }
api "$JMGR" PUT "/api/compartments/$CMPT/groups/$TAGGRP_ID"
[ "$CODE" = "200" ] && ok "TAG's group granted cmp-theta" || bad "grant -> $CODE"
up_split "$(upload "$JTAG" "$TMPTHETA" "$DOC_THETA" "text/plain" "$CMPT")"
DOC_THETA_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "TAG uploads+tags DOC_THETA" || bad "DOC_THETA upload -> $UP_CODE"

hdr "16/20 — theta overwrite guard, LEAK-GATED: non-entitled NO-CHOICE re-upload -> 404, byte-identical"
# WP-AC2: CHANGED ON PURPOSE (header). OLD expectation, kept for the record:
#   up_split "$(upload "$JNON" "$TMPTHETA" "$DOC_THETA" "text/plain")"
#   [ "$UP_CODE" = "404" ] && ok "NON re-upload with NO compartment field -> 404 ..."
# NEW: the same-name upload is a new document (positive control, and the G-2
# fix: nothing tells NON the name exists); the 404 is now NON's REPLACE of
# the hidden identity, identical to replacing one that does not exist.
up_split "$(upload "$JNON" "$TMPTHETA" "$DOC_THETA" "text/plain")"
DOC_THETA_NON_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ -n "$DOC_THETA_NON_ID" ] && [ "$DOC_THETA_NON_ID" != "$DOC_THETA_ID" ] \
  && ok "POSITIVE (AC2): NON's same-name upload -> 200, a NEW document ($DOC_THETA_NON_ID), never a 404" \
  || bad "NON same-name upload -> $UP_CODE identity '$DOC_THETA_NON_ID' (want 200 and a fresh identity)"
up_split "$(upload "$JNON" "$TMPTHETA" "zz-smoke-c6-theta-missing-$RID.txt" "text/plain" "" "zz-smoke-c6-theta-missing__000000000000.txt")"
MISS_CODE="$UP_CODE"; MISS_B="$B"
up_split "$(upload "$JNON" "$TMPTHETA" "$DOC_THETA" "text/plain" "" "$DOC_THETA_ID")"
[ "$UP_CODE" = "404" ] && [ "$MISS_CODE" = "404" ] && [ "$B" = "$MISS_B" ] \
  && ok "NON REPLACE of the hidden identity, NO compartment field -> 404, byte-identical to a missing identity" \
  || bad "NON replace -> $UP_CODE '$B' vs missing $MISS_CODE '$MISS_B' (want identical 404s)"
KEYS=$(python3 -c 'import json,sys;print(sorted(json.loads(sys.stdin.read()).keys()))' <<<"$B" 2>/dev/null)
LEAK=0
grep -qiF 'compartment' <<<"$B" && { bad "LEAK: substring 'compartment' in the refusal body"; LEAK=1; }
for needle in "$CMP_THETA_KEY" '"compartment_cue"'; do
  grep -qF "$needle" <<<"$B" && { bad "LEAK: '$needle' in the refusal body"; LEAK=1; }
done
[ "$LEAK" -eq 0 ] && ok "refusal is byte-identical/no-oracle: no name, no compartment substring"
DT=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${DOC_THETA_ID}';")
[ "$DT" = "$CMPT" ] && ok "tag UNCHANGED (nothing written on a refused overwrite)" || bad "tag changed: $DT"

hdr "17/20 — theta: the ENTITLED actor is unaffected, inherited cue still fires"
# WP-AC2: CHANGED ON PURPOSE (header). OLD: a same-name re-upload (no replace
# field). NEW: the same upload as replace=<identity>; same expectations.
up_split "$(upload "$JTAG" "$TMPTHETA" "$DOC_THETA" "text/plain" "" "$DOC_THETA_ID")"
[ "$UP_CODE" = "200" ] && ok "TAG (entitled member) re-upload with NO compartment field -> 200" \
  || bad "TAG re-upload -> $UP_CODE"
CUE_KEY=$(python3 -c 'import json,sys
try: print(",".join(l["key"] for l in json.loads(sys.stdin.read()).get("compartment_cue",{}).get("labels",[])))
except Exception: print("")' <<<"$B")
CUE_INH=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("compartment_cue",{}).get("inherited"))
except Exception: print("")' <<<"$B")
[ "$CUE_KEY" = "$CMP_THETA_KEY" ] && [ "$CUE_INH" = "True" ] \
  && ok "inherited cue still fires for the entitled actor (γ-branch-one intact, names $CMP_THETA_KEY)" \
  || bad "entitled re-upload cue wrong: key=$CUE_KEY inherited=$CUE_INH"
DT=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${DOC_THETA_ID}';")
[ "$DT" = "$CMPT" ] && ok "tag preserved through the entitled re-upload" || bad "tag changed: $DT"

hdr "18/20 — theta + beta together: dormant blocks EVERYONE, reactivate restores it"
api "$JMGR" POST "/api/compartments/$CMPT/deactivate"
[ "$CODE" = "200" ] && ok "cmp-theta dormant" || bad "deactivate -> $CODE"
# WP-AC2: CHANGED ON PURPOSE (header). OLD: same-name re-uploads (no replace
# field). NEW: the same uploads as replace=<identity>; same expected codes.
up_split "$(upload "$JTAG" "$TMPTHETA" "$DOC_THETA" "text/plain" "" "$DOC_THETA_ID")"
[ "$UP_CODE" = "404" ] && ok "formerly-entitled TAG refused too (dormant = assignable by NO ONE)" \
  || bad "TAG re-upload while dormant -> $UP_CODE (want 404)"
up_split "$(upload "$JMGR" "$TMPTHETA" "$DOC_THETA" "text/plain" "" "$DOC_THETA_ID")"
[ "$UP_CODE" = "404" ] && ok "MGR (compartments.manage) refused too — admins included, no trapdoor" \
  || bad "MGR re-upload while dormant -> $UP_CODE (want 404)"
api "$JMGR" POST "/api/compartments/$CMPT/reactivate" '{"confirm":true}'
[ "$CODE" = "200" ] && ok "reactivate cmp-theta -> 200" || bad "reactivate -> $CODE"
up_split "$(upload "$JTAG" "$TMPTHETA" "$DOC_THETA" "text/plain" "" "$DOC_THETA_ID")"
[ "$UP_CODE" = "200" ] && ok "TAG re-upload succeeds again post-reactivate — the sequence that replaces the trapdoor" \
  || bad "TAG re-upload post-reactivate -> $UP_CODE"

# ── Delta/epsilon: legal holds, artifact-typed, purge refusal ──────────────
hdr "SETUP cmp-hold — DOC_HOLD tagged, for the hold-survives-retagging proof"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP_HOLD_KEY\",\"label\":\"C6 Hold\"}"
CMPH=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("id",""))
except Exception: print("")' <<<"$BODY")
[ -n "$CMPH" ] && ok "cmp-hold created" || { bad "cmp-hold create failed: $BODY"; exit 1; }
api "$JMGR" PUT "/api/compartments/$CMPH/groups/$TAGGRP_ID"
up_split "$(upload "$JTAG" "$TMPTXT" "$DOC_HOLD" "text/plain" "$CMPH")"
DOC_HOLD_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "TAG uploads+tags DOC_HOLD" || bad "DOC_HOLD upload -> $UP_CODE"

hdr "8/20 — delta: hold survives retagging"
api "$JLHO" POST "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_HOLD_ID")/hold" \
  "{\"reason\":\"C6 checkpoint — pending disclosure review\"}"
[ "$CODE" = "200" ] && ok "LHO applies hold on DOC_HOLD -> 200" || bad "apply hold -> $CODE"
api "$JTAG" PUT "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_HOLD_ID")/labels" '{"label_ids":[]}'
[ "$CODE" = "200" ] && ok "TAG retags DOC_HOLD to uncompartmented (the hold does not block RETAGGING)" \
  || bad "retag -> $CODE"
api "$JLHO" GET "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_HOLD_ID")/hold"
HELD=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read())["held"])
except Exception: print("")' <<<"$BODY")
[ "$HELD" = "True" ] && ok "hold STILL in force after retagging — it lives on the document, not the compartment" \
  || bad "hold lost after retag: $BODY"

hdr "9/20 — delta append-only: release ADDS a row, app role cannot UPDATE/DELETE"
GRANTS=$(q "SELECT string_agg(privilege_type, ',') FROM information_schema.role_table_grants
            WHERE table_name='legal_holds' AND grantee='kuloko_api';")
echo "$GRANTS" | grep -qi "UPDATE" && bad "LEAK-CLASS: kuloko_api has UPDATE on legal_holds" \
  || ok "kuloko_api has NO UPDATE grant on legal_holds (SQL-asserted)"
echo "$GRANTS" | grep -qi "DELETE" && bad "LEAK-CLASS: kuloko_api has DELETE on legal_holds" \
  || ok "kuloko_api has NO DELETE grant on legal_holds (SQL-asserted)"
echo "$GRANTS" | grep -qi "SELECT" && echo "$GRANTS" | grep -qi "INSERT" \
  && ok "kuloko_api has exactly SELECT+INSERT on legal_holds (the audit_log idiom)" \
  || bad "unexpected grants on legal_holds: $GRANTS"
ROWS_BEFORE=$(q "SELECT count(*) FROM legal_holds WHERE artifact_type='document' AND artifact_id='${DOC_HOLD_ID}';")
api "$JLHO" POST "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_HOLD_ID")/hold/release" '{"reason":"review complete"}'
[ "$CODE" = "200" ] && ok "release -> 200" || bad "release -> $CODE"
ROWS_AFTER=$(q "SELECT count(*) FROM legal_holds WHERE artifact_type='document' AND artifact_id='${DOC_HOLD_ID}';")
[ "$((ROWS_AFTER - ROWS_BEFORE))" = "1" ] && ok "release ADDED exactly one new row (${ROWS_BEFORE} -> ${ROWS_AFTER}); history never destroyed" \
  || bad "row count wrong: before=$ROWS_BEFORE after=$ROWS_AFTER"
EVENTS=$(q "SELECT event FROM legal_holds WHERE artifact_type='document' AND artifact_id='${DOC_HOLD_ID}' ORDER BY occurred_at;")
echo "$EVENTS" | grep -q "^applied$" && echo "$EVENTS" | grep -q "^released$" \
  && ok "full history preserved: both 'applied' and 'released' events present" \
  || bad "history incomplete: $EVENTS"

hdr "SETUP DOC_PROV — a document for the purge-refusal + provenance tests"
up_split "$(upload "$JLHO" "$TMPTXT" "$DOC_PROV" "text/plain")"
DOC_PROV_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "DOC_PROV uploaded (uncompartmented)" || bad "DOC_PROV upload -> $UP_CODE"
api "$JLHO" POST "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_PROV_ID")/hold" '{"reason":"C6 checkpoint purge-refusal test"}'
[ "$CODE" = "200" ] && ok "LHO applies hold on DOC_PROV" || bad "apply hold -> $CODE"

hdr "10/20 — epsilon: purge REFUSED on a held document, audited as a refusal naming the hold"
api "$JPRG" POST "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_PROV_ID")/purge" '{"confirm":true}'
[ "$CODE" = "409" ] && ok "purge on a held document -> 409" || bad "purge -> $CODE (want 409)"
grep -qi "hold" <<<"$BODY" && ok "refusal names the hold (not a bare generic error)" || bad "refusal doesn't mention the hold: $BODY"
VC=$(q "SELECT count(*) FROM document_classifications WHERE document_name='${DOC_PROV_ID}';")
[ "${VC:-0}" = "1" ] && ok "document's classification mapping UNTOUCHED by the refused purge (a real purge deletes it; nothing did)" \
  || bad "purge refusal was not a true no-op (mapping row: $VC)"
AUD_REFUSE=$(q "SELECT count(*) FROM audit_log WHERE action='document.purge' AND target_id='${DOC_PROV_ID}' AND success=false AND detail->>'reason'='legal hold';")
[ "${AUD_REFUSE:-0}" -ge 1 ] && ok "refusal audited with reason='legal hold'" || bad "no audited refusal row found"

hdr "11/20 — epsilon: separation of duties — PRG (no legalhold) cannot release, cannot purge held"
api "$JPRG" POST "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_PROV_ID")/hold/release" '{}'
[ "$CODE" = "403" ] && ok "PRG (documents.purge, no documents.legalhold) release attempt -> 403" \
  || bad "PRG release attempt -> $CODE (want 403)"
api "$JLHO" POST "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_PROV_ID")/hold/release" '{"reason":"released for purge test"}'
[ "$CODE" = "200" ] && ok "LHO (holds legalhold) releases -> 200" || bad "LHO release -> $CODE"
api "$JPRG" POST "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_PROV_ID")/purge" '{"confirm":true}'
[ "$CODE" = "200" ] && ok "purge now succeeds after an audited release by a legalhold holder" \
  || bad "purge after release -> $CODE (want 200)"
note "release-then-purge required TWO actors/calls with DIFFERENT slugs — never one action"

hdr "15/20 — §3a.2 provenance: sha256 retrievable for a purged (soft-retained) document"
api "$JLHO" GET "/api/documents/$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$DOC_PROV_ID")/provenance"
[ "$CODE" = "200" ] && ok "provenance retrievable post-purge -> 200" || bad "provenance -> $CODE"
SHA=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("sha256",""))
except Exception: print("")' <<<"$BODY")
PURGED=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("purged"))
except Exception: print("")' <<<"$BODY")
[ -n "$SHA" ] && [ "${#SHA}" = "64" ] && ok "sha256 present and well-formed (${SHA:0:12}…)" || bad "sha256 missing/malformed: $SHA"
[ "$PURGED" = "True" ] && ok "provenance confirms purged=true — continuity of possession demonstrable after withdrawal" \
  || bad "purged flag wrong: $PURGED"

# ── Compartment-bulk hold: documents AND the agent's brief ─────────────────
hdr "SETUP cmp-bulk — DOC_BULK tagged + the fixture agent's group granted membership"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP_BULK_KEY\",\"label\":\"C6 Bulk\"}"
CMPB=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("id",""))
except Exception: print("")' <<<"$BODY")
[ -n "$CMPB" ] && ok "cmp-bulk created" || { bad "cmp-bulk create failed: $BODY"; exit 1; }
api "$JMGR" PUT "/api/compartments/$CMPB/groups/$AGGRP_ID"
[ "$CODE" = "200" ] && ok "fixture agent's group granted cmp-bulk" || bad "grant AGGRP -> $CODE"
# WP-C6.1 correction (see file header): the INVOKER must also cover
# cmp-bulk, or the run's audited intersection (agent grants ∩ invoker
# coverage) is empty and C6.1's sweep correctly does NOT hold it.
api "$JMGR" PUT "/api/compartments/$CMPB/groups/$INVGRP_ID"
[ "$CODE" = "200" ] && ok "invoker's group ALSO granted cmp-bulk (WP-C6.1: the audited intersection needs both sides)" \
  || bad "grant INVGRP -> $CODE"
# MGR (compartments.manage) uploads+tags directly — assignable by
# construction, no membership needed for MGR to tag any active compartment.
up_split "$(upload "$JMGR" "$TMPTXT" "$DOC_BULK" "text/plain" "$CMPB")"
DOC_BULK_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "MGR uploads+tags DOC_BULK into cmp-bulk" || bad "DOC_BULK upload -> $UP_CODE"

echo "  ---- running the fixture agent (bounds: 1 sub-question/1 retrieval; may take ~30-90s) ----"
run_and_wait "$JINV" "$AGENT_ID" "What is in the WP-C6 checkpoint fixture set?"
case "$RUN_STATUS" in
  completed|partial|failed) ok "fixture agent run reached a terminal state ($RUN_STATUS, run $RUN_ID)";;
  *) bad "fixture agent run did not terminate: $RUN_STATUS";;
esac
HAS_BRIEF=$(q "SELECT count(*) FROM agent_run_briefs WHERE run_id='${RUN_ID}';")
[ "${HAS_BRIEF:-0}" = "1" ] || bad "no brief row for run $RUN_ID — line 13/14 below would be vacuous"

hdr "13/20 — delta covers derivative works: hold an agent brief directly, assert no delete path exists"
api "$JLHO" POST "/api/agents/runs/$RUN_ID/hold" '{"reason":"C6 checkpoint brief hold"}'
[ "$CODE" = "200" ] && ok "LHO applies a hold directly on the agent brief -> 200" || bad "brief hold -> $CODE"
api "$JLHO" GET "/api/agents/runs/$RUN_ID/hold"
HELD=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read())["held"])
except Exception: print("")' <<<"$BODY")
[ "$HELD" = "True" ] && ok "brief shows held=true" || bad "brief hold status wrong: $BODY"
DELETE_ROUTES=$(grep -c '@router\.delete' "$REPO/backend/kuloko_api/routers/agents.py")
[ "${DELETE_ROUTES:-0}" = "0" ] && ok "ASSERT-ABSENCE: no DELETE route exists anywhere in routers/agents.py — nothing to refuse, honestly asserted rather than skipped" \
  || bad "a DELETE route now exists in routers/agents.py — it MUST honour legal_holds or this line must become a real refusal test"
api "$JLHO" POST "/api/agents/runs/$RUN_ID/hold/release" '{"reason":"checkpoint cleanup"}'
[ "$CODE" = "200" ] && ok "brief hold released (cleanup)" || bad "brief release -> $CODE"

hdr "14/20 — delta compartment-bulk sweeps BOTH classes: documents AND derived briefs"
api "$JLHO" POST "/api/compartments/$CMPB/hold" '{"reason":"C6 checkpoint bulk sweep"}'
[ "$CODE" = "200" ] && ok "compartment-bulk hold -> 200" || bad "bulk hold -> $CODE"
DOCS_HELD=$(python3 -c 'import json,sys
try: print(",".join(json.loads(sys.stdin.read())["documents_held"]))
except Exception: print("ERR")' <<<"$BODY")
BRIEFS_HELD=$(python3 -c 'import json,sys
try: print(",".join(json.loads(sys.stdin.read())["briefs_held"]))
except Exception: print("ERR")' <<<"$BODY")
# WP-AC1 (AC1-ι): see the header. The hold from the history, the reply's silence.
BULK_EVENT=$(q "SELECT event FROM legal_holds WHERE artifact_type='document' AND artifact_id='${DOC_BULK_ID}' ORDER BY occurred_at DESC, id DESC LIMIT 1;")
[ "$BULK_EVENT" = "applied" ] && ok "bulk sweep held DOC_BULK (the compartment's document), read from legal_holds" \
  || bad "DOC_BULK not held after the bulk sweep: latest event '$BULK_EVENT'"
echo "$DOCS_HELD" | grep -qF -e "$DOC_BULK_ID" -e "$DOC_BULK" \
  && bad "AC1-ι: the reply named DOC_BULK to LHO, who does not cover cmp-bulk: $DOCS_HELD" \
  || ok "AC1-ι: the reply does not name DOC_BULK to LHO (a non-member)"
echo "$BRIEFS_HELD" | grep -qF "$RUN_ID" && ok "bulk sweep ALSO held the fixture agent's brief (agent-membership proxy for 'derived from')" \
  || bad "run $RUN_ID not in briefs_held: $BRIEFS_HELD"
api "$JLHO" POST "/api/compartments/$CMPB/hold/release" '{"reason":"checkpoint cleanup"}'
[ "$CODE" = "200" ] && ok "compartment-bulk release -> 200 (both classes released)" || bad "bulk release -> $CODE"

# ── Zeta: no break-glass, anywhere ──────────────────────────────────────────
hdr "12/20 — zeta, LEAK-GATED, ZERO TOLERANCE: NO break-glass endpoint or slug exists"
BG_HITS=$(grep -rliE 'break.?glass|bypass.?compartment|compartment.?bypass' \
  "$REPO/backend/kuloko_api" "$REPO/ui/src" 2>/dev/null | grep -v "$REPO/backend/kuloko_api/routers/legal_holds.py" \
  | xargs -r grep -liE 'break.?glass|bypass.?compartment' 2>/dev/null || true)
[ -z "$BG_HITS" ] && ok "no break-glass/compartment-bypass code anywhere in backend or ui/src" \
  || bad "LEAK: candidate break-glass code found: $BG_HITS"
SLUGS=$(q "SELECT slug FROM permissions WHERE slug ILIKE '%break%glass%' OR slug ILIKE '%bypass%';")
[ -z "$SLUGS" ] && ok "no break-glass/bypass permission slug exists" || bad "LEAK: slug(s) found: $SLUGS"
[ -f "$REPO/docs/Kuloko_Emergency_Compartment_Access_Procedure.md" ] \
  && ok "the documented PROCEDURE exists (docs/Kuloko_Emergency_Compartment_Access_Procedure.md)" \
  || bad "emergency access procedure doc missing"
grep -qiE 'grant membership|compartments.manage' "$REPO/docs/Kuloko_Emergency_Compartment_Access_Procedure.md" \
  && ok "the procedure routes through ordinary membership grant, not a privileged bypass" \
  || bad "procedure doc doesn't describe the grant-based path"

# ── D3/D8 non-regression ────────────────────────────────────────────────────
hdr "19/20 — D3/D8 non-regression: an untagged upload is entirely unaffected"
up_split "$(upload "$JNON" "$TMPTXT" "$DOC_FRESH" "text/plain")"
DOC_FRESH_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "fresh untagged upload -> 200" || bad "fresh upload -> $UP_CODE"
KEYS=$(python3 -c 'import json,sys;print(sorted(json.loads(sys.stdin.read()).keys()))' <<<"$B" 2>/dev/null)
[ "$KEYS" = "['filename', 'ok', 'size']" ] && ok "response keys exactly {filename,ok,size} — unchanged" \
  || bad "response shape drifted: $KEYS"
grep -qiF 'compartment' <<<"$B" && bad "substring 'compartment' in an untagged upload's response" \
  || ok "no 'compartment' substring anywhere"

hdr "20/20 — regression (run separately)"
note "checkpoint_wp_c{0,1,2,2_1,3,4,5,5_1}.sh + checkpoint_wp_w1.sh + checkpoint_wp_ux1.sh -> all green"
note "(c0: Section D and Section E-without-NONADMIN_USER=alba are stale-by-design)"
note "checkpoint_wp_c3.sh's RESTORE section must use the supported path with NO kuloko_admin SQL"
note "tests/acceptance_phase1.sh -> 19/19; retrieval eval --gate -> GREEN, C1 leak gate armed"
note "npx tsc --noEmit clean; npx vitest run green except the known query-workspace failure"

for j in "$JMGR" "$JTAG" "$JNON" "$JUPC" "$JLHO" "$JPRG" "$JINV"; do rm -f "$j"; done
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines + hand UI, then commit WP-C6.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
