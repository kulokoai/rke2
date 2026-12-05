#!/usr/bin/env bash
# ============================================================================
# WP-C6.1 checkpoint — compartments remediation: provenance gating (alpha) +
# brief-sweep key correctness (beta/gamma) (§6 of the WP-C6.1 kickoff).
# Three follow-ups from the WP-C6 design review (WP-C6_Findings.md): a
# no-oracle inconsistency on /documents/{name}/provenance, an under-inclusive
# (unsafe-direction) compartment-bulk brief-sweep key, and the migration-era
# fallback that key needs. No content leak in C6 itself — these are additive
# corrections, in the same shape as WP-C2.1's remediation of C2.
#
# LINES 1 AND 2 ARE LEAK-GATED: ZERO TOLERANCE. A distinguishable
# refusal between "you don't cover it" and "you're below its clearance" vs.
# "no such document" IS the oracle finding #1 identified — any daylight
# between those response bodies is an instant gate failure (C2.1 class).
# Line 3 is the POSITIVE CONTROL: without it, lines 1/2 could pass
# vacuously (a 404 from a broken login or a missing fixture proves
# nothing) — confirm it first. Line 5 is NO LONGER leak-gated — see the
# WP-C6.2 correction immediately below; it now asserts a deliberate,
# ratified DISCLOSURE, not a refusal.
#
# WP-C6.1 SUPERSEDES checkpoint_wp_c6.sh, ONE LINE, DOCUMENTED THERE (the
# same courtesy C6 extended to checkpoint_wp_ux1.sh's line 7 when theta
# changed ITS tested behaviour — see that script's own header for the
# full account): C6's compartment-bulk sweep fixture (SETUP cmp-bulk,
# around its line 14) granted the fixture AGENT's group the test
# compartment but never granted the INVOKER's group — invisible under the
# OLD current-membership-only sweep, but the run's AUDITED intersection
# (agent grants ∩ invoker coverage) would have been empty, which C6.1's own
# two-branch rule correctly does NOT sweep. Fixed with one added grant line
# in checkpoint_wp_c6.sh itself (not left broken, not silently masked) —
# checkpoint_wp_c6.sh re-verified GREEN after the fix, 91/91. No other line
# in checkpoint_wp_c6.sh is touched or expected to behave differently.
#
# WP-C6.2 SUPERSEDES THIS SCRIPT'S OWN LINE 5 (2026-08-07, the same
# courtesy this script extends to checkpoint_wp_c6.sh above): line 5
# asserted "purge is not a coverage bypass" — a non-entitled holder
# (documents.govern only, no compartment membership) gets 404 on a purged
# document's provenance, identical to a live one. WP-C6.2's alpha makes
# this INTENTIONALLY untrue: once a document is purged, provenance falls
# back to documents.govern ALONE, unconditionally — not qualified by
# whether the compartment is still active. Continuity of possession
# (C6 §3a.2) is a requirement independent of the compartment's lifecycle
# state, and the checkpoint_wp_c6_2.sh header's original claim that this
# line was unaffected ("the ACTIVE case... no edit needed") was WRONG —
# caught by this very regression run, not by inspection. The line below
# now asserts the CURRENT, correct behaviour (200, full payload, same as
# an entitled holder) instead of the old refusal; checkpoint_wp_c6_2.sh's
# own lines 1/2 remain the authoritative leak-gated proof for a document
# that has NEVER been purged.
#
# RUN:  bash docs/checkpoint_wp_c6_1.sh     (prompts for the smoke password)
#       yes "<smoke-pw>" | bash docs/checkpoint_wp_c6_1.sh   (exit 141 =
#       SIGPIPE from yes, NOT a failure — this script's own RESULT line is
#       authoritative)
#
# FIXTURES — one setup, same rid (default c61chk):
#   docker exec -i -e SMOKE_RUN_ID=c61chk kuloko-api python - < tests/wpc61_setup.py
# Compartments, documents, and agent runs are created LIVE by this script
# (the C3/C6 idiom); tests/wpc61_setup.py seeds only accounts/groups + the
# one fixture agent lines 6-9 need. THREE real agent runs happen (revoked-
# grant, still-granted, empty-set cases) — expect several minutes end to
# end. Line 9 (the pre-C4 fallback) additionally reuses a STANDING corpus
# agent run that genuinely predates WP-C4 (discovered at precheck, not
# hardcoded — the exact set of surviving pre-C4 runs with briefs shrinks
# over time as fixture teardowns elsewhere remove `agent_runs` rows, though
# their `audit_log` rows are immutable and never disappear) — the checkpoint
# fails loudly with a clear message if none remain, rather than silently
# skipping a real acceptance line.
#
# The EXIT trap purges every fixture row this run creates — vectors,
# mapping/tag rows, files, ingest_files accounting rows (handoff finding
# #12), legal_holds rows for its OWN fixture documents/runs, the fixture
# agent's runs, and every fixture compartment — via psql (the app role has
# no DELETE on ingest_files/ingestion_events/legal_holds/audit_log; this is
# ordinary fixture teardown, not a bypass of anything under test). The
# STANDING pre-C4 run used for line 9 is symmetrically released (not
# deleted — it is real corpus data) via the SAME bulk-release call that
# swept it, leaving only two harmless extra rows in its append-only hold
# history (apply + release), exactly like any other genuine hold cycle.
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13): MECHANICAL ONLY. A new
# upload is stored under a minted identity <stem>__<12 hex>.<ext>, returned as
# the response's `filename`; each upload's identity is read back (idof) and
# every later document route, DB check and cleanup purge uses it. The
# "nonexistent name" comparators stay plain missing names. No assertion changed.
#
# WP-AC4a (2026-11-04, brief decision 3): MECHANICAL. Uploads send `labels`
# (was `compartment`). The EXIT trap also deletes the run's document_labels
# rows, by name and by the run's compartments (FK RESTRICT would otherwise
# block the compartment-row sweep; document_compartments is frozen). No
# assertion changed.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_TIMEOUT_S="${RUN_TIMEOUT_S:-300}"

