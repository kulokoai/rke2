#!/usr/bin/env bash
# ============================================================================
# WP-C2 hand-checkpoint — compartment tagging (upload selector + tag/untag editor)
#
# Verifies the WRITE side: tagging via the API flips C1 read enforcement, the
# slug is enforced server-side, the picker is no-oracle, single-compartment holds,
# and the uncompartmented path is unregressed. "200 OK != did the right thing" —
# the pass condition for the leak lines is the ABSENCE of the tagged doc for a
# non-member, read by eye.
#
# RUN:  bash checkpoint_wp_c2.sh    (paste at the plain prompt; not after `bash`)
#
# >>> REPO-SPECIFIC — CONFIRMED against the WP-C2 build (2026-07-24): <<<
#   assign/replace: PUT /api/documents/{f}/compartment  body {"compartment_id":"<uuid>"}
#   clear:          PUT same endpoint,                   body {"compartment_id":null}
#     (no DELETE verb — set/replace/clear is one whole-value PUT, editor idiom)
#   picker list:    GET /api/compartments -> {"compartments":[{id,key,label}]}
#   audit action:   document.compartment.updated, detail {filename, from, to}
#   Accounts come from tests/wpc2_compartment_setup.py (zz-smoke idiom):
#     docker exec -i -e SMOKE_RUN_ID=c2chk kuloko-api python - < tests/wpc2_compartment_setup.py
#   TARGET_DOC "Blue File.txt" (untagged Protected-B, distinctive fact blue-109);
#   step 7's untag restores it before the eval's blue-file questions run again.
#
# WP-AC4a (2026-11-04, brief decision 3; docs/WP-AC4_Labels_Kickoff.md).
# MECHANICAL: the editor is PUT /api/documents/{f}/labels with the WHOLE label
# set, body {"label_ids":["<uuid>"]}; clear is {"label_ids":[]} (the
# /compartment routes are gone). Its audit action is document.labels.updated,
# detail {filename, from:[keys], to:[keys]}. The tag reads come from
# document_labels (document_compartments is frozen). The picker is unchanged
# (GET /api/compartments, rows now also carry `visibility`).
# CHANGED ON PURPOSE — step 4:
#   OLD: "still exactly 1 tag row after re-tag (PK enforces single-compartment)"
#        — document_compartments' PK on document_name made a second row
#        impossible.
#   NEW: re-sending the same one-label set through the API leaves exactly that
#        one label (1 row, the same id): the PUT REPLACES the set, it never
#        accumulates. The schema no longer forbids several labels; the API's
#        set semantics are what is under test.
#   WHY: AC4 decision "a document carries zero or more labels" (A-8,
#        decision 3). Every access assertion (steps 3, 5, 7) is unchanged.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
ADMIN_USER="${ADMIN_USER:-admin}"

QUERY_PATH="${QUERY_PATH:-/api/query}"; QUERY_FIELD="${QUERY_FIELD:-query}"
TAG_PUT_TMPL="${TAG_PUT_TMPL:-/api/documents/%s/labels}"   # %s = url-encoded filename (WP-AC4a: was /compartment)
COMP_LIST="${COMP_LIST:-/api/compartments}"

COMP_KEY="${COMP_KEY:-ia-case-kestrel}"                 # reuse the standing C1 fixture compartment
RID="${RID:-c2chk}"
TAGGER="${TAGGER:-zz-smoke-c2tag-$RID}"       # documents.compartment, NOT manager; kestrel member
MANAGER="${MANAGER:-zz-smoke-c2mgr-$RID}"     # compartments.manage (+ documents.compartment)
MEMBER_B="${MEMBER_B:-zz-smoke-c2mem-$RID}"   # B, in COMP_KEY
NONMEMBER_B="${NONMEMBER_B:-zz-smoke-c2non-$RID}"  # B, not in COMP_KEY, no tagging slug
TARGET_DOC="${TARGET_DOC:-Blue File.txt}"     # existing untagged Protected-B doc
CANARY_Q="${CANARY_Q:-What is the secret of the Blue File?}"
CANARY_FACT="${CANARY_FACT:-blue-109}"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
enc(){ python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }

login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
ask(){ python3 -c 'import json,sys;print(json.dumps({sys.argv[1]:sys.argv[2]}))' "$QUERY_FIELD" "$2" \
    | curl -sk -b "$1" -X POST "$GATE$QUERY_PATH" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }
# Confirmed shape: one PUT for set/replace/clear; body carries the compartment
# UUID (or null to clear) — resolved from COMP_KEY in the PRECHECK below.
tag_put(){ # <jar> <filename> <compartment_uuid> -> http code
  local url; url="$GATE$(printf "$TAG_PUT_TMPL" "$(enc "$2")")"
  python3 -c 'import json,sys;print(json.dumps({"label_ids":[sys.argv[1]]}))' "$3" \
    | curl -sk -o /dev/null -w '%{http_code}' -b "$1" -X PUT "$url" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }
tag_del(){ local url; url="$GATE$(printf "$TAG_PUT_TMPL" "$(enc "$2")")"
  printf '{"label_ids":[]}' \
    | curl -sk -o /dev/null -w '%{http_code}' -b "$1" -X PUT "$url" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }

hdr "PRECHECK"
for v in TAGGER MANAGER MEMBER_B NONMEMBER_B TARGET_DOC CANARY_Q CANARY_FACT; do
  [ -n "${!v}" ] || bad "$v not set"; done
[ "$FAIL" -eq 0 ] || { echo; echo "Set the required vars (header) and re-run."; exit 1; }
CID=$(q "SELECT id FROM compartments WHERE key='${COMP_KEY}';")
[ -n "$CID" ] && ok "compartment '${COMP_KEY}' present (id=$CID)" || bad "compartment '${COMP_KEY}' missing (provision it / reuse C1 fixture)"

JT=$(mktemp); echo "Login TAGGER ($TAGGER):"; login "$JT" "$TAGGER"
JMA=$(mktemp); echo "Login MANAGER ($MANAGER):"; login "$JMA" "$MANAGER"
JM=$(mktemp); echo "Login MEMBER ($MEMBER_B):"; login "$JM" "$MEMBER_B"
JN=$(mktemp); echo "Login NON-MEMBER ($NONMEMBER_B):"; login "$JN" "$NONMEMBER_B"

hdr "1/9 — baseline: TARGET_DOC is untagged and visible to the non-member"
RN0=$(ask "$JN" "$CANARY_Q")
grep -qi -- "$CANARY_FACT" <<<"$RN0" && ok "pre-tag: non-member sees the fact (untagged baseline)" \
  || note "pre-tag: non-member did not surface the fact — pick a cleaner CANARY_Q/FACT or confirm doc is untagged"

hdr "2/9 — TAGGER assigns the compartment via the API (C2-α)"
CODE=$(tag_put "$JT" "$TARGET_DOC" "$CID")
[ "$CODE" = "200" ] || [ "$CODE" = "204" ] && ok "tagger PUT compartment -> $CODE" || bad "tagger PUT -> $CODE (expected 200/204)"
DBTAG=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${TARGET_DOC}';")
[ "$DBTAG" = "$CID" ] && ok "DB shows document tagged into ${COMP_KEY}" || bad "DB tag not written (got '$DBTAG')"

hdr "3/9 — tag flips C1 enforcement: member sees it, same-level non-member does NOT"
grep -qi -- "$CANARY_FACT" <<<"$(ask "$JM" "$CANARY_Q")" && ok "member still retrieves the fact" || bad "member lost the fact (over-block)"
RN1=$(ask "$JN" "$CANARY_Q")
if grep -qi -- "$CANARY_FACT" <<<"$RN1" || grep -qi -- "$TARGET_DOC" <<<"$RN1"; then
  bad "LEAK: non-member still sees the fact/citation after tagging"; echo "$RN1" | head -c 500; echo
else ok "non-member no longer sees the fact or a citation to it"; fi

