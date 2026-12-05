#!/usr/bin/env bash
# ============================================================================
# WP-C3 hand-checkpoint — compartment + membership management (§5 of the
# WP-C3 kickoff): create / relabel / deactivate + grant / revoke, all via the
# API as a compartments.manage holder, proven against RETRIEVAL (C1
# enforcement), the DB, 403 server-enforcement, the D4 no-oracle, and audit.
#
# RUN:  bash checkpoint_wp_c3.sh     (plain prompt, not after `bash`)
#
# FIXTURES — reuses the WP-C2 setup (same roles fit C3; reuse, don't
# re-implement) with its OWN run id, plus the standing ingested fixture doc:
#   docker exec -i -e SMOKE_RUN_ID=c3chk kuloko-api python - < tests/wpc2_compartment_setup.py
#   MANAGER  zz-smoke-c2mgr-c3chk   documents.compartment + compartments.manage
#   TAGGER   zz-smoke-c2tag-c3chk   documents.compartment, NO manage (403 case)
#   GRANTEE  zz-smoke-c2non-c3chk   query.run, no compartment coverage at all
#   MEMBER   zz-smoke-c2mem-c3chk   query.run + ia-case-kestrel membership
# The script tags the standing ingested doc (IA_Case_Kestrel_Brief.txt) into
# an EPHEMERAL compartment for the duration and RESTORES its original tag via
# the SUPPORTED PATH at the end (WP-C6 β/γ: reactivate + the same C2 editor
# PUT the rest of this suite already uses, then retire) — trap-protected
# against aborts. Before WP-C6 this used raw kuloko_admin SQL, because after
# deactivation the editor 404s by design (D4) and there was no reactivate;
# that gap is exactly what WP-C6 closed, and this script no longer needs the
# backdoor. A SQL sweep of the ephemeral compartment ROW's own final
# disposal remains (no delete-compartment endpoint exists, by design — C6
# offers retire, not hard-delete) — that is ordinary fixture teardown, the
# same idiom every checkpoint's EXIT trap uses for its own rows, not a
# bypass of anything under test.
#
# WP-AC4a (2026-11-04, brief decision 3): MECHANICAL. The C2 editor is now
# PUT /api/documents/{f}/labels with the whole set ({"label_ids":["<id>"]};
# [] clears). Tag reads and the aborted-run residue sweep use document_labels
# (document_compartments is frozen); a read is the label set as a comma list,
# equal to the one id for this single-label fixture. No assertion changed.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"

RID="${RID:-c3chk}"
MANAGER="${MANAGER:-zz-smoke-c2mgr-$RID}"
TAGGER="${TAGGER:-zz-smoke-c2tag-$RID}"
GRANTEE="${GRANTEE:-zz-smoke-c2non-$RID}"
MEMBER="${MEMBER:-zz-smoke-c2mem-$RID}"
GRANTEE_GROUP="${GRANTEE_GROUP:-zz-smoke-c2nongrp-$RID}"

COMP_DOC="${COMP_DOC:-IA_Case_Kestrel_Brief.txt}"     # ingested Protected B
CANARY="${CANARY:-tungsten-heron-4471}"               # unique to COMP_DOC
COMP_QUESTION="${COMP_QUESTION:-What is the evidence-locker reference phrase for File Kestrel?}"
NEW_KEY="${NEW_KEY:-zz-c3-ephemeral-$RID}"
NEW_LABEL="C3 Ephemeral ($RID)"
RELABEL_TO="C3 Ephemeral RENAMED ($RID)"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }

q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }

login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
# api <jar> <method> <path> [json]  -> sets globals BODY and CODE (never call
# in $(...): a subshell would discard both)
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' -b "$jar" -X "$m" "$GATE$p" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        ${d:+-d "$d"}); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
ask(){ python3 -c 'import json,sys;print(json.dumps({"query":sys.argv[1]}))' "$2" \
  | curl -sk -b "$1" -X POST "$GATE/api/query" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }

# ---------------------------------------------------------------------------
hdr "PRECHECK — fixtures, logins, original tag snapshot"
GRANTEE_GID=$(q "SELECT id FROM groups WHERE name='${GRANTEE_GROUP}';")
[ -n "$GRANTEE_GID" ] || { bad "no group '${GRANTEE_GROUP}' — run the setup line in the header first"; exit 1; }
ORIG_CID=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${COMP_DOC}';")
# If an aborted earlier run left the doc tagged to the stale ephemeral
# compartment, "original" means the standing kestrel fixture, not the stale id.
STALE=$(q "SELECT id FROM compartments WHERE key='${NEW_KEY}';")
if [ -n "$STALE" ] && [ "$ORIG_CID" = "$STALE" ]; then
  ORIG_CID=$(q "SELECT id FROM compartments WHERE key='ia-case-kestrel';")
  note "stale ephemeral tag from an aborted run — restoring to ia-case-kestrel instead"
fi
note "original tag on ${COMP_DOC}: ${ORIG_CID:-<untagged>} (restored at the end via the supported path)"

# Pre-flight residue sweep from a PRIOR ABORTED run — this runs BEFORE any
# login below, so no API session exists yet and SQL is unavoidable here.
# This is pure fixture hygiene (the same idiom every checkpoint's EXIT trap
# uses to sweep its OWN rows), NOT the restore path under test — that is
# restore_via_supported_path, defined below and exercised (with assertions)
# in the RESTORE section after logins are established.
if [ -n "$STALE" ]; then
  # WP-AC4a: the label rows (document_compartments is frozen). OLD:
  #   UPDATE document_compartments SET compartment_id=ORIG WHERE document_name=COMP_DOC
  #   (or DELETE ... when there was no original tag)
  q "DELETE FROM document_labels WHERE document_name='${COMP_DOC}' AND compartment_id='${STALE}'::uuid;" >/dev/null
  if [ -n "$ORIG_CID" ]; then
    q "INSERT INTO document_labels (document_name, compartment_id)
       VALUES ('${COMP_DOC}', '${ORIG_CID}'::uuid) ON CONFLICT DO NOTHING;" >/dev/null
  fi
  q "DELETE FROM compartments WHERE key='${NEW_KEY}';" >/dev/null
  note "swept residue from an aborted earlier run"
fi

COMP_DOC_ENC="$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$COMP_DOC")"

# WP-C6 (β/γ): the SUPPORTED restore — reactivate the ephemeral compartment
# (if it's dormant) and retag the fixture doc back via the SAME C2 editor
# PUT the rest of this suite already exercises. Tolerant of partial/aborted
# state: reactivate 409s harmlessly if already active or gone; the retag
# PUT is a no-op if the tag is already correct. $CID/$JMGR are only ever
# unset if the script aborted before section 1/9 or before login — nothing
# to restore in that case either.
restore_via_supported_path(){
  [ -n "${CID:-}" ] || return 0
  [ -n "${JMGR:-}" ] && [ -s "$JMGR" ] || return 0
  curl -sk -b "$JMGR" -X POST "$GATE/api/compartments/$CID/reactivate" \
    -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d '{"confirm":true}' >/dev/null 2>&1
  if [ -n "$ORIG_CID" ]; then
    curl -sk -b "$JMGR" -X PUT "$GATE/api/documents/$COMP_DOC_ENC/labels" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
      -d "{\"label_ids\":[\"$ORIG_CID\"]}" >/dev/null 2>&1
  else
    curl -sk -b "$JMGR" -X PUT "$GATE/api/documents/$COMP_DOC_ENC/labels" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d '{"label_ids":[]}' >/dev/null 2>&1
  fi
}

cleanup(){
  restore_via_supported_path
  # Retire it too (γ) — a real exercise of the empty-before-retire path,
  # not required for correctness (the RESTORE section below already does
  # this explicitly, with assertions; this silent repeat just tolerates a
  # run that aborted before reaching RESTORE).
  if [ -n "${CID:-}" ] && [ -n "${JMGR:-}" ] && [ -s "$JMGR" ]; then
    curl -sk -b "$JMGR" -X POST "$GATE/api/compartments/$CID/retire" -H 'X-Kuloko-CSRF: 1' >/dev/null 2>&1
  fi
  # The ephemeral compartment ROW's final disposal: no delete-compartment
  # endpoint exists (C6 offers retire, not hard-delete, by design) — this
  # is ordinary fixture teardown, not the restore path under test above.
  q "DELETE FROM compartments WHERE key='${NEW_KEY}';" >/dev/null 2>&1
}
trap cleanup EXIT