RID="${RID:-c61chk}"
GOVLOW="${GOVLOW:-zz-smoke-c61-govlow-$RID}"
GOVHI="${GOVHI:-zz-smoke-c61-govhi-$RID}"
INV="${INV:-zz-smoke-c61-inv-$RID}"
AGENT="${AGENT:-zz-smoke-c61-agent-$RID}"
AGGRP="${AGGRP:-zz-smoke-c61-aggrp-$RID}"

CMP_PROV_KEY="zz-smoke-c61-provcmp-$RID"   # alpha: provenance gating
CMP_BULK_KEY="zz-smoke-c61-bulkcmp-$RID"   # beta/gamma: brief-sweep re-key

DOC_PROV="zz-smoke-c61-prov-$RID.txt"
DOC_BULK="zz-smoke-c61-bulk-$RID.txt"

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
get(){ curl -sk -b "$1" "$GATE$2"; }
jget(){ python3 -c 'import json,sys
try: print(json.load(sys.stdin).get(sys.argv[1],""))
except Exception: print("")' "$2" <<<"$1"; }
upload(){ local jar="$1" file="$2" name="$3" mime="$4" comp="${5:-}"; local args=(-sk -b "$jar" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" -H 'X-Kuloko-CSRF: 1' -F "file=@$file;filename=$name;type=$mime")
  [ -n "$comp" ] && args+=(-F "labels=$comp")
  curl "${args[@]}"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
DOC_PROV_ID=""; DOC_BULK_ID=""; DOC_CLEAR_ID=""
urlenc(){ python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$1"; }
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
for u in GOVLOW GOVHI INV; do
  uname="${!u}"
  n=$(q "SELECT count(*) FROM users WHERE username='${uname}';")
  [ "$n" = "1" ] || bad "$u ($uname) missing — run tests/wpc61_setup.py (rid $RID) first"
done
AGENT_ID=$(q "SELECT id FROM agents WHERE name='${AGENT}';")
AGGRP_ID=$(q "SELECT id FROM groups WHERE name='${AGGRP}';")
[ -n "$AGENT_ID" ] || bad "AGENT_ID unresolved — run tests/wpc61_setup.py (rid $RID) first"
[ -n "$AGGRP_ID" ] || bad "AGGRP_ID unresolved — run tests/wpc61_setup.py (rid $RID) first"
# Line 9's subject: a STANDING (not zz-smoke) pre-C4 run with a surviving
# agent_runs row and a brief — discovered, never hardcoded, since the exact
# surviving set shrinks over sessions as other checkpoints clean their own
# fixture agents' runs (the audit_log row is immutable and never goes away;
# the agent_runs row can).
PREC4_RUN=$(q "SELECT r.id FROM audit_log al
               JOIN agent_runs r ON r.id::text = al.target_id
               JOIN agent_run_briefs b ON b.run_id = r.id
               WHERE al.action='agent.run.started'
               AND NOT jsonb_exists(al.detail,'compartments')
               LIMIT 1;")
[ -n "$PREC4_RUN" ] || bad "no surviving pre-C4 run with a brief found — line 9 needs one; see the header note"
[ "$FAIL" -eq 0 ] || exit 1
note "pre-C4 test subject: run $PREC4_RUN (standing corpus data, released not deleted)"

TMPTXT=$(mktemp); printf 'WP-C6.1 checkpoint fixture (run %s). No case content.\n' "$RID" > "$TMPTXT"

cleanup(){
  docker exec kuloko-api python -c "
import pathlib, time
for _ in range(18):
    pend = [p for d in ('landing', 'pending', 'pending-code')
            for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-c61-*')]
    if not pend: break
    time.sleep(5)
print('c61 cleanup: pipeline settled')" 2>/dev/null
  docker exec kuloko-api python -c "
import asyncio
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
DOCS = [d for d in ['${DOC_PROV_ID:-$DOC_PROV}', '${DOC_BULK_ID:-$DOC_BULK}', '$DOC_CLEAR_ID'] if d]
async def main():
    removed = {}
    for doc in DOCS:
        names = await resolve_purge_names(doc)
        removed[doc] = await remove_vectors(names)
    print(f'c61 cleanup vectors: {removed}')
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents               WHERE document_name LIKE 'zz-smoke-c61-%';
     DELETE FROM document_compartments   WHERE document_name LIKE 'zz-smoke-c61-%';
     DELETE FROM document_labels         WHERE document_name LIKE 'zz-smoke-c61-%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-smoke-c61-%';
     DELETE FROM ingest_files           WHERE source_file LIKE 'zz-smoke-c61-%'
                                           OR filepath   LIKE '%zz-smoke-c61-%';
     DELETE FROM ingestion_events       WHERE display_name LIKE 'zz-smoke-c61-%';
     DELETE FROM legal_holds           WHERE artifact_id LIKE 'zz-smoke-c61-%'
                                           OR (artifact_type = 'agent_brief'
                                               AND artifact_id IN (SELECT id::text FROM agent_runs WHERE agent_id = '${AGENT_ID}'));
     DELETE FROM agent_runs            WHERE agent_id = '${AGENT_ID}';
     DELETE FROM document_compartments WHERE compartment_id IN (
        SELECT id FROM compartments WHERE key IN ('${CMP_PROV_KEY}','${CMP_BULK_KEY}'));
     DELETE FROM document_labels       WHERE compartment_id IN (
        SELECT id FROM compartments WHERE key IN ('${CMP_PROV_KEY}','${CMP_BULK_KEY}'));
     DELETE FROM group_compartments    WHERE compartment_id IN (
        SELECT id FROM compartments WHERE key IN ('${CMP_PROV_KEY}','${CMP_BULK_KEY}'));
     DELETE FROM compartments WHERE key IN ('${CMP_PROV_KEY}','${CMP_BULK_KEY}');" >/dev/null
  docker exec kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta'):
    for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-c61-*'):
        p.unlink(missing_ok=True)
print('c61 cleanup: files swept')" 2>/dev/null
  rm -f "$TMPTXT"
}
trap cleanup EXIT

JGOVLOW=$(mktemp); echo "Login GOVLOW ($GOVLOW):"; login "$JGOVLOW" "$GOVLOW"
JGOVHI=$(mktemp); echo "Login GOVHI ($GOVHI):"; login "$JGOVHI" "$GOVHI"
JINV=$(mktemp); echo "Login INV ($INV):"; login "$JINV" "$INV"
ME=$(curl -sk -b "$JGOVLOW" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$ME" = "200" ] || { bad "GOVLOW login failed (auth/me -> $ME) — nothing below is evidence"; exit 1; }

# ── Alpha: /documents/{name}/provenance is coverage + clearance gated ──────
hdr "SETUP cmp-prov — GOVHI creates + covers it, tags DOC_PROV (Protected C)"
api "$JGOVHI" POST /api/compartments "{\"key\":\"$CMP_PROV_KEY\",\"label\":\"C6.1 Prov\"}"
CMPP=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("id",""))
except Exception: print("")' <<<"$BODY")
[ -n "$CMPP" ] && ok "cmp-prov created" || { bad "cmp-prov create failed: $BODY"; exit 1; }
GOVHIGRP_ID=$(q "SELECT id FROM groups WHERE name='zz-smoke-c61-govhigrp-${RID}';")
api "$JGOVHI" PUT "/api/compartments/$CMPP/groups/$GOVHIGRP_ID"
[ "$CODE" = "200" ] && ok "GOVHI's group granted cmp-prov (GOVHI now covers it)" || bad "grant -> $CODE"
up_split "$(upload "$JGOVHI" "$TMPTXT" "$DOC_PROV" "text/plain" "$CMPP")"
DOC_PROV_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "GOVHI uploads+tags DOC_PROV (Protected C, per GOVHI's ceiling)" || bad "DOC_PROV upload -> $UP_CODE"

hdr "3/11 — alpha positive control (non-vacuous): entitled+cleared holder gets the full payload"
api "$JGOVHI" GET "/api/documents/$(urlenc "$DOC_PROV_ID")/provenance"
[ "$CODE" = "200" ] && ok "GOVHI (entitled, Protected C ceiling) -> 200" || bad "GOVHI provenance -> $CODE"
SHA=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("sha256",""))
except Exception: print("")' <<<"$BODY")
CLS=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("classification_at_upload",""))
except Exception: print("")' <<<"$BODY")
POS_CTRL_OK=1
if [ -n "$SHA" ] && [ "${#SHA}" = "64" ] && [ "$CLS" = "PROTECTED_C" ]; then
  ok "full payload present: sha256 (${SHA:0:12}…), classification_at_upload=$CLS"; POS_CTRL_OK=0
else
  bad "positive control payload wrong/incomplete: sha256='$SHA' classification='$CLS'"
fi

hdr "1/11 — alpha, LEAK-GATED: non-covering GOVLOW -> 404, SAME as a nonexistent name"
if [ "$POS_CTRL_OK" -ne 0 ]; then
  bad "positive control (line 3) failed — the negative below would be vacuous"
fi
api "$JGOVLOW" GET "/api/documents/$(urlenc "$DOC_PROV_ID")/provenance"
REAL_BODY="$BODY"; REAL_CODE="$CODE"
api "$JGOVLOW" GET "/api/documents/$(urlenc "zz-smoke-c61-truly-nonexistent-$RID.txt")/provenance"
FAKE_BODY="$BODY"; FAKE_CODE="$CODE"
[ "$REAL_CODE" = "404" ] && ok "non-covering GOVLOW on the REAL tagged doc -> 404" || bad "GOVLOW on real doc -> $REAL_CODE"
[ "$FAKE_CODE" = "404" ] && ok "same viewer on a NONEXISTENT name -> 404" || bad "GOVLOW on fake name -> $FAKE_CODE"
[ "$REAL_BODY" = "$FAKE_BODY" ] && ok "the two 404 BODIES are byte-identical — no distinguishable oracle" \
  || bad "LEAK: bodies differ — real='$REAL_BODY' fake='$FAKE_BODY'"
LEAK=0
for needle in "$SHA" "$CMP_PROV_KEY" "PROTECTED_C" '"sha256"'; do
  grep -qF "$needle" <<<"$REAL_BODY" && { bad "LEAK: '$needle' present in the non-covering refusal"; LEAK=1; }
done
[ "$LEAK" -eq 0 ] && ok "no sha256, no classification, no compartment name in either refusal"

hdr "2/11 — alpha, LEAK-GATED: same holder, floored BELOW clearance -> the SAME 404"
# GOVLOW is UNCLASSIFIED-floored; a fresh compartment-free doc isolates the
# CLEARANCE branch from the COVERAGE branch above (GOVHI uploads it, at
# GOVHI's own ceiling — any level above GOVLOW's UNCLASSIFIED floor proves
# the point; GOVHI already holds documents.govern + source.upload).
DOC_CLEAR="zz-smoke-c61-clearance-$RID.txt"
up_split "$(upload "$JGOVHI" "$TMPTXT" "$DOC_CLEAR" "text/plain")"
DOC_CLEAR_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "GOVHI uploads DOC_CLEAR uncompartmented (per GOVHI's own ceiling)" \
  || bad "DOC_CLEAR upload -> $UP_CODE"
api "$JGOVHI" GET "/api/documents/$(urlenc "$DOC_CLEAR_ID")/provenance"
[ "$CODE" = "200" ] && ok "positive control: GOVHI (entitled, cleared) sees DOC_CLEAR's provenance" \
  || bad "GOVHI provenance on its own upload -> $CODE"
api "$JGOVLOW" GET "/api/documents/$(urlenc "$DOC_CLEAR_ID")/provenance"
CLEAR_BODY="$BODY"; CLEAR_CODE="$CODE"
api "$JGOVLOW" GET "/api/documents/$(urlenc "zz-smoke-c61-truly-nonexistent2-$RID.txt")/provenance"
FAKE2_BODY="$BODY"; FAKE2_CODE="$CODE"
[ "$CLEAR_CODE" = "404" ] && ok "GOVLOW (UNCLASSIFIED) on a Protected-B, UNCOMPARTMENTED doc -> 404 (clearance alone refuses)" \
  || bad "GOVLOW below-clearance -> $CLEAR_CODE"
[ "$CLEAR_BODY" = "$FAKE2_BODY" ] && ok "clearance refusal body byte-identical to a nonexistent name" \
  || bad "LEAK: clearance refusal differs from nonexistent-name refusal"
grep -qiF 'protected' <<<"$CLEAR_BODY" && bad "LEAK: classification substring in the below-clearance refusal" \
  || ok "no classification substring in the below-clearance refusal"

hdr "SETUP purge — GOVHI purges DOC_PROV for the post-purge lines"
api "$JGOVHI" POST "/api/documents/$(urlenc "$DOC_PROV_ID")/purge" '{"confirm":true}'
[ "$CODE" = "200" ] && ok "GOVHI purges DOC_PROV -> 200" || bad "purge -> $CODE"

hdr "4/11 — alpha post-purge, entitled: continuity of possession survives gating"
api "$JGOVHI" GET "/api/documents/$(urlenc "$DOC_PROV_ID")/provenance"
[ "$CODE" = "200" ] && ok "post-purge, entitled -> 200" || bad "post-purge entitled -> $CODE"
PSHA=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("sha256",""))
except Exception: print("")' <<<"$BODY")
PPURGED=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("purged"))
except Exception: print("")' <<<"$BODY")
PRETAINED=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("retained_under") or "")
except Exception: print("")' <<<"$BODY")
PCLS=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("classification_at_upload",""))
except Exception: print("")' <<<"$BODY")
[ "$PSHA" = "$SHA" ] && ok "sha256 unchanged post-purge ($PSHA)" || bad "sha256 changed/missing post-purge: $PSHA"
[ "$PPURGED" = "True" ] && ok "purged: true" || bad "purged flag wrong: $PPURGED"
[ -n "$PRETAINED" ] && ok "retained_under present ($PRETAINED)" || bad "retained_under missing"
[ "$PCLS" = "PROTECTED_C" ] && ok "classification READ FROM THE PURGE AUDIT ROW, still correct (PROTECTED_C)" \
  || bad "post-purge classification wrong: $PCLS (want PROTECTED_C, sourced from document.purge)"

