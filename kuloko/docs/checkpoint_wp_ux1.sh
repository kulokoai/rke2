#!/usr/bin/env bash
# ============================================================================
# WP-UX1 checkpoint — honest signals (§6 of the WP-UX1 kickoff, as LOCKED by
# the 2026-08-01 kickoff prompt): terminal upload state (α/β), the
# inherited-tag compartment cue (γ), the "None" relabel (δ), global session
# expiry (ε), and the no-content register filter (ζ).
#
# LINE MAP (the locked prompt counts 14 acceptance lines; the brief's §6
# enumerates 1–11 and the prompt adds the ζ + purge lines):
#   1–11  = kickoff §6 lines 1–11 verbatim (11 = regression, run separately)
#   12    = ζ leak gate: the status filter inherits clearance + compartment
#           filtering (a tagged no-content doc is ABSENT for a non-member)
#   13    = ζ mechanics: filter parameter on the SAME GET /api/documents —
#           rows filtered correctly, unknown value 422, same response shape
#   14    = no bulk purge endpoint exists; documents.purge stays per-document
# LINES 7 AND 12 ARE LEAK-GATED: ZERO TOLERANCE. Any compartment name, key,
# slug, label, or id in those payloads is an instant gate failure (C2.1
# class). Both have explicit positive controls first — a negative check that
# "passes" behind a failed login or missing fixture proves nothing.
#
# RUN:  bash docs/checkpoint_wp_ux1.sh     (prompts for the smoke password)
#       yes "<smoke-pw>" | bash docs/checkpoint_wp_ux1.sh   (exit 141 = SIGPIPE
#       from yes, NOT a failure — this script's RESULT line is the authority)
#
# FIXTURES — one setup, same rid (default ux1chk):
#   docker exec -i -e SMOKE_RUN_ID=ux1chk kuloko-api python - < tests/wpux1_setup.py
#   MEM  zz-smoke-ux1mem-<rid>  documents.compartment + upload/view; kestrel MEMBER
#   NON  zz-smoke-ux1non-<rid>  upload/view only, NO documents.compartment, no memberships
# The zero-text fixture is GENERATED here (image-only PDF via the pre-ingest
# container's PyMuPDF — never C3 Handcheck.pdf, which is dark to everyone).
# The EXIT trap purges the run's vectors, mapping/tag rows, files, AND its
# ingest_files accounting rows (handoff finding #12 — the app role has no
# DELETE on ingestion_events/ingest_files, so row cleanup goes through psql).
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13).
# MECHANICAL: a new upload is stored under a minted identity
# <stem>__<12 hex>.<ext>, returned as the response's `filename`. Each upload's
# identity is read back (idof) and the events feed, register, document routes
# and cleanup purge use it. Line 4's "re-upload" of the same fixture is sent
# as replace=<identity> (what re-uploading THE SAME document means after AC2;
# a plain upload would now be a second document and the watermark would be
# vacuous); its assertion is unchanged. Line 12's non-member negative also
# looks for the display name, since register rows now carry both.
# CHANGED ON PURPOSE — UX1-gamma, lines 6-7 (the inherited cue fires only on
# replace):
#   OLD: line 6 re-uploaded DOC_TAGGED by NAME with no compartment field ->
#        200 + inherited cue; line 7 NON's same-name re-upload -> 404 (C6-θ),
#        no decoration, no name.
#   NEW: line 6 sends that re-upload as replace=<identity>; same expectations.
#        Line 7: NON's same-name upload is now a NEW document -> 200, a fresh
#        identity, and NO decoration (it inherits nothing, so no cue can name
#        anything); the 404 moves to NON's REPLACE of the tagged identity.
#        The leak needles are checked on BOTH bodies.
#   WHY: WP-AC2 §3 — a new upload never touches an existing document, and the
#        only way to address one is an explicit, visibility-checked replace.
#
# WP-AC4a (2026-11-04, brief decision 3; docs/WP-AC4_Labels_Kickoff.md §4.4/4.6).
# MECHANICAL: uploads send `labels` (was `compartment`); line 12 tags the
# no-content fixture with PUT /api/documents/{f}/labels {"label_ids":[id]}
# (was /compartment {"compartment_id":id}); the EXIT trap also deletes
# document_labels rows (document_compartments is frozen).
# CHANGED ON PURPOSE — the cue shape (line 6):
#   OLD: compartment_cue = {key, label, member[, inherited]}; read as
#        cue["key"], cue["label"].
#   NEW: compartment_cue = {labels:[{key,label}], member[, inherited]}; read
#        as the joined key / label list — the one key / label here.
#   WHY: a document may carry several labels (A-12, decision 3). Line 7's leak
#        gate and every other no-oracle line are unchanged.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