JMGR=$(mktemp); echo "Login MANAGER ($MANAGER):"; login "$JMGR" "$MANAGER"
JTAG=$(mktemp); echo "Login TAGGER ($TAGGER):";  login "$JTAG" "$TAGGER"
JGRA=$(mktemp); echo "Login GRANTEE ($GRANTEE):"; login "$JGRA" "$GRANTEE"
JMEM=$(mktemp); echo "Login MEMBER ($MEMBER):";  login "$JMEM" "$MEMBER"

# ---------------------------------------------------------------------------
hdr "1/9 — CREATE via API (manager): row active, picker offers it, dup=409"
api "$JMGR" POST /api/compartments "{\"key\":\"$NEW_KEY\",\"label\":\"$NEW_LABEL\"}"
CID=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("id",""))
except Exception: print("")' <<<"$BODY")
[ "$CODE" = "201" ] && [ -n "$CID" ] && ok "created ($CID)" || bad "create -> $CODE body: $(head -c 200 <<<"$BODY")"
ACT=$(q "SELECT active FROM compartments WHERE id=NULLIF('${CID}','')::uuid;")
[ "$ACT" = "t" ] && ok "DB row exists, active" || bad "DB row missing/inactive (active='$ACT')"
api "$JMGR" POST /api/compartments "{\"key\":\"$NEW_KEY\",\"label\":\"dup\"}"
[ "$CODE" = "409" ] && ok "duplicate key -> 409" || bad "duplicate key -> $CODE (want 409)"
api "$JMGR" GET /api/compartments
grep -q "$NEW_KEY" <<<"$BODY" && ok "manager's assign picker now offers ${NEW_KEY}" || bad "picker does not offer the new compartment"

# ---------------------------------------------------------------------------
hdr "2/9 — tag the ingested fixture into the new compartment (C2 editor)"
api "$JMGR" PUT "/api/documents/$COMP_DOC_ENC/labels" "{\"label_ids\":[\"$CID\"]}"
DT=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${COMP_DOC}';")
[ "$DT" = "$CID" ] && ok "fixture doc tagged into ${NEW_KEY} (via API, $CODE)" || bad "tag failed ($CODE; db=$DT)"

# ---------------------------------------------------------------------------
hdr "3/9 — GRANT -> live coverage (acceptance 2)"
R0=$(ask "$JGRA" "$COMP_QUESTION")
grep -qi -- "$CANARY" <<<"$R0" && bad "grantee saw canary BEFORE grant (enforcement hole)" || ok "before grant: grantee gets no canary"
api "$JMGR" PUT "/api/compartments/$CID/groups/$GRANTEE_GID"
[ "$CODE" = "200" ] && ok "grant -> 200" || bad "grant -> $CODE"
GC=$(q "SELECT 1 FROM group_compartments WHERE group_id='${GRANTEE_GID}'::uuid AND compartment_id='${CID}'::uuid;")
[ "$GC" = "1" ] && ok "DB membership row present" || bad "no membership row"
R1=$(ask "$JGRA" "$COMP_QUESTION")
grep -qi -- "$CANARY" <<<"$R1" && ok "after grant: grantee retrieves the canary (C1 path, live)" \
  || { bad "granted user did NOT retrieve the doc"; head -c 300 <<<"$R1"; echo; }

# ---------------------------------------------------------------------------
hdr "4/9 — RELABEL: label only, linkage intact, retrieval unchanged (C3-β)"
api "$JMGR" PATCH "/api/compartments/$CID" "{\"label\":\"$RELABEL_TO\"}"
[ "$CODE" = "200" ] && ok "relabel -> 200" || bad "relabel -> $CODE"
ROW=$(q "SELECT key||'|'||label FROM compartments WHERE id='${CID}'::uuid;")
[ "$ROW" = "${NEW_KEY}|${RELABEL_TO}" ] && ok "key unchanged, label updated" || bad "identity/label wrong: $ROW"
DT=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${COMP_DOC}';")
[ "$DT" = "$CID" ] && ok "document tag untouched by relabel (no orphan, no re-tag)" || bad "relabel moved the tag: $DT"
R2=$(ask "$JGRA" "$COMP_QUESTION")
grep -qi -- "$CANARY" <<<"$R2" && ok "retrieval unchanged after relabel" || bad "relabel broke member retrieval"