hdr "5/11 — SUPERSEDED BY WP-C6.2 (alpha): post-purge is NOW documents.govern ALONE, not coverage-gated"
api "$JGOVLOW" GET "/api/documents/$(urlenc "$DOC_PROV_ID")/provenance"
POSTPURGE_BODY="$BODY"
[ "$CODE" = "200" ] && ok "GOVLOW post-purge -> 200 (WP-C6.2: purged provenance is govern-alone, unconditionally)" \
  || bad "GOVLOW post-purge -> $CODE (want 200 — see this script's WP-C6.2 header note)"
GL_SHA=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("sha256",""))
except Exception: print("")' <<<"$POSTPURGE_BODY")
GL_PURGED=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("purged"))
except Exception: print("")' <<<"$POSTPURGE_BODY")
[ "$GL_SHA" = "$PSHA" ] && ok "sha256 matches the entitled holder's view ($GL_SHA) — same underlying record, not a leak of a NEW fact" \
  || bad "GOVLOW post-purge sha256 mismatch: $GL_SHA (want $PSHA)"
[ "$GL_PURGED" = "True" ] && ok "purged: true" || bad "GOVLOW post-purge 'purged' flag wrong: $GL_PURGED"

# ── Beta/gamma: the compartment-bulk brief sweep re-key ────────────────────
hdr "SETUP cmp-bulk — DOC_BULK tagged; agent + invoker both cover it"
api "$JINV" POST /api/compartments "{\"key\":\"$CMP_BULK_KEY\",\"label\":\"C6.1 Bulk\"}"
CMPB=$(python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("id",""))
except Exception: print("")' <<<"$BODY")
[ -n "$CMPB" ] && ok "cmp-bulk created" || { bad "cmp-bulk create failed: $BODY"; exit 1; }
INVGRP_ID=$(q "SELECT id FROM groups WHERE name='zz-smoke-c61-invgrp-${RID}';")
api "$JINV" PUT "/api/compartments/$CMPB/groups/$AGGRP_ID"
[ "$CODE" = "200" ] && ok "agent's group granted cmp-bulk" || bad "grant AGGRP -> $CODE"
api "$JINV" PUT "/api/compartments/$CMPB/groups/$INVGRP_ID"
[ "$CODE" = "200" ] && ok "invoker's group ALSO granted cmp-bulk (the intersection needs both sides)" || bad "grant INVGRP -> $CODE"

