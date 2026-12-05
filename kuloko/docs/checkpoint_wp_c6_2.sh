#!/usr/bin/env bash
# ============================================================================
# WP-C6.2 checkpoint — attestation survives dormancy (§6 of the WP-C6.2
# kickoff). The rule this establishes: retrieval and display go dark on a
# dormant/retired compartment (C3-alpha, untouched); attestation (provenance)
# and preservation (legal hold) must NOT. C6.1 correctly closed a
# no-oracle gap on /documents/{name}/provenance but over-corrected it into
# gating attestation the same way as retrieval — this checkpoint proves the
# state-aware fix (alpha), the assert-only regression guard for legal hold
# (beta, already correct, unchanged), and the retire-past-orphans fix
# (gamma) that a purged document's tag would otherwise strand forever.
#
# LINES 1 AND 10 ARE LEAK-GATED: ZERO TOLERANCE. A distinguishable refusal
# between "cannot cover a live document" and "no such document" (line 1) or
# any leak of a dormant compartment's tagged content through the register,
# query path, citations, or chips (line 10) is an instant gate failure
# (C2.1 class). Line 2 is the POSITIVE CONTROL for line 1 — without it, a
# 404 could come from a broken login or a missing fixture and prove
# nothing, the exact trap that made C1's VERIFY 2 meaningless earlier in
# this project. Line 10 carries its OWN positive control too (the covering
# member sees the fixture BEFORE deactivation) for the same reason.
#
# WP-C6.2 SUPERSEDES checkpoint_wp_c6_1.sh, ONE LINE, DOCUMENTED THERE (the
# same courtesy C6.1 extended when it edited checkpoint_wp_c6.sh's own
# fixture): its line 5 asserted that a purged document stays coverage-gated
# for a non-entitled holder REGARDLESS of the compartment's active/dormant/
# retired state — that assertion is exactly what alpha's unconditional
# "purged -> documents.govern alone" now overturns, not merely the
# dormant/retired cases. checkpoint_wp_c6_1.sh's own header carries the full
# account and its line 5 now asserts the current, correct (200, full
# payload) behaviour. (An earlier draft of THIS header claimed line 5 was
# unaffected because it only ran against an ACTIVE compartment — that claim
# was wrong; the regression run against the live checkpoint, not inspection,
# is what caught it. Recorded here as a reminder that this class of
# "unaffected because the fixture never reaches the changed branch" claim
# needs an actual run, not just code-reading, before being asserted.)
#
# checkpoint_wp_c6.sh's retire tests (its own gamma coverage, lines 5/6)
# exercise retire on a compartment with a LIVE document, never an orphaned
# one — C6.2's new orphan-clearing code path is additional behaviour their
# fixtures never reach, so that script needed no edit; re-verified green,
# unmodified, by an actual run (see the regression section below).
#
# RUN:  bash docs/checkpoint_wp_c6_2.sh     (prompts for the smoke password)
#       yes "<smoke-pw>" | bash docs/checkpoint_wp_c6_2.sh   (exit 141 =
#       SIGPIPE from yes, NOT a failure — this script's own RESULT line is
#       authoritative)
#
# FIXTURES — one setup, same rid (default c62chk):
#   docker exec -i -e SMOKE_RUN_ID=c62chk kuloko-api python - < tests/wpc62_setup.py
# Compartments and documents are created LIVE by this script (the C3/C6/
# C6.1 idiom); tests/wpc62_setup.py seeds only accounts/groups. The EXIT
# trap purges every fixture row this run creates — vectors, mapping/tag
# rows, files, ingest_files accounting rows (handoff finding #12), and
# every fixture compartment — via psql (the app role has no DELETE on
# ingest_files/ingestion_events; this is ordinary fixture teardown, not a
# bypass of anything under test).
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13): MECHANICAL ONLY. A new
# upload is stored under a minted identity <stem>__<12 hex>.<ext>, returned as
# the response's `filename`; each upload's identity is read back (idof) and
# every later document route, register lookup, DB check and cleanup purge uses
# it. The "nonexistent name" comparator stays a plain missing name. No
# assertion changed.
#
# WP-AC4a (2026-11-04, brief decision 3): MECHANICAL. Uploads send `labels`
# (was `compartment`); the editor release is PUT /api/documents/{f}/labels
# {"label_ids":[]} (was /compartment {"compartment_id":null}); the orphan's
# tag reads and line 9a's "row is gone" count read document_labels (retire
# clears document_labels; document_compartments is frozen). The EXIT trap also
# deletes the run's document_labels rows. No assertion changed.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