# ---------------------------------------------------------------------------
hdr "5/9 — REVOKE -> next retrieval excludes (acceptance 3: live, not cached)"
api "$JMGR" DELETE "/api/compartments/$CID/groups/$GRANTEE_GID"
[ "$CODE" = "200" ] && ok "revoke -> 200" || bad "revoke -> $CODE"
GC=$(q "SELECT count(*) FROM group_compartments WHERE group_id='${GRANTEE_GID}'::uuid AND compartment_id='${CID}'::uuid;")
[ "$GC" = "0" ] && ok "DB membership row gone" || bad "membership row survived revoke"
R3=$(ask "$JGRA" "$COMP_QUESTION")
if grep -qiE -- "$CANARY|$COMP_DOC" <<<"$R3"; then bad "REVOKED user still reached the doc (stale coverage!)"
else ok "revoked user's NEXT query excludes the doc (resolver reads live)"; fi

# ---------------------------------------------------------------------------
hdr "6/9 — DEACTIVATE (C3-α): darkens, preserves tags, leaves picker"
api "$JMGR" PUT "/api/compartments/$CID/groups/$GRANTEE_GID"   # re-grant
R4=$(ask "$JGRA" "$COMP_QUESTION")
grep -qi -- "$CANARY" <<<"$R4" && ok "re-granted (sanity: covered again)" || bad "re-grant did not restore coverage"
api "$JMGR" POST "/api/compartments/$CID/deactivate"
[ "$CODE" = "200" ] && ok "deactivate -> 200" || bad "deactivate -> $CODE"
R5=$(ask "$JGRA" "$COMP_QUESTION")
grep -qiE -- "$CANARY|$COMP_DOC" <<<"$R5" && bad "deactivation EXPOSED/kept doc for a member (must darken)" \
  || ok "member of deactivated compartment: doc dark (default-deny holds)"
R6=$(ask "$JMEM" "$COMP_QUESTION")
grep -qiE -- "$CANARY|$COMP_DOC" <<<"$R6" && bad "deactivation exposed doc to a NON-coverer" \
  || ok "non-coverer still sees nothing (nothing exposed)"
DT=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${COMP_DOC}';")
[ "$DT" = "$CID" ] && ok "tag row preserved (soft deactivate, no strand/delete)" || bad "deactivate touched the tag: $DT"
api "$JMGR" GET /api/compartments
grep -q "$NEW_KEY" <<<"$BODY" && bad "deactivated compartment still offered in assign picker" \
  || ok "dropped from the assign picker"
api "$JMGR" PUT "/api/compartments/$CID/groups/$GRANTEE_GID"
[ "$CODE" = "409" ] && ok "grant on deactivated -> 409 (not a write target)" || bad "grant on deactivated -> $CODE (want 409)"

# ---------------------------------------------------------------------------
hdr "7/9 — SERVER-ENFORCEMENT: every endpoint 403 without compartments.manage"
NO403=""
for who in TAGGER:$JTAG GRANTEE:$JGRA; do
  name="${who%%:*}"; jar="${who##*:}"
  for probe in "GET /api/compartments/manage" \
               "GET /api/compartments/group-candidates" \
               "POST /api/compartments {\"key\":\"zz-c3-probe\",\"label\":\"p\"}" \
               "PATCH /api/compartments/$CID {\"label\":\"p\"}" \
               "POST /api/compartments/$CID/deactivate" \
               "PUT /api/compartments/$CID/groups/$GRANTEE_GID" \
               "DELETE /api/compartments/$CID/groups/$GRANTEE_GID"; do
    m=$(cut -d' ' -f1 <<<"$probe"); p=$(cut -d' ' -f2 <<<"$probe"); d=$(cut -d' ' -f3- -s <<<"$probe")
    api "$jar" "$m" "$p" "$d"
    if [ "$CODE" != "403" ]; then bad "$name $m $p -> $CODE (want 403)"; NO403=1; fi
    NONMGR_BODIES="${NONMGR_BODIES:-}$BODY"
  done