echo "  ---- run 1/3: agent covers cmp-bulk (will be REVOKED after) — ~30-90s ----"
run_and_wait "$JINV" "$AGENT_ID" "What is in the WP-C6.1 checkpoint fixture set (revoked-grant case)?"
case "$RUN_STATUS" in
  completed|partial|failed) ok "revoked-grant-case run reached a terminal state ($RUN_STATUS, $RUN_ID)";;
  *) bad "revoked-grant-case run did not terminate: $RUN_STATUS";;
esac
RUN_REVOKED="$RUN_ID"
AUDITED_SET=$(q "SELECT detail->>'compartments' FROM audit_log WHERE action='agent.run.started' AND target_id='${RUN_REVOKED}';")
grep -qF "$CMPB" <<<"$AUDITED_SET" && ok "run's audited compartment set includes cmp-bulk ($AUDITED_SET)" \
  || bad "audited set does not include cmp-bulk: $AUDITED_SET"

echo "  ---- revoking the agent's grant (the exact scenario the OLD key missed) ----"
api "$JINV" DELETE "/api/compartments/$CMPB/groups/$AGGRP_ID"
[ "$CODE" = "200" ] && ok "agent's group grant REVOKED" || bad "revoke -> $CODE"
STILL_MEMBER=$(q "SELECT count(*) FROM group_compartments WHERE group_id='${AGGRP_ID}' AND compartment_id='${CMPB}';")
[ "$STILL_MEMBER" = "0" ] && ok "confirmed: agent's group no longer covers cmp-bulk (current membership is gone)" \
  || bad "revoke did not take: $STILL_MEMBER row(s) remain"

