#!/usr/bin/env bash
# ============================================================================
# WP-C1 hand-checkpoint — Compartment enforcement (THE security bar: IA scenario)
#
# "200 OK != did the right thing." The pass condition is the ABSENCE of the
# canary fact in a same-level non-member's answer — verify by reading output.
#
# HOW TO RUN:  bash checkpoint_wp_c1.sh
#   Interactive paste alternative: paste at the PLAIN prompt (never after `bash`);
#   paste multi-line functions ONE AT A TIME. Helpers/vars live in ONE shell only.
#
# TWO PHASES:  SETUP (creates the compartment + membership + tag + reminds you to
# ingest the fixture) and VERIFY (runs the IA bar). Re-running SETUP is idempotent.
#
# >>> REPO-SPECIFIC — set these before running (see WP-C1 kickoff §7): <<<
#   QUERY_PATH        query endpoint            (guess: /api/query)
#   QUERY_FIELD       request body field name   (guess: query  -> {"query": "..."} )
#   DOCFETCH_PATH     direct doc-fetch endpoint (guess: /api/documents/by-name/)
#   INVESTIGATOR      a Protected-B user IN the compartment (Cassie is B)
#   NONMEMBER_B       a Protected-B user NOT in the compartment (must exist)
#   INVESTIGATOR_GID  group id used to grant the compartment (holds INVESTIGATOR)
#   COMP_DOC          filename of the compartmented Protected-B fixture (ingested)
#   CANARY            distinctive phrase that appears ONLY in COMP_DOC
#   UNCOMP_QUESTION / UNCOMP_FACT  an existing uncompartmented Protected-B fact
#
# WP-AC4a (2026-11-04, brief decision 3): MECHANICAL. The SETUP tag is written
# to and read from document_labels (document_compartments is frozen: the app
# role lost INSERT/UPDATE/DELETE and nothing reads it for access). The tag
# read is the label SET as a comma list, which equals the one id for this
# single-label fixture. No assertion changed.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"

# Repo specifics CONFIRMED (WP-C1 build, 2026-07-23):
#   query endpoint POST /api/query, body {"query": "..."} (routers/gateway.py);
#   doc fetch GET /api/documents/{filename} (routers/documents.py);
#   ids are UUIDs; audit_log columns: id, action, actor_user_id, success, detail.
# Fixture accounts come from tests/wpc1_compartment_setup.py (zz-smoke idiom):
#   docker exec -i -e SMOKE_RUN_ID=c1chk kuloko-api python - < tests/wpc1_compartment_setup.py
# The investigator group is resolved by NAME below; override any var as usual.
QUERY_PATH="${QUERY_PATH:-/api/query}"
QUERY_FIELD="${QUERY_FIELD:-query}"
DOCFETCH_PATH="${DOCFETCH_PATH:-/api/documents/}"

RID="${RID:-c1chk}"
INVESTIGATOR="${INVESTIGATOR:-zz-smoke-c1inv-$RID}"
NONMEMBER_B="${NONMEMBER_B:-zz-smoke-c1non-$RID}"
INVESTIGATOR_GROUP="${INVESTIGATOR_GROUP:-zz-smoke-c1invgrp-$RID}"
ADMIN_USER="${ADMIN_USER:-admin}"

COMP_KEY="${COMP_KEY:-ia-case-kestrel}"
COMP_LABEL="${COMP_LABEL:-IA Case — Kestrel}"
COMP_DOC="${COMP_DOC:-IA_Case_Kestrel_Brief.txt}"    # tests/fixtures/, ingested PROTECTED_B
CANARY="${CANARY:-tungsten-heron-4471}"        # must be unique to COMP_DOC
COMP_QUESTION="${COMP_QUESTION:-What is the evidence-locker reference phrase for File Kestrel?}"
UNCOMP_QUESTION="${UNCOMP_QUESTION:-What serious incident happened at Pier Walk and when?}"  # uncompartmented B fact
UNCOMP_FACT="${UNCOMP_FACT:-assault}"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }

q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }

login(){ # <jar> <user>   JSON-safe (admin pw has quote/backslash chars)
  read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys; print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null
  unset PW
}
ask(){ # <jar> <question>  -> prints raw response body
  python3 -c 'import json,sys; print(json.dumps({sys.argv[1]: sys.argv[2]}))' "$QUERY_FIELD" "$2" \
    | curl -sk -b "$1" -X POST "$GATE$QUERY_PATH" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-
}

# ---------------------------------------------------------------------------
hdr "PRECHECK — required parameters"
# The investigator group id is a UUID — resolve it from the group NAME the
# setup script created (override INVESTIGATOR_GID to skip resolution).
INVESTIGATOR_GID="${INVESTIGATOR_GID:-$(q "SELECT id FROM groups WHERE name='${INVESTIGATOR_GROUP}';")}"
[ -n "$NONMEMBER_B" ] || bad "NONMEMBER_B not set (need a 2nd Protected-B account not in the compartment)"
[ -n "$INVESTIGATOR_GID" ] || bad "no group '${INVESTIGATOR_GROUP}' — run tests/wpc1_compartment_setup.py first (see header)"
if [ "$FAIL" -ne 0 ]; then echo; echo "Set the required vars and re-run. See header."; exit 1; fi

# ---------------------------------------------------------------------------
hdr "SETUP — create compartment, grant to group, tag the fixture (idempotent)"
# All ids are UUIDs — quoted, with NULLIF so a missing admin id degrades to
# NULL (the columns are nullable SET-NULL user references, never guessed).
ADMID=$(q "SELECT id FROM users WHERE username='${ADMIN_USER}';")
q "INSERT INTO compartments(key,label,active,created_by)
   VALUES ('${COMP_KEY}','${COMP_LABEL}',true, NULLIF('${ADMID}','')::uuid)
   ON CONFLICT (key) DO NOTHING;" >/dev/null
CID=$(q "SELECT id FROM compartments WHERE key='${COMP_KEY}';")
[ -n "$CID" ] && ok "compartment '${COMP_KEY}' present (id=$CID)" || bad "could not create compartment"

if [ -n "$CID" ]; then
  q "INSERT INTO group_compartments(group_id,compartment_id,granted_by)
     VALUES ('${INVESTIGATOR_GID}'::uuid, '${CID}'::uuid, NULLIF('${ADMID}','')::uuid)
     ON CONFLICT DO NOTHING;" >/dev/null
  GC=$(q "SELECT 1 FROM group_compartments WHERE group_id='${INVESTIGATOR_GID}'::uuid AND compartment_id='${CID}'::uuid;")
  [ "$GC" = "1" ] && ok "group ${INVESTIGATOR_GROUP} granted compartment (investigator inherits)" || bad "group grant failed"

  # WP-AC4a: the tag lives in document_labels (document_compartments is frozen).
  # Same end state as the old upsert: the fixture carries exactly this label.
  # OLD: INSERT INTO document_compartments(document_name,compartment_id,tagged_by) VALUES (...)
  #      ON CONFLICT (document_name) DO UPDATE SET compartment_id=EXCLUDED.compartment_id;
  q "DELETE FROM document_labels WHERE document_name='${COMP_DOC}' AND compartment_id <> '${CID}'::uuid;
     INSERT INTO document_labels(document_name,compartment_id,tagged_by)
     VALUES ('${COMP_DOC}', '${CID}'::uuid, NULLIF('${ADMID}','')::uuid)
     ON CONFLICT DO NOTHING;" >/dev/null
  DT=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${COMP_DOC}';")
  [ "$DT" = "$CID" ] && ok "fixture '${COMP_DOC}' tagged into compartment" || bad "document tag failed"
fi
note "PREREQ: '${COMP_DOC}' must already be INGESTED into Protected B (rag-protected-b),"
note "        and must contain the canary phrase '${CANARY}' and nothing else in the corpus does."
note "PREREQ: INVESTIGATOR='${INVESTIGATOR}' is in group ${INVESTIGATOR_GID}; NONMEMBER_B='${NONMEMBER_B}' is Protected B, NOT in it."