done
[ -z "$NO403" ] && ok "all 14 management/membership probes -> 403 for both non-holders"

# ---------------------------------------------------------------------------
hdr "8/9 — NO-ORACLE (D4): refusals and non-manager surfaces leak no names"
if grep -qiE "zz-c3|kestrel|heron|Ephemeral" <<<"${NONMGR_BODIES:-}"; then
  bad "a 403 body leaked a compartment name"
else ok "403 bodies carry no compartment names"; fi
api "$JTAG" GET /api/compartments
grep -q "$NEW_KEY" <<<"$BODY" && bad "non-member tagger's picker shows the (deactivated) C3 compartment" \
  || ok "tagger's picker: no C3 compartment name (C2-β intact)"

# ---------------------------------------------------------------------------
hdr "9/9 — AUDIT rows for every action (audit_log has no created_at -> id DESC)"
AUD=$(q "SELECT action FROM audit_log WHERE target_type='compartment'
         AND target_id='${CID}' ORDER BY id DESC LIMIT 12;")
for a in compartment.created compartment.relabeled compartment.deactivated \
         compartment.membership.granted compartment.membership.revoked; do
  grep -q "^$a$" <<<"$AUD" && ok "audit: $a" || bad "audit row missing: $a"
done
q "SELECT al.id, al.action, u.username AS actor, al.detail
   FROM audit_log al LEFT JOIN users u ON u.id=al.actor_user_id
   WHERE al.target_type='compartment' AND al.target_id='${CID}'
   ORDER BY al.id DESC LIMIT 12;" | sed 's/^/    /'

# ---------------------------------------------------------------------------
hdr "RESTORE — supported path (WP-C6 β/γ): reactivate + retag + retire, NO raw SQL"
api "$JMGR" POST "/api/compartments/$CID/reactivate" '{"confirm":true}'
[ "$CODE" = "200" ] && ok "reactivate -> 200 (β: dormancy is reversible)" || bad "reactivate -> $CODE"
if [ -n "$ORIG_CID" ]; then
  api "$JMGR" PUT "/api/documents/$COMP_DOC_ENC/labels" "{\"label_ids\":[\"$ORIG_CID\"]}"
else
  api "$JMGR" PUT "/api/documents/$COMP_DOC_ENC/labels" '{"label_ids":[]}'
fi
[ "$CODE" = "200" ] && ok "retag back to the original tag -> 200 (the SAME C2 editor PUT, now reachable post-reactivate — this is the fix)" \
  || bad "retag -> $CODE"
DT=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${COMP_DOC}';")
[ "$DT" = "$ORIG_CID" ] && ok "original tag restored (via the API — no kuloko_admin SQL backdoor)" \
  || bad "restore failed (db=$DT want=$ORIG_CID)"
R7=$(ask "$JMEM" "$COMP_QUESTION")
grep -qi -- "$CANARY" <<<"$R7" && ok "kestrel member retrieves the canary again (fixture intact)" \
  || bad "kestrel member cannot see the fixture after restore"
api "$JMGR" POST "/api/compartments/$CID/retire"
[ "$CODE" = "200" ] && ok "ephemeral compartment retired (γ) — empty, terminal, reached with no SQL at all" \
  || bad "retire -> $CODE (want 200 once the tag has moved off it)"

rm -f "$JMGR" "$JTAG" "$JGRA" "$JMEM" 2>/dev/null

hdr "REGRESSION (run separately — acceptance 9)"
note "bash tests/smoke_phase0.sh                     -> all green"
note "bash docs/checkpoint_wp_c2_1.sh (rid c21chk)   -> 6/6 (enumeration guard intact)"
note "bash docs/checkpoint_wp_c1.sh + retrieval eval -> green, C1 leak gate ARMED"
note "Hand UI: manager click-through at /admin/compartments; non-manager sees no nav item, no names."

hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines + hand UI, then commit WP-C3.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