hdr "4/9 — re-tagging REPLACES the label set, does not accumulate"
tag_put "$JT" "$TARGET_DOC" "$CID" >/dev/null
# WP-AC4a: CHANGED ON PURPOSE (header). OLD, kept for the record:
#   ROWS=$(q "SELECT count(*) FROM document_compartments WHERE document_name='${TARGET_DOC}';")
#   [ "$ROWS" = "1" ] && ok "still exactly 1 tag row after re-tag (PK enforces single-compartment)" || bad "$ROWS tag rows (expected 1)"
ROWS=$(q "SELECT count(*) FROM document_labels WHERE document_name='${TARGET_DOC}';")
DBTAG=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${TARGET_DOC}';")
[ "$ROWS" = "1" ] && [ "$DBTAG" = "$CID" ] && ok "still exactly 1 label row, the same label, after re-sending the one-label set (PUT replaces the set)" \
  || bad "$ROWS label rows '$DBTAG' (expected 1: $CID)"

hdr "5/9 — non-holder is refused server-side (403), not just hidden UI"
CODE=$(tag_put "$JN" "$TARGET_DOC" "$CID")
[ "$CODE" = "403" ] && ok "non-holder PUT -> 403" || bad "non-holder PUT -> $CODE (expected 403 — server must enforce documents.compartment)"

hdr "6/9 — no-oracle picker (C2-β)"
LM=$(curl -sk -b "$JMA" "$GATE$COMP_LIST"); LT=$(curl -sk -b "$JT" "$GATE$COMP_LIST")
grep -qi -- "$COMP_KEY" <<<"$LM" && ok "manager list includes ${COMP_KEY} (managers see all active)" || note "manager list missing ${COMP_KEY} — confirm COMP_LIST shape"
note "Manager list vs tagger list (tagger should see ONLY compartments they're a member of):"
echo "    manager: $(echo "$LM" | head -c 200)"; echo "    tagger : $(echo "$LT" | head -c 200)"
note "Confirm by eye: no compartment the tagger isn't a member of appears in the tagger list."

hdr "7/9 — untag restores visibility to all at clearance"
CODE=$(tag_del "$JT" "$TARGET_DOC")
[ "$CODE" = "200" ] || [ "$CODE" = "204" ] && ok "untag -> $CODE" || bad "untag -> $CODE"
grep -qi -- "$CANARY_FACT" <<<"$(ask "$JN" "$CANARY_Q")" && ok "non-member sees the fact again after untag" || bad "non-member still blocked after untag"

hdr "8/9 — audit rows for tag/retag/untag (id DESC)"
# Real schema: actor_user_id (join users), action document.labels.updated
# (WP-AC4a; was document.compartment.updated), detail carries filename +
# from -> to as key LISTS.
q "SELECT al.id, u.username, al.success,
          al.detail->>'from' AS from_keys, al.detail->>'to' AS to_keys,
          coalesce(al.detail->>'reason','') AS reason
   FROM audit_log al LEFT JOIN users u ON u.id = al.actor_user_id
   WHERE al.action = 'document.labels.updated'
     AND al.target_id = '${TARGET_DOC}'
   ORDER BY al.id DESC LIMIT 10;" | sed 's/^/    /'
note "Confirm by eye: tag ([]->[${COMP_KEY}]), re-tag ([${COMP_KEY}]->[${COMP_KEY}]),"
note "untag ([${COMP_KEY}]->[]) each have a row with the actor; the non-holder's"
note "refused attempt appears as an authz.denied row (no compartment row)."

hdr "9/9 — regression (run manually)"
note "Upload one doc WITH a compartment selected and one WITHOUT (default none); confirm the first is tagged, the second untagged and ingested exactly as today."
note "Run the full suite + retrieval eval: both GREEN, C1 leak gate still armed and passing, counts unchanged except any C2-added tests."

for j in "$JT" "$JMA" "$JM" "$JN"; do rm -f "$j"; done
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then printf '  \033[32mAutomated checks PASSED.\033[0m Confirm picker (6), audit (8), regression (9) by eye + the UI click-through, then commit WP-C2.\n'
else printf '  \033[31m%d check(s) FAILED.\033[0m Fix before committing.\n' "$FAIL"; fi
exit "$FAIL"