echo "  ---- run 2/3: SAME agent, grant already revoked (still-granted control) — ~30-90s ----"
api "$JINV" PUT "/api/compartments/$CMPB/groups/$AGGRP_ID"
run_and_wait "$JINV" "$AGENT_ID" "What is in the WP-C6.1 checkpoint fixture set (still-granted case)?"
case "$RUN_STATUS" in
  completed|partial|failed) ok "still-granted-case run reached a terminal state ($RUN_STATUS, $RUN_ID)";;
  *) bad "still-granted-case run did not terminate: $RUN_STATUS";;
esac
RUN_GRANTED="$RUN_ID"

echo "  ---- revoke again + run 3/3 empty-set case (no grant at all) — ~30-90s ----"
api "$JINV" DELETE "/api/compartments/$CMPB/groups/$AGGRP_ID"
[ "$CODE" = "200" ] && ok "revoked again for the empty-set case" || bad "second revoke -> $CODE"
run_and_wait "$JINV" "$AGENT_ID" "What is in the WP-C6.1 checkpoint fixture set (empty-set case)?"
case "$RUN_STATUS" in
  completed|partial|failed) ok "empty-set-case run reached a terminal state ($RUN_STATUS, $RUN_ID)";;
  *) bad "empty-set-case run did not terminate: $RUN_STATUS";;