RID="${RID:-ux1chk}"
MEM="${MEM:-zz-smoke-ux1mem-$RID}"
NON="${NON:-zz-smoke-ux1non-$RID}"

COMP_KEY="${COMP_KEY:-ia-case-kestrel}"
DOC_NOTEXT="zz-smoke-ux1-notext-$RID.pdf"
DOC_TEXT="zz-smoke-ux1-text-$RID.txt"
DOC_TAGGED="zz-smoke-ux1-tagged-$RID.txt"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
# upload <jar> <file> <docname> <mime> [compartment_uuid] — body + code on the
# last line; callers split with up_split.
# WP-AC2: optional 6th arg = the identity this upload REPLACES.
upload(){ local args=(-sk -b "$1" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$2;filename=$3;type=$4")
  [ -n "${5:-}" ] && args+=(-F "labels=$5")
  [ -n "${6:-}" ] && args+=(-F "replace=$6")
  curl "${args[@]}"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
DOC_NOTEXT_ID=""; DOC_TEXT_ID=""; DOC_TAGGED_ID=""; DOC_TAGGED_NON_ID=""
# cue_field <body> <pyexpr over cue (may be None)>
cue_field(){ python3 -c '
import json,sys
try:
    cue=json.loads(sys.stdin.read()).get("compartment_cue")
    print(eval(sys.argv[1],{"cue":cue}))
except Exception: print("ERR")' "$2" <<<"$1"; }
# latest event id for a doc name, 0 when none (the α watermark idiom)
latest_eid(){ curl -sk -b "$1" "$GATE/api/ingestion/events?display_name=$2&limit=1" \
  | python3 -c 'import json,sys
try: evs=json.loads(sys.stdin.read())["events"]; print(evs[0]["id"] if evs else 0)
except Exception: print(0)'; }
# poll_terminal <jar> <docname> <since_id> — prints "STAGE CHUNKS" or TIMEOUT.
# This consumes exactly the surface the UI reads: the compartment-filtered
# events feed, display_name-parameterized, watermark-gated (UX1-α).
poll_terminal(){ local jar="$1" name="$2" since="${3:-0}" i R T
  for i in $(seq 1 36); do
    R=$(curl -sk -b "$jar" "$GATE/api/ingestion/events?display_name=$name&limit=50")
    T=$(python3 -c '
import json,sys
try: evs=json.loads(sys.stdin.read())["events"]
except Exception: print("PENDING"); raise SystemExit
since=int(sys.argv[1])
for e in evs:
    if e["id"]>since and e["stage"] in ("indexed","no_content","failed"):
        print(e["stage"], e["chunk_count"]); break
else: print("PENDING")' "$since" <<<"$R")
    [ "$T" != "PENDING" ] && { echo "$T"; return 0; }
    sleep 5
  done
  echo "TIMEOUT"; }

hdr "PRECHECK"
CID=$(q "SELECT id FROM compartments WHERE key='${COMP_KEY}' AND active;")
CLABEL=$(q "SELECT label FROM compartments WHERE key='${COMP_KEY}';")
NMEM=$(q "SELECT count(*) FROM users WHERE username='${MEM}';")
NNON=$(q "SELECT count(*) FROM users WHERE username='${NON}';")
[ -n "$CID" ] || bad "kestrel unresolved — run the fixture setup (header) first"
[ "$NMEM" = "1" ] && [ "$NNON" = "1" ] \
  || bad "accounts missing — docker exec -i -e SMOKE_RUN_ID=$RID kuloko-api python - < tests/wpux1_setup.py"
command -v python3 >/dev/null || bad "python3 required on the host"
[ "$FAIL" -eq 0 ] || exit 1
note "kestrel id=$CID label='$CLABEL'"

# Fixture files: a plain text doc, and the ZERO-TEXT image-only PDF generated
# with the pre-ingest container's PyMuPDF (route=ocr, 0 chars — verified: the
# same class as C3 Handcheck.pdf, which must NOT be reused).
TMPTXT=$(mktemp); printf 'WP-UX1 checkpoint text fixture (run %s). Honest signals, no case content.\n' "$RID" > "$TMPTXT"
TMPPDF=$(mktemp)
docker exec kuloko-pre-ingest python -c "
import fitz, base64, sys
doc = fitz.open()
page = doc.new_page(width=200, height=200)
pm = fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 64, 64), 0)
pm.clear_with(128)
# FULL-PAGE image: a partial-coverage image reads as a FIGURE and Docling
# emits a placeholder ('![Image](...)') that the chunker counts as text —
# discovered on this checkpoint's first run. A full-page raster is what a
# real scanned page is, and lands no_content/skipped_empty.
page.insert_image(page.rect, pixmap=pm)
sys.stdout.write(base64.b64encode(doc.tobytes()).decode())
" | base64 -d > "$TMPPDF"
[ -s "$TMPPDF" ] && note "zero-text fixture generated ($(stat -c%s "$TMPPDF") bytes, image-only)" \
  || { bad "could not generate the zero-text fixture"; exit 1; }

cleanup(){
  # Let the pipeline finish moving this run's tiny files before sweeping.
  docker exec kuloko-api python -c "
import pathlib, time
for _ in range(18):
    pend = [p for d in ('landing', 'pending', 'pending-code')
            for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-ux1-*')]
    if not pend: break
    time.sleep(5)
print('ux1 cleanup: pipeline settled')"
  # Vectors via the purge machinery (exact resolved names, every collection).
  docker exec kuloko-api python -c "
import asyncio
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
DOCS = [d for d in ['${DOC_NOTEXT_ID:-$DOC_NOTEXT}', '${DOC_TEXT_ID:-$DOC_TEXT}', '${DOC_TAGGED_ID:-$DOC_TAGGED}', '$DOC_TAGGED_NON_ID'] if d]
async def main():
    removed = {}
    for doc in DOCS:
        names = await resolve_purge_names(doc)
        removed[doc] = await remove_vectors(names)
    print(f'ux1 cleanup vectors: {removed}')
asyncio.run(main())"
  # Rows via psql: the app role holds no DELETE on ingest_files /
  # ingestion_events (append-only grants) — finding #12's fix lives HERE.
  q "DELETE FROM documents              WHERE document_name LIKE 'zz-smoke-ux1-%';
     DELETE FROM document_compartments  WHERE document_name LIKE 'zz-smoke-ux1-%';
     DELETE FROM document_labels        WHERE document_name LIKE 'zz-smoke-ux1-%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-smoke-ux1-%';
     DELETE FROM ingest_files          WHERE source_file LIKE 'zz-smoke-ux1-%'
                                          OR filepath   LIKE '%zz-smoke-ux1-%';
     DELETE FROM ingestion_events      WHERE display_name LIKE 'zz-smoke-ux1-%';" >/dev/null
  docker exec kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta'):
    for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-ux1-*'):
        p.unlink(missing_ok=True)
print('ux1 cleanup: files swept')"
  rm -f "$TMPTXT" "$TMPPDF"
}
trap cleanup EXIT

JM=$(mktemp); echo "Login MEM ($MEM):"; login "$JM" "$MEM"
JN=$(mktemp); echo "Login NON ($NON):"; login "$JN" "$NON"
ME=$(curl -sk -b "$JN" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$ME" = "200" ] || { bad "NON login failed (auth/me -> $ME) — nothing below is evidence"; exit 1; }

hdr "1/14 — terminal state, no-content (§6.1): zero-text upload resolves honestly"
W1=$(latest_eid "$JN" "$DOC_NOTEXT")
up_split "$(upload "$JN" "$TMPPDF" "$DOC_NOTEXT" "application/pdf")"
DOC_NOTEXT_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "zero-text upload accepted (200 — the RECEIPT)" || bad "zero-text upload -> $UP_CODE"
T1=$(poll_terminal "$JN" "$DOC_NOTEXT_ID" "$W1")
[ "$T1" = "no_content 0" ] && ok "terminal state on the UI's surface: no_content, chunk_count 0" \
  || bad "terminal state: '$T1' (want 'no_content 0')"
RREG=""
for i in 1 2 3; do
  RREG=$(curl -sk -b "$JN" "$GATE/api/documents?q=$DOC_NOTEXT_ID" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
r=next((r for r in d.get("documents",[]) if r["name"]==sys.argv[1]),None)
print(r["status"] if r else "ABSENT")' "$DOC_NOTEXT_ID")
  [ "$RREG" = "no-content" ] && break; sleep 5
done
[ "$RREG" = "no-content" ] && ok "register row status is 'no-content' (the existing vocabulary, reused)" \
  || bad "register row status: '$RREG' (want no-content)"
IP="$REPO/ui/src/components/upload/IngestPanel.tsx"
grep -qF "No extractable text — this document won't be searchable." "$IP" \
  && ok "UI carries the LOCKED no-content wording (standing finding #1's prescription)" \
  || bad "locked no-content wording missing from IngestPanel"
grep -q '"no-content"' "$IP" && grep -qF 'k-chip-amber' "$IP" && grep -qF '"⚠"' "$IP" \
  && ok "no-content upload row renders as a WARNING (⚠ + amber), not error, not ✓" \
  || bad "no-content warning treatment missing (want ⚠ + k-chip-amber mapping)"

hdr "2/14 — terminal state, indexed (§6.2): a normal doc resolves to indexed + count"
W2=$(latest_eid "$JN" "$DOC_TEXT")
up_split "$(upload "$JN" "$TMPTXT" "$DOC_TEXT" "text/plain")"
DOC_TEXT_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "text upload accepted (200)" || bad "text upload -> $UP_CODE"
B_TEXT="$B"
T2=$(poll_terminal "$JN" "$DOC_TEXT_ID" "$W2")
case "$T2" in
  indexed\ *) N2=${T2#indexed }
    [ "${N2:-0}" -ge 1 ] 2>/dev/null && ok "terminal state: indexed with chunk_count=$N2 (>=1)" \
      || bad "indexed but chunk_count '$N2' (want >=1)";;
  *) bad "terminal state: '$T2' (want 'indexed N')";;
esac

hdr "3/14 — no_content ≠ failed (§6.3): distinguishable, and never worded 'failed'"
[ "${T1%% *}" = "no_content" ] && [ "${T1%% *}" != "failed" ] \
  && ok "payload stages distinguish no_content from failed (stage='${T1%% *}')" \
  || bad "stage indistinct: '$T1'"
NFAIL=$(curl -sk -b "$JN" "$GATE/api/ingestion/events?display_name=$DOC_NOTEXT_ID&limit=50" \
  | python3 -c '
import json,sys
evs=json.loads(sys.stdin.read())["events"]
print(sum(1 for e in evs if e["id"]>int(sys.argv[1]) and e["stage"]=="failed"))' "$W1")
[ "$NFAIL" = "0" ] && ok "zero-text run emitted NO failed stage (the pipeline is honest)" \
  || bad "zero-text run emitted $NFAIL failed event(s)"
python3 -c '
import re,sys
src=open(sys.argv[1]).read()
m=re.search(r"NO_CONTENT_WORDING\s*=\s*\n?\s*\"([^\"]*)\"", src)
sys.exit(0 if (m and "fail" not in m.group(1).lower()) else 1)' "$IP" \
  && ok "the no-content wording contains no 'fail' — a zero-text doc never reads as failed" \
  || bad "no-content wording missing or contains 'fail'"

hdr "4/14 — determinism (§6.4): the SAME fixture twice -> the SAME terminal state"
W4=$(latest_eid "$JN" "$DOC_NOTEXT_ID")
up_split "$(upload "$JN" "$TMPPDF" "$DOC_NOTEXT" "application/pdf" "" "$DOC_NOTEXT_ID")"
[ "$UP_CODE" = "200" ] && ok "re-upload accepted (200)" || bad "re-upload -> $UP_CODE"
T4=$(poll_terminal "$JN" "$DOC_NOTEXT_ID" "$W4")
[ "$T4" = "$T1" ] && ok "second run terminal state identical: '$T4' == '$T1' (2026-07-31's flakiness is gone)" \
  || bad "non-deterministic: first '$T1', second '$T4'"

hdr "5/14 — response-shape non-regression (§6.5, HARD): the pinned upload contract"
KEYS=$(python3 -c 'import json,sys;print(sorted(json.loads(sys.stdin.read()).keys()))' <<<"$B_TEXT" 2>/dev/null)
[ "$KEYS" = "['filename', 'ok', 'size']" ] && ok "uncompartmented response keys exactly {filename,ok,size}" \
  || bad "response shape drifted: $KEYS (checkpoint_wp_c5_1.sh §3 territory)"
grep -qiF 'compartment' <<<"$B_TEXT" && bad "substring 'compartment' in the uncompartmented response" \
  || ok "no 'compartment' substring anywhere in the body (byte-identical class)"
note "checkpoint_wp_c5_1.sh must also still pass UNMODIFIED (regression line 11)"

hdr "6/14 — cue on inherited tag, ENTITLED actor (§6.6): named, member-accurate"
up_split "$(upload "$JM" "$TMPTXT" "$DOC_TAGGED" "text/plain" "$CID")"
DOC_TAGGED_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "MEM upload+assign kestrel -> 200 (positive control for line 7)" \
  || bad "MEM assign upload -> $UP_CODE"
if [ "$(cue_field "$B" '",".join(l["key"] for l in cue["labels"])')" = "$COMP_KEY" ] && [ "$(cue_field "$B" 'cue["member"]')" = "True" ]; then
  ok "assigned cue unchanged (C5.1: names $COMP_KEY, member=true)"; POS_CUE_OK=0
else
  bad "assigned cue wrong: $(head -c 200 <<<"$B")"; POS_CUE_OK=1
fi
# WP-AC2: CHANGED ON PURPOSE (header). OLD: the same-NAME re-upload
#   up_split "$(upload "$JM" "$TMPTXT" "$DOC_TAGGED" "text/plain")"
# NEW: the same upload as replace=<identity>; same expectations below.
up_split "$(upload "$JM" "$TMPTXT" "$DOC_TAGGED" "text/plain" "" "$DOC_TAGGED_ID")"
[ "$UP_CODE" = "200" ] && ok "MEM re-upload with NO compartment field -> 200" || bad "MEM re-upload -> $UP_CODE"
[ "$(cue_field "$B" '",".join(l["key"] for l in cue["labels"])')" = "$COMP_KEY" ] \
  && [ "$(cue_field "$B" 'cue["inherited"]')" = "True" ] \
  && [ "$(cue_field "$B" 'cue["member"]')" = "True" ] \
  && ok "INHERITED cue fires: names $COMP_KEY, inherited=true, member=true (finding #8 closed)" \
  || bad "inherited cue wrong/missing for entitled actor: $(head -c 300 <<<"$B")"
[ "$(cue_field "$B" '",".join(l["label"] for l in cue["labels"])')" = "$CLABEL" ] \
  && ok "cue carries the CURRENT label '$CLABEL' (C5-β label-driven grammar)" \
  || bad "cue label mismatch (want '$CLABEL')"

hdr "7/14 — cue on inherited tag, NON-ENTITLED actor — LEAK-GATED, ZERO TOLERANCE (§6.7)"
# Mub 2026-08-02: an earlier draft answered branch two with a
# {"restricted_cue": true} marker. That marker is ITSELF a filename-probe
# oracle — its presence/absence distinguishes "this name is compartmented,
# you cannot see it" from "this name does not exist", exactly what
# gateway.py's sibling guard (re-upload into a tag the ASSIGNER cannot see
# -> 404, "no-oracle (D4)") exists to prevent. UX1 closed that by falling
# through to NO decoration on this path.
#
# WP-C6 (C6-theta) superseded this line further, 2026-08-03: that same
# guard is now HOISTED to run on every upload, not only the assign path —
# so the scenario this line probes (a non-entitled actor re-uploading over
# a tagged name with NO compartment selected) no longer reaches a 200 at
# all. It 404s, byte-identical to a nonexistent name, before the pipeline
# is ever called (checkpoint_wp_c6.sh's leak-gated line 16 is the primary
# proof of this; re-asserted here so UX1's own suite stays honest about
# current behaviour rather than pinning a state θ deliberately replaced).
if [ "$POS_CUE_OK" -ne 0 ]; then
  bad "positive control (line 6) failed — the negative below would be vacuous"
fi
# WP-AC2: CHANGED ON PURPOSE (header). OLD expectation, kept for the record:
#   up_split "$(upload "$JN" "$TMPTXT" "$DOC_TAGGED" "text/plain")"
#   [ "$UP_CODE" = "404" ] && ok "NON re-upload of the tagged name -> 404 ..."
# NEW: that same-name upload is a NEW document (200, fresh identity, no
# decoration); the 404 is NON's REPLACE of the tagged identity.
up_split "$(upload "$JN" "$TMPTXT" "$DOC_TAGGED" "text/plain")"
DOC_TAGGED_NON_ID=$(idof "$B"); B_NEW="$B"
[ "$UP_CODE" = "200" ] && [ -n "$DOC_TAGGED_NON_ID" ] && [ "$DOC_TAGGED_NON_ID" != "$DOC_TAGGED_ID" ] \
  && ok "NON same-name upload -> 200, a NEW document (AC2: inherits nothing, touches nothing)" \
  || bad "NON same-name upload -> $UP_CODE identity '$DOC_TAGGED_NON_ID' (want 200 + a fresh identity)"
up_split "$(upload "$JN" "$TMPTXT" "$DOC_TAGGED" "text/plain" "" "$DOC_TAGGED_ID")"
[ "$UP_CODE" = "404" ] \
  && ok "NON REPLACE of the tagged identity -> 404 (AC2: the no-oracle refusal moved to replace)" \
  || bad "NON replace -> $UP_CODE (want 404)"
LEAK=0
for body in "$B_NEW" "$B"; do
  for needle in "$COMP_KEY" "$CLABEL" "$CID" '"compartment_cue"' '"restricted_cue"' '"inherited"' 'ia-case'; do
    grep -qF "$needle" <<<"$body" && { bad "LEAK: '$needle' in NON's response body — instant gate failure"; LEAK=1; }
  done
  grep -qiF 'compartment' <<<"$body" && { bad "LEAK: substring 'compartment' anywhere in NON's response body"; LEAK=1; }
done
[ "$LEAK" -eq 0 ] && ok "NO DECORATION, NO NAME in the refusal — indistinguishable from a nonexistent document (D4)"
grep -qF 'restricted_cue' "$REPO/ui/src/components/upload/UploadCue.tsx" \
  && bad "UploadCue.tsx still references restricted_cue — the dropped branch must be fully removed" \
  || ok "UI carries no restricted-cue rendering path (removed per Mub 2026-08-02)"

hdr "8/14 — the 'None' wording (§6.8): default reads as NO CHANGE, never a clear"
grep -qF '<option value="">None (uncompartmented)</option>' "$IP" \
  && bad "upload selector still says 'None (uncompartmented)' (implies clearing)" \
  || ok "upload selector no longer promises 'uncompartmented'"
grep -qF '<option value="">No compartment change</option>' "$IP" \
  && ok "default reads 'No compartment change' (UX1-δ locked wording)" \
  || bad "'No compartment change' option missing"
# WP-AC4a: changed on purpose — old: the C2 editor's single select offered
# 'None (clear)'; new: the label editor clears by unticking every label, and
# its button then reads 'Clear labels'. Explicit clearing still lives only in
# the register editor, never in the upload picker.
# grep -qF 'None (clear)' "$IP" \
grep -qF '"Clear labels"' "$IP" \
  && ok "explicit clearing stays in the register editor ('Clear labels')" \
  || bad "the register editor's explicit clear went missing"

hdr "9/14 — session expiry (§6.9): said once, globally, through the wrapper"
EXP=$(curl -sk -o /dev/null -w '%{http_code}' -b "kuloko_session=zz-ux1-invalid-$RID" \
  -X POST "$GATE/api/ingest/upload" -H 'X-Kuloko-CSRF: 1' -F "file=@$TMPTXT;filename=x.txt;type=text/plain")
[ "$EXP" = "401" ] && ok "state-changing call on a dead session -> 401 (server truth unchanged)" \
  || bad "dead-session upload -> $EXP (want 401)"
CPW="$REPO/ui/src/lib/api/controlPlane.ts"
grep -q 'reason=session' "$CPW" && grep -q 'export function redirectToLogin' "$CPW" \
  && ok "ONE global 401 interceptor on the wrapper (exported, reason=session)" \
  || bad "wrapper interceptor missing/not exported"
grep -qF 'Your session expired — please sign in again.' "$REPO/ui/src/components/auth/LoginForm.tsx" \
  && ok "login page SAYS it: 'Your session expired — please sign in again.'" \
  || bad "expired-session wording missing from the login page"
grep -q 'redirectToLogin' "$REPO/ui/src/lib/api/queryStreamClient.ts" \
  && ok "the approved raw-fetch call-site routes 401 through the SAME handler (not per-screen)" \
  || bad "queryStreamClient does not reuse the global handler"

hdr "10/14 — D3/D8 non-regression (§6.10): untagged upload behaves EXACTLY as today"
grep -qF '"compartment_cue"' <<<"$B_TEXT" || grep -qF '"restricted_cue"' <<<"$B_TEXT" \
  && bad "a fresh untagged upload carried a cue key (D8 violation)" \
  || ok "no cue, no restricted key — the decoration branches never fire untagged"
RROW=$(curl -sk -b "$JN" "$GATE/api/documents?q=$DOC_TEXT_ID" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
r=next((r for r in d.get("documents",[]) if r["name"]==sys.argv[1]),None)
print("ROW" if r else "ABSENT")' "$DOC_TEXT_ID")
[ "$RROW" = "ROW" ] && ok "register row present, same as today" || bad "register row missing for $DOC_TEXT"

hdr "11/14 — regression (§6.11, run separately)"
note "checkpoint_wp_c{0,1,2,2_1,3,4,5,5_1}.sh + checkpoint_wp_w1.sh -> green"
note "(c0: Section D and Section E-without-NONADMIN_USER=alba are stale-by-design)"
note "tests/acceptance_phase1.sh -> 19/19; retrieval eval --gate -> GREEN, C1 leak gate armed"
note "npx tsc --noEmit clean; npx vitest run green except the known query-workspace failure"

hdr "12/14 — ζ LEAK GATE, ZERO TOLERANCE: the status filter inherits both guards"
TAG=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JM" -X PUT \
  "$GATE/api/documents/$DOC_NOTEXT_ID/labels" \
  -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
  -d "{\"label_ids\":[\"$CID\"]}")
[ "$TAG" = "200" ] && ok "MEM tags the no-content doc into $COMP_KEY (C2 editor, audited)" \
  || bad "tagging the fixture failed ($TAG) — line 12 below would be vacuous"
MEMSEES=$(curl -sk -b "$JM" "$GATE/api/documents?status=no-content&limit=1000" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
print("YES" if any(r["name"]==sys.argv[1] for r in d.get("documents",[])) else "NO")' "$DOC_NOTEXT_ID")
[ "$MEMSEES" = "YES" ] && ok "POSITIVE CONTROL: the member SEES it under ?status=no-content" \
  || bad "member cannot see the tagged no-content doc — negative below is vacuous"
NONBODY=$(curl -sk -b "$JN" "$GATE/api/documents?status=no-content&limit=1000")
NONSEES=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
print("YES" if any(r["name"]==sys.argv[1] or r.get("display_name")==sys.argv[2] for r in d.get("documents",[])) else "NO")' "$DOC_NOTEXT_ID" "$DOC_NOTEXT" <<<"$NONBODY")
[ "$NONSEES" = "NO" ] && ok "non-member: the tagged doc is ABSENT from ?status=no-content (no oracle)" \
  || bad "LEAK: tagged no-content doc visible to a non-member through the ζ filter"
LEAK=0
for needle in "$COMP_KEY" "$CLABEL" 'ia-case'; do
  grep -qF "$needle" <<<"$NONBODY" && { bad "LEAK: '$needle' in the non-member's filtered register"; LEAK=1; }
done
[ "$LEAK" -eq 0 ] && ok "no compartment name/label/slug anywhere in the non-member's response"

hdr "13/14 — ζ mechanics: a parameter on the SAME list_documents, nothing else"
ALLNC=$(curl -sk -b "$JM" "$GATE/api/documents?status=no-content&limit=1000" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
rows=d.get("documents",[])
okshape=all(k in d for k in ("documents","total","freshness_counts"))
print("OK" if (okshape and rows and all(r["status"]=="no-content" for r in rows)) else "BAD", len(rows))')
case "$ALLNC" in
  OK\ *) ok "every returned row is status=no-content, same response shape (${ALLNC#OK } row(s))";;
  *) bad "ζ filter rows/shape wrong: $ALLNC";;
esac
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JM" "$GATE/api/documents?status=bogus")
[ "$CODE" = "422" ] && ok "unknown status value -> 422 (validated, not silently ignored)" \
  || bad "?status=bogus -> $CODE (want 422)"
grep -q 'alias="status"' "$REPO/backend/kuloko_api/routers/documents.py" \
  && ok "implemented as a parameter on list_documents — no new endpoint, no second query path" \
  || bad "status filter not found on list_documents"

hdr "14/14 — no bulk purge: documents.purge stays per-document"
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JM" -X POST "$GATE/api/documents/purge" \
  -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d '{"confirm":true}')
case "$CODE" in
  404|405) ok "POST /api/documents/purge -> $CODE (no bulk purge endpoint exists)";;
  *) bad "POST /api/documents/purge -> $CODE (a bulk route answered?)";;
esac
NPURGE=$(grep -c '@router.post' "$REPO/backend/kuloko_api/routers/purge.py")
ONEPATH=$(grep -cF '@router.post("/{filename}/purge")' "$REPO/backend/kuloko_api/routers/purge.py")
[ "$NPURGE" = "1" ] && [ "$ONEPATH" = "1" ] \
  && ok "exactly ONE purge route in the source, and it is per-document (/{filename}/purge)" \
  || bad "purge routes drifted (posts=$NPURGE per-document=$ONEPATH)"

hdr "HAND UI (run separately — rendered pixels, Cassie/Alba)"
note "Cassie: upload a scanned PDF -> told it won't be searchable, plainly, no 'failed';"
note "a normal doc reads as indexed; re-upload an already-tagged doc -> the cue explains"
note "why it may not appear in her register; idle tab past expiry -> the app SAYS so."
note "Alba: never sees a compartment name in any cue; nothing about the restricted"
note "document's compartment reaches her screen."

for j in "$JM" "$JN"; do rm -f "$j"; done
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines + hand UI, then commit WP-UX1.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