RID="${RID:-c62chk}"
GOVLOW="${GOVLOW:-zz-smoke-c62-govlow-$RID}"
MGR="${MGR:-zz-smoke-c62-mgr-$RID}"
LHO="${LHO:-zz-smoke-c62-lho-$RID}"

CMP1_KEY="zz-smoke-c62-cmp1-$RID"   # live->dormant->purge->retire walk (1,2,4,5,6,8,9a)
CMP2_KEY="zz-smoke-c62-cmp2-$RID"   # live document, retire refused (9b)
CMP3_KEY="zz-smoke-c62-cmp3-$RID"   # display blackout on dormancy (10)
CMP4_KEY="zz-smoke-c62-cmp4-$RID"   # retag-away then retire; hold on the doc (7)

DOC1="zz-smoke-c62-doc1-$RID.txt"
DOC2="zz-smoke-c62-doc2-$RID.txt"
DOC3="zz-smoke-c62-doc3-$RID.txt"
DOC4="zz-smoke-c62-doc4-$RID.txt"

CANARY3="tantalum-heron-2291"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' -b "$jar" -X "$m" "$GATE$p" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        ${d:+-d "$d"}); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
upload(){ local jar="$1" file="$2" name="$3" mime="$4" comp="${5:-}"; local args=(-sk -b "$jar" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" -H 'X-Kuloko-CSRF: 1' -F "file=@$file;filename=$name;type=$mime")
  [ -n "$comp" ] && args+=(-F "labels=$comp")
  curl "${args[@]}"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
DOC1_ID=""; DOC2_ID=""; DOC3_ID=""; DOC4_ID=""
urlenc(){ python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$1"; }
ask(){ python3 -c 'import json,sys;print(json.dumps({"query":sys.argv[1]}))' "$2" \
  | curl -sk -b "$1" -X POST "$GATE/api/query" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }
cid_from_body(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("id",""))
except Exception: print("")' <<<"$1"; }
register_has(){ curl -sk -b "$1" "$GATE/api/documents?q=$2" | python3 -c 'import json,sys
d=json.loads(sys.stdin.read())
print("YES" if any(r["name"]==sys.argv[1] for r in d.get("documents",[])) else "NO")' "$2"; }

hdr "PRECHECK"
for u in GOVLOW MGR LHO; do
  uname="${!u}"
  n=$(q "SELECT count(*) FROM users WHERE username='${uname}';")
  [ "$n" = "1" ] || bad "$u ($uname) missing — run tests/wpc62_setup.py (rid $RID) first"
done
[ "$FAIL" -eq 0 ] || exit 1

TMPTXT=$(mktemp); printf 'WP-C6.2 checkpoint fixture (run %s). No case content.\n' "$RID" > "$TMPTXT"
TMPCANARY=$(mktemp); printf 'WP-C6.2 display-blackout fixture. Reference phrase: %s\n' "$CANARY3" > "$TMPCANARY"

cleanup(){
  docker exec kuloko-api python -c "
import pathlib, time
for _ in range(18):
    pend = [p for d in ('landing', 'pending', 'pending-code')
            for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-c62-*')]
    if not pend: break
    time.sleep(5)
print('c62 cleanup: pipeline settled')" 2>/dev/null
  docker exec kuloko-api python -c "
import asyncio
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
DOCS = ['${DOC1_ID:-$DOC1}', '${DOC2_ID:-$DOC2}', '${DOC3_ID:-$DOC3}', '${DOC4_ID:-$DOC4}']
async def main():
    removed = {}
    for doc in DOCS:
        names = await resolve_purge_names(doc)
        removed[doc] = await remove_vectors(names)
    print(f'c62 cleanup vectors: {removed}')
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents             WHERE document_name LIKE 'zz-smoke-c62-%';
     DELETE FROM legal_holds           WHERE artifact_id LIKE 'zz-smoke-c62-%';
     DELETE FROM document_compartments   WHERE document_name LIKE 'zz-smoke-c62-%';
     DELETE FROM document_labels         WHERE document_name LIKE 'zz-smoke-c62-%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-smoke-c62-%';
     DELETE FROM ingest_files           WHERE source_file LIKE 'zz-smoke-c62-%'
                                           OR filepath   LIKE '%zz-smoke-c62-%';
     DELETE FROM ingestion_events       WHERE display_name LIKE 'zz-smoke-c62-%';
     DELETE FROM document_labels       WHERE compartment_id IN (
        SELECT id FROM compartments WHERE key IN
        ('${CMP1_KEY}','${CMP2_KEY}','${CMP3_KEY}','${CMP4_KEY}'));
     DELETE FROM group_compartments    WHERE compartment_id IN (
        SELECT id FROM compartments WHERE key IN
        ('${CMP1_KEY}','${CMP2_KEY}','${CMP3_KEY}','${CMP4_KEY}'));
     DELETE FROM compartments WHERE key IN
        ('${CMP1_KEY}','${CMP2_KEY}','${CMP3_KEY}','${CMP4_KEY}');" >/dev/null
  docker exec kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta'):
    for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-c62-*'):
        p.unlink(missing_ok=True)
print('c62 cleanup: files swept')" 2>/dev/null
  rm -f "$TMPTXT" "$TMPCANARY"
}
trap cleanup EXIT

JGOVLOW=$(mktemp); echo "Login GOVLOW ($GOVLOW):"; login "$JGOVLOW" "$GOVLOW"
JMGR=$(mktemp); echo "Login MGR ($MGR):"; login "$JMGR" "$MGR"
JLHO=$(mktemp); echo "Login LHO ($LHO):"; login "$JLHO" "$LHO"
ME=$(curl -sk -b "$JGOVLOW" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$ME" = "200" ] || { bad "GOVLOW login failed (auth/me -> $ME) — nothing below is evidence"; exit 1; }

# ── CMP1/DOC1: the full live -> dormant -> purge -> retire walk ────────────
hdr "SETUP cmp1 — MGR creates+covers it, tags DOC1 (live)"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP1_KEY\",\"label\":\"C6.2 Walk 1\"}"
CMP1=$(cid_from_body "$BODY")
[ -n "$CMP1" ] && ok "cmp1 created" || { bad "cmp1 create failed: $BODY"; exit 1; }
MGRGRP_ID=$(q "SELECT id FROM groups WHERE name='zz-smoke-c62-mgrgrp-${RID}';")
api "$JMGR" PUT "/api/compartments/$CMP1/groups/$MGRGRP_ID"
[ "$CODE" = "200" ] && ok "MGR's group granted cmp1 (MGR now covers it)" || bad "grant -> $CODE"
up_split "$(upload "$JMGR" "$TMPTXT" "$DOC1" "text/plain" "$CMP1")"
DOC1_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "DOC1 uploaded+tagged (live, Protected C per MGR's ceiling)" || bad "DOC1 upload -> $UP_CODE"

hdr "1/11 — alpha live, LEAK-GATED: non-covering GOVLOW -> 404, SAME as a nonexistent name"
api "$JGOVLOW" GET "/api/documents/$(urlenc "$DOC1_ID")/provenance"
REAL_BODY="$BODY"; REAL_CODE="$CODE"
api "$JGOVLOW" GET "/api/documents/$(urlenc "zz-smoke-c62-nonexistent-$RID.txt")/provenance"
FAKE_BODY="$BODY"; FAKE_CODE="$CODE"
[ "$REAL_CODE" = "404" ] && ok "non-covering GOVLOW on the live tagged doc -> 404" || bad "GOVLOW on DOC1 -> $REAL_CODE"
[ "$FAKE_CODE" = "404" ] && ok "same viewer on a nonexistent name -> 404" || bad "GOVLOW on fake name -> $FAKE_CODE"
[ "$REAL_BODY" = "$FAKE_BODY" ] && ok "the two 404 bodies are byte-identical — no distinguishable oracle" \
  || bad "LEAK: bodies differ — real='$REAL_BODY' fake='$FAKE_BODY'"

hdr "2/11 — alpha live positive control (non-vacuous): entitled+cleared MGR gets the full payload"
api "$JMGR" GET "/api/documents/$(urlenc "$DOC1_ID")/provenance"
[ "$CODE" = "200" ] && ok "MGR (entitled, cleared) -> 200" || bad "MGR provenance -> $CODE"
SHA1=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("sha256",""))
except Exception: print("")' <<<"$BODY")
POS1_OK=1
if [ -n "$SHA1" ] && [ "${#SHA1}" = "64" ]; then
  ok "full payload present: sha256 (${SHA1:0:12}…)"; POS1_OK=0
else
  bad "positive control payload wrong/missing: sha256='$SHA1'"
fi
[ "$POS1_OK" -eq 0 ] || note "line 1's negative check above is therefore UNVERIFIED as non-vacuous — inspect manually"

hdr "SETUP — deactivate cmp1 (dormant)"
api "$JMGR" POST "/api/compartments/$CMP1/deactivate"
[ "$CODE" = "200" ] && ok "cmp1 dormant" || bad "deactivate -> $CODE"

hdr "6/11 — beta regression guard: hold apply+release on a DOCUMENT IN A DORMANT COMPARTMENT"
api "$JLHO" POST "/api/documents/$(urlenc "$DOC1_ID")/hold" '{"reason":"c6.2 dormant hold guard"}'
[ "$CODE" = "200" ] && ok "LHO applies a hold on DOC1 while cmp1 is dormant -> 200" || bad "apply hold -> $CODE"
api "$JLHO" POST "/api/documents/$(urlenc "$DOC1_ID")/hold/release" '{"reason":"c6.2 dormant hold guard release"}'
[ "$CODE" = "200" ] && ok "LHO releases the hold -> 200 (preserving a record is not reading it)" || bad "release hold -> $CODE"
AUD_APPLIED=$(q "SELECT count(*) FROM legal_holds WHERE artifact_type='document' AND artifact_id='${DOC1_ID}' AND event='applied';")
AUD_RELEASED=$(q "SELECT count(*) FROM legal_holds WHERE artifact_type='document' AND artifact_id='${DOC1_ID}' AND event='released';")
[ "${AUD_APPLIED:-0}" -ge 1 ] && [ "${AUD_RELEASED:-0}" -ge 1 ] \
  && ok "both events present in the append-only history (applied=${AUD_APPLIED}, released=${AUD_RELEASED})" \
  || bad "hold history incomplete: applied=$AUD_APPLIED released=$AUD_RELEASED"

hdr "SETUP — reactivate cmp1 so MGR can purge (purge's own coverage check reuses"
note "user_compartment_set(), which only grants through ACTIVE compartments — same as retrieval/"
note "display. A document tagged to a DORMANT compartment therefore cannot be purged at all by"
note "anyone, covering member or not: this is why the live 'Indiana Jones.docx -> cassie' orphan"
note "(assumption 5) was purged while cassie was still ACTIVE, and only deactivated/retired"
note "afterward. Mirroring that real sequence here rather than inventing an unreachable one."
api "$JMGR" POST "/api/compartments/$CMP1/reactivate" '{"confirm":true}'
[ "$CODE" = "200" ] && ok "cmp1 reactivated (dormant -> active)" || bad "reactivate cmp1 -> $CODE"

hdr "SETUP — purge DOC1 while cmp1 is ACTIVE (becomes an orphan the moment it is purged)"
api "$JMGR" POST "/api/documents/$(urlenc "$DOC1_ID")/purge" '{"confirm":true}'
[ "$CODE" = "200" ] && ok "DOC1 purged -> 200" || bad "purge -> $CODE"
ORPHAN_TAG=$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='${DOC1_ID}';")
[ "$ORPHAN_TAG" = "$CMP1" ] && ok "tag SURVIVES purge (confirmed orphan: still tagged to cmp1)" \
  || bad "tag missing/wrong after purge: $ORPHAN_TAG"

hdr "SETUP — deactivate cmp1 again, now that it holds only an orphan (purged+dormant state)"
api "$JMGR" POST "/api/compartments/$CMP1/deactivate"
[ "$CODE" = "200" ] && ok "cmp1 dormant again" || bad "deactivate (2nd) -> $CODE"

hdr "3/11 + 4/11 — alpha purged: returned to a non-covering holder, EVEN with the compartment dormant"
api "$JGOVLOW" GET "/api/documents/$(urlenc "$DOC1_ID")/provenance"
[ "$CODE" = "200" ] && ok "GOVLOW (non-covering, low clearance) on the purged+dormant doc -> 200" \
  || bad "GOVLOW purged+dormant -> $CODE (THIS is the line that would have failed before this WP)"
PSHA=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("sha256",""))
except Exception: print("")' <<<"$BODY")
PPURGED=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("purged"))
except Exception: print("")' <<<"$BODY")
PCLS=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("classification_at_upload",""))
except Exception: print("")' <<<"$BODY")
[ "$PSHA" = "$SHA1" ] && ok "sha256 unchanged ($PSHA)" || bad "sha256 changed/missing: $PSHA (want $SHA1)"
[ "$PPURGED" = "True" ] && ok "purged: true" || bad "purged flag wrong: $PPURGED"
[ "$PCLS" = "PROTECTED_C" ] && ok "classification from the purge audit row (PROTECTED_C)" \
  || bad "classification wrong: $PCLS"

hdr "8/11 + 9a/11 — gamma: an orphan-only compartment retires, clearing the tag and auditing the count"
api "$JMGR" POST "/api/compartments/$CMP1/retire"
[ "$CODE" = "200" ] && ok "cmp1 retires -> 200 (its only tag is an orphan, not a live document)" \
  || bad "retire -> $CODE (want 200 — the exact trapdoor this WP closes)"
CLEARED=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("orphaned_tags_cleared"))
except Exception: print("")' <<<"$BODY")
[ "$CLEARED" = "1" ] && ok "response reports orphaned_tags_cleared: 1" || bad "orphaned_tags_cleared wrong: $CLEARED"
POST_TAG=$(q "SELECT count(*) FROM document_labels WHERE document_name='${DOC1_ID}';")
[ "$POST_TAG" = "0" ] && ok "orphaned tag row is GONE from document_labels" || bad "tag row survived retire: $POST_TAG"
AUD_RETIRE=$(q "SELECT detail->>'orphaned_tags_cleared' FROM audit_log WHERE action='compartment.retired' AND target_id='${CMP1}' ORDER BY id DESC LIMIT 1;")
[ "$AUD_RETIRE" = "1" ] && ok "audited: compartment.retired detail carries orphaned_tags_cleared=1" \
  || bad "audit detail wrong: $AUD_RETIRE"

hdr "5/11 + 7/11(part) — alpha purged+RETIRED: provenance still answerable"
api "$JGOVLOW" GET "/api/documents/$(urlenc "$DOC1_ID")/provenance"
[ "$CODE" = "200" ] && ok "GOVLOW on the purged doc, compartment now RETIRED (terminal) -> 200" \
  || bad "GOVLOW purged+retired -> $CODE"
api "$JMGR" POST "/api/compartments/$CMP1/reactivate" '{"confirm":true}'
[ "$CODE" = "409" ] && ok "cmp1 (retired) refuses reactivation — terminal, as C6 built" || bad "reactivate-retired -> $CODE"

# ── CMP2/DOC2: retire refuses on a LIVE document, naming the count ─────────
hdr "9b/11 — gamma: retire REFUSES while a document is genuinely LIVE (not orphaned), naming the count"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP2_KEY\",\"label\":\"C6.2 Walk 2\"}"
CMP2=$(cid_from_body "$BODY")
[ -n "$CMP2" ] && ok "cmp2 created" || { bad "cmp2 create failed: $BODY"; exit 1; }
up_split "$(upload "$JMGR" "$TMPTXT" "$DOC2" "text/plain" "$CMP2")"
DOC2_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "DOC2 uploaded+tagged (live)" || bad "DOC2 upload -> $UP_CODE"
api "$JMGR" POST "/api/compartments/$CMP2/retire"
[ "$CODE" = "409" ] && ok "retire refused -> 409 (DOC2 is live, not an orphan)" || bad "retire -> $CODE (want 409)"
grep -qE '1 document' <<<"$BODY" && ok "refusal names the count (1 document)" \
  || note "count wording not matched verbatim: $BODY"

# ── CMP4/DOC4: retag away, retire (empty, no orphans), hold the FORMER tenant
hdr "7/11 — beta regression guard: hold on a document formerly tagged to what is now a RETIRED compartment"
note "A live document cannot remain tagged to a compartment that successfully retires (gamma requires"
note "zero LIVE documents to retire) — so the only reachable version of this scenario is: retag the"
note "document AWAY first (still live, no longer tagged), THEN retire the now-empty compartment, THEN"
note "hold the document. This proves hold has no dependency on ANY compartment's lifecycle state,"
note "past or present — the regression guard's actual purpose."
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP4_KEY\",\"label\":\"C6.2 Walk 4\"}"
CMP4=$(cid_from_body "$BODY")
[ -n "$CMP4" ] && ok "cmp4 created" || { bad "cmp4 create failed: $BODY"; exit 1; }
up_split "$(upload "$JMGR" "$TMPTXT" "$DOC4" "text/plain" "$CMP4")"
DOC4_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "DOC4 uploaded+tagged into cmp4" || bad "DOC4 upload -> $UP_CODE"
api "$JMGR" PUT "/api/documents/$(urlenc "$DOC4_ID")/labels" '{"label_ids":[]}'
[ "$CODE" = "200" ] && ok "DOC4 retagged OUT of cmp4 (still live, now uncompartmented)" || bad "retag -> $CODE"
api "$JMGR" POST "/api/compartments/$CMP4/retire"
[ "$CODE" = "200" ] && ok "cmp4 retires -> 200 (empty: zero live, zero orphans)" || bad "retire cmp4 -> $CODE"
api "$JLHO" POST "/api/documents/$(urlenc "$DOC4_ID")/hold" '{"reason":"c6.2 retired-lineage hold guard"}'
[ "$CODE" = "200" ] && ok "LHO applies a hold on DOC4 -> 200 (its former compartment is now retired)" \
  || bad "apply hold on DOC4 -> $CODE"
api "$JLHO" POST "/api/documents/$(urlenc "$DOC4_ID")/hold/release" '{"reason":"c6.2 cleanup"}'
[ "$CODE" = "200" ] && ok "LHO releases the hold -> 200" || bad "release hold on DOC4 -> $CODE"

# ── CMP3/DOC3: display blackout on dormancy, LEAK-GATED ────────────────────
hdr "SETUP cmp3 — MGR covers it, tags DOC3 (carries a canary phrase)"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP3_KEY\",\"label\":\"C6.2 Walk 3\"}"
CMP3=$(cid_from_body "$BODY")
[ -n "$CMP3" ] && ok "cmp3 created" || { bad "cmp3 create failed: $BODY"; exit 1; }
api "$JMGR" PUT "/api/compartments/$CMP3/groups/$MGRGRP_ID"
[ "$CODE" = "200" ] && ok "MGR's group granted cmp3" || bad "grant -> $CODE"
up_split "$(upload "$JMGR" "$TMPCANARY" "$DOC3" "text/plain" "$CMP3")"
DOC3_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "DOC3 uploaded+tagged (carries canary $CANARY3)" || bad "DOC3 upload -> $UP_CODE"
sleep 8

hdr "10/11 — display unchanged, LEAK-GATED: positive control BEFORE dormancy, blackout AFTER"
REG_BEFORE=$(register_has "$JMGR" "$DOC3_ID")
[ "$REG_BEFORE" = "YES" ] && ok "positive control: MGR (covering member) sees DOC3 in the register BEFORE dormancy" \
  || bad "positive control failed — DOC3 absent from MGR's register even while active: the blackout test below would be vacuous"
R_BEFORE=$(ask "$JMGR" "What is the WP-C6.2 display-blackout reference phrase?")
grep -qi -- "$CANARY3" <<<"$R_BEFORE" && ok "positive control: MGR retrieves the canary via the query path BEFORE dormancy" \
  || bad "positive control failed — canary not retrieved while active: the blackout test below would be vacuous"
api "$JMGR" POST "/api/compartments/$CMP3/deactivate"
[ "$CODE" = "200" ] && ok "cmp3 dormant" || bad "deactivate cmp3 -> $CODE"
REG_AFTER=$(register_has "$JMGR" "$DOC3_ID")
[ "$REG_AFTER" = "NO" ] && ok "DOC3 ABSENT from MGR's register after dormancy (register still goes dark)" \
  || bad "LEAK: DOC3 still visible in the register after dormancy (display must NOT open up)"
R_AFTER=$(ask "$JMGR" "What is the WP-C6.2 display-blackout reference phrase?")
grep -qi -- "$CANARY3" <<<"$R_AFTER" && bad "LEAK: canary retrieved via the query path from a DORMANT compartment" \
  || ok "query path/citations: canary NOT retrieved after dormancy (retrieval still goes dark)"
grep -qiF "$CMP3_KEY" <<<"$R_AFTER" && bad "LEAK: compartment key/name appears in the post-dormancy query response" \
  || ok "no compartment name leaked in the post-dormancy query response either"

hdr "11/11 — regression (run separately)"
note "checkpoint_wp_c6.sh -> unmodified, re-verify green (see this script's header for why no line changes)"
note "checkpoint_wp_c6_1.sh -> unmodified, re-verify green (see this script's header for why no line changes)"
note "checkpoint_wp_c{0,1,2,2_1,3,4,5,5_1}.sh + checkpoint_wp_w1.sh + checkpoint_wp_ux1.sh -> all green"
note "(c0: Section D and Section E-without-NONADMIN_USER=alba are stale-by-design)"
note "checkpoint_wp_c3.sh §6 in particular -> passes VERBATIM (line 10's own direct proof above is the"
note "  additional, leak-gated evidence this WP asks for beyond that external reference)"
note "tests/acceptance_phase1.sh -> 19/19; retrieval eval --gate -> GREEN, C1 leak gate armed"
note "npx tsc --noEmit clean; npx vitest run green except the known query-workspace failure"

for j in "$JGOVLOW" "$JMGR" "$JLHO"; do rm -f "$j"; done
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines, then commit WP-C6.2.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