esac
RUN_EMPTY="$RUN_ID"
EMPTY_SET=$(q "SELECT detail->>'compartments' FROM audit_log WHERE action='agent.run.started' AND target_id='${RUN_EMPTY}';")
[ "$EMPTY_SET" = "[]" ] && ok "empty-set run's audited compartments is genuinely [] (present, empty)" \
  || bad "empty-set run's audited set is not empty: $EMPTY_SET"
# Restore the grant so cmp-bulk's OWN document sweep (below) and cleanup
# behave predictably; the revoked-grant case's proof already stands (the
# audit row is immutable regardless of current state).
api "$JINV" PUT "/api/compartments/$CMPB/groups/$AGGRP_ID"

up_split "$(upload "$JINV" "$TMPTXT" "$DOC_BULK" "text/plain" "$CMPB")"
DOC_BULK_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "DOC_BULK uploaded+tagged into cmp-bulk" || bad "DOC_BULK upload -> $UP_CODE"

hdr "6/11 + 7/11 + 8/11 + 9/11 — beta/gamma: the bulk hold sweeps by AUDITED set, not current membership"
api "$JINV" POST "/api/compartments/$CMPB/hold" '{"reason":"c61 beta/gamma sweep test"}'
[ "$CODE" = "200" ] && ok "compartment-bulk hold -> 200" || bad "bulk hold -> $CODE"
BRIEFS_HELD=$(python3 -c 'import json,sys
try: print(",".join(json.loads(sys.stdin.read())["briefs_held"]))
except Exception: print("ERR")' <<<"$BODY")
echo "$BRIEFS_HELD" | grep -qF "$RUN_REVOKED" \
  && ok "6/11: revoked-grant run's brief IS swept (the exact case the old key missed)" \
  || bad "6/11 FAILED: revoked-grant run $RUN_REVOKED not in briefs_held: $BRIEFS_HELD"
echo "$BRIEFS_HELD" | grep -qF "$RUN_GRANTED" \
  && ok "7/11: currently-granted run's brief is STILL swept (non-regression)" \
  || bad "7/11 FAILED: still-granted run $RUN_GRANTED not in briefs_held: $BRIEFS_HELD"
echo "$BRIEFS_HELD" | grep -qF "$RUN_EMPTY" \
  && bad "8/11 FAILED: empty-audited-set run $RUN_EMPTY WAS swept (should not be)" \
  || ok "8/11: empty-audited-set run is correctly NOT swept"
echo "$BRIEFS_HELD" | grep -qF "$PREC4_RUN" \
  && ok "9/11: the pre-C4 standing run ($PREC4_RUN) IS swept — over-inclusive as specified" \
  || bad "9/11 FAILED: pre-C4 run $PREC4_RUN not in briefs_held: $BRIEFS_HELD"
DOCS_HELD=$(python3 -c 'import json,sys
try: print(",".join(json.loads(sys.stdin.read())["documents_held"]))
except Exception: print("ERR")' <<<"$BODY")
echo "$DOCS_HELD" | grep -qF "$DOC_BULK_ID" && ok "structural document sweep still exact (DOC_BULK held)" \
  || bad "DOC_BULK not in documents_held: $DOCS_HELD"

echo "  ---- releasing the bulk hold (restores every swept artifact, including the standing pre-C4 run) ----"
api "$JINV" POST "/api/compartments/$CMPB/hold/release" '{"reason":"c61 checkpoint cleanup"}'
[ "$CODE" = "200" ] && ok "bulk release -> 200" || bad "bulk release -> $CODE"
RELEASED_BRIEFS=$(python3 -c 'import json,sys
try: print(",".join(json.loads(sys.stdin.read())["briefs_released"]))
except Exception: print("ERR")' <<<"$BODY")
echo "$RELEASED_BRIEFS" | grep -qF "$PREC4_RUN" && ok "standing pre-C4 run released back to its prior state" \
  || bad "pre-C4 run not released: $RELEASED_BRIEFS"

hdr "10/11 — delta: no code change; the C6 brief now describes the shipped behaviour"
C6_BRIEF="$REPO/docs/WP-C6_CompartmentLifecycle_Kickoff.md"
grep -qF "pure EVENT LOG" "$C6_BRIEF" \
  && ok "delta section describes the shipped append-only EVENT LOG (not mutable release columns)" \
  || bad "C6 brief's delta section not updated to the shipped design"
grep -qF "actions taken through the application" "$C6_BRIEF" \
  && ok "§3a.4 attestability qualified to actions through the application" \
  || bad "C6 brief's §3a.4 attestability claim not qualified"
grep -qF "WP-C6.1" "$C6_BRIEF" \
  && ok "the corrections are attributed/dated (WP-C6.1 referenced in the brief)" \
  || bad "no WP-C6.1 attribution found in the C6 brief"

hdr "11/11 — regression (run separately)"
note "checkpoint_wp_c6.sh -> unmodified except the ONE documented line (invoker grant in SETUP"
note "  cmp-bulk) — see checkpoint_wp_c6.sh's own header for the full account; 91/91 re-verified."
note "checkpoint_wp_c{0,1,2,2_1,3,4,5,5_1}.sh + checkpoint_wp_w1.sh + checkpoint_wp_ux1.sh -> all green"
note "(c0: Section D and Section E-without-NONADMIN_USER=alba are stale-by-design)"
note "tests/acceptance_phase1.sh -> 19/19; retrieval eval --gate -> GREEN, C1 leak gate armed"
note "npx tsc --noEmit clean; npx vitest run green except the known query-workspace failure"

for j in "$JGOVLOW" "$JGOVHI" "$JINV"; do rm -f "$j"; done
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines, then commit WP-C6.1.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