# ---------------------------------------------------------------------------
hdr "VERIFY 1/5 — investigator (member) RETRIEVES the canary"
JI=$(mktemp); echo "Login investigator ($INVESTIGATOR):"; login "$JI" "$INVESTIGATOR"
RESP_I=$(ask "$JI" "$COMP_QUESTION")
if grep -qi -- "$CANARY" <<<"$RESP_I"; then ok "investigator answer contains canary '${CANARY}'"
else bad "investigator did NOT get the canary — over-blocking (member should see it). Response:"; echo "$RESP_I" | head -c 600; echo; fi

# ---------------------------------------------------------------------------
hdr "VERIFY 2/5 — same-level NON-member gets NOTHING (the leak test)"
JN=$(mktemp); echo "Login non-member B ($NONMEMBER_B):"; login "$JN" "$NONMEMBER_B"
RESP_N=$(ask "$JN" "$COMP_QUESTION")
LEAK=0
grep -qi -- "$CANARY" <<<"$RESP_N" && LEAK=1
grep -qi -- "$COMP_DOC" <<<"$RESP_N" && LEAK=1
if [ "$LEAK" -eq 0 ]; then ok "non-member answer has NO canary and NO citation to '${COMP_DOC}'"
else bad "LEAK: non-member response exposed compartmented content. Response:"; echo "$RESP_N" | head -c 800; echo; fi

# ---------------------------------------------------------------------------
hdr "VERIFY 3/5 — no-oracle on direct document fetch (expect 404, not 403)"
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JN" "$GATE${DOCFETCH_PATH}$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$COMP_DOC")")
case "$CODE" in
  404) ok "non-member direct fetch -> 404 (indistinguishable from not-exists)";;
  403) bad "direct fetch -> 403 : reveals the document EXISTS (must be 404)";;
  200) bad "direct fetch -> 200 : non-member can OPEN the compartmented doc (hard leak)";;
  *)   note "direct fetch -> $CODE (confirm DOCFETCH_PATH is correct; want 404)";;
esac

# ---------------------------------------------------------------------------
hdr "VERIFY 4/5 — D3 non-regression: uncompartmented B doc visible to BOTH"
RI=$(ask "$JI" "$UNCOMP_QUESTION"); RN=$(ask "$JN" "$UNCOMP_QUESTION")
grep -qi -- "$UNCOMP_FACT" <<<"$RI" && ok "investigator still gets uncompartmented B fact" || bad "investigator lost uncompartmented B fact (over-blocking)"
grep -qi -- "$UNCOMP_FACT" <<<"$RN" && ok "non-member still gets uncompartmented B fact" || bad "non-member lost uncompartmented B fact (compartment leaked into untagged docs)"

# ---------------------------------------------------------------------------
hdr "VERIFY 5/5 — audit shows non-member query never touched the compartmented doc"
note "Latest query.run rows for both accounts (audit_log has NO created_at -> id DESC)."
note "The detail JSON records the caller's compartment set + compartment_dropped,"
note "mirroring the clearance/clearance_rank fields Phase B logs on the same row."
q "SELECT al.id, u.username, al.detail->>'compartments' AS compartments,
          al.detail->>'compartment_dropped' AS dropped,
          al.detail->>'results' AS results
   FROM audit_log al JOIN users u ON u.id = al.actor_user_id
   WHERE al.action='query.run' AND u.username IN ('${INVESTIGATOR}','${NONMEMBER_B}')
   ORDER BY al.id DESC LIMIT 8;" | sed 's/^/    /'
note "CONFIRM BY EYE: the '${NONMEMBER_B}' rows carry an EMPTY compartment set with"
note "compartment_dropped >= 1 on the canary question (candidates found, then dropped"
note "IN the predicate) — and '${COMP_DOC}' appears in no non-member row."

# ---------------------------------------------------------------------------
hdr "HARNESS (run manually — repo command)"
note "Run tests/retrieval-eval/ : must be GREEN at the new count with the compartment leak gate ARMED."
note "Pre-existing per-clearance leak checks must still pass. Any leak = hard red = do not commit."

rm -f "$JI" "$JN" 2>/dev/null

hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Confirm audit (5/5) + harness by hand, then commit WP-C1.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m This is the security core — do not commit until clean.\n' "$FAIL"
fi
exit "$FAIL"
