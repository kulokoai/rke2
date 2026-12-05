#!/usr/bin/env bash
# ============================================================================
# WP-UX3 checkpoint — hollow documents, a third terminal state (§6 of the
# WP-UX3 kickoff, revision 2, 2026-08-19).
#
# A hollow document is one whose chunks are ALL image placeholders. It used to
# report "Indexed — 2 chunks, searchable" while holding nothing retrievable.
# UX3-α makes it terminate as no_content instead, via ONE condition beside the
# existing !text.trim() branch in "extract + chunk" (0ef066d25335f7f2).
#
# LINE MAP — the brief's §6 lines 1–10:
#   1  hollow -> no_content, zero vectors
#   2  the locked UX1-β wording, inherited not reimplemented
#   3  POSITIVE CONTROL (executed FIRST): a normal document still indexes
#   4  FALSE-POSITIVE GUARD: figure-then-prose stays indexed with ALL chunks
#   5  skipped_empty still works, and the two paths are provably DISTINCT
#   6  δ: ScrabbleJo.pdf reconciled, file + row retained, corpus clean
#   7  δ non-destructive: per-document chunk counts unchanged
#   8  retrieval eval (run separately — regression line)
#   9  register truth: the no-content filter
#   10 regression (run separately)
#
# LINE 4 IS THE ONE THAT MATTERS MOST. An earlier revision of the brief
# miscounted chunks CONTAINING a placeholder as chunks that ARE one, and would
# have purged five wcglp_E-page-* documents carrying 176–694 characters of real
# prose. Line 4 reproduces that exact shape and proves γ leaves it alone.
#
# WHY THE FIXTURES ARE THE SHAPE THEY ARE — all four measured against live
# Docling with the flow's exact options before this script was written
# (docs/run-logs/ux3_fixture_measure_*.log):
#   HOLLOW   partial-coverage image, no text. Docling emits a base64 data URI,
#            the flow rewrites it -> 25-char placeholder -> 2 chunks, both
#            placeholder-only. THIS is the hollow shape. A full-page raster is
#            NOT: it returns empty markdown and never reaches the branch, so
#            using it here would make line 1 pass vacuously.
#   RASTER   full-page raster -> md_content = '' -> the pre-existing
#            !text.trim() branch. Line 5's subject.
#   FIGPROSE TWO pages: a figure-only page, then a page of >1800 chars of
#            prose. Two pages, not one, because the pre-ingest profiler
#            fast-paths a single born-digital page to PyMuPDF, which emits no
#            markdown image at all — the placeholder would never exist and
#            line 4 would be vacuous in the other direction. Two pages make
#            frac_image 0.5 >= SCANNED_FRAC, so it routes to Docling. Measured
#            result: 4 chunks, EXACTLY ONE of them placeholder-only.
#   TEXT     a plain text document. Line 3.
#
# RUN:  bash docs/checkpoint_wp_ux3.sh     (prompts for the smoke password)
#       yes "<smoke-pw>" | bash docs/checkpoint_wp_ux3.sh   (exit 141 = SIGPIPE
#       from yes, NOT a failure — this script's RESULT line is the authority)
#
# FIXTURE SETUP (once, same rid):
#   docker exec -i -e SMOKE_RUN_ID=ux3chk kuloko-api python - < tests/wpux3_setup.py
# The EXIT trap purges the run's vectors, files, and its ingest_files /
# ingestion_events accounting rows (handoff finding #12 — the app role has no
# DELETE on those, so row cleanup goes through psql). It sweeps ONLY
# zz-smoke-ux3-* and never touches ScrabbleJo.pdf.
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13): MECHANICAL ONLY. A new
# upload is stored under a minted identity <stem>__<12 hex>.<ext>, returned as
# the response's `filename`; each upload's identity is read back (idof) and the
# events feed, Qdrant probe, register, ingest_files rows, flow-log greps and
# cleanup purge use it (the flow, its logs and Qdrant all see only the
# identity). The pre-upload event watermark is still read by display name: a
# fresh identity has no events yet. No assertion changed.
#
# WP-AC4a (2026-11-04, brief decision 3): MECHANICAL. The EXIT trap also
# deletes the run's document_labels rows (document_compartments is frozen).
# No assertion changed.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

RID="${RID:-ux3chk}"
UP="${UP:-zz-smoke-ux3-$RID}"
PREFIX="zz-smoke-ux3-"

DOC_TEXT="zz-smoke-ux3-text-$RID.txt"
DOC_HOLLOW="zz-smoke-ux3-hollow-$RID.pdf"
DOC_FIGPROSE="zz-smoke-ux3-figprose-$RID.pdf"
DOC_RASTER="zz-smoke-ux3-raster-$RID.pdf"

# UX3-δ's subject and the documents line 7 proves it did not touch.
DELTA_DOC="ScrabbleJo.pdf"
DELTA_VECTORS=2

FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
probe(){ docker exec -i kuloko-api python - "$@" < "$REPO/tests/ux3_qdrant_probe.py" 2>/dev/null; }

login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
upload(){ curl -sk -b "$1" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$2;filename=$3;type=$4"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
DOC_TEXT_ID=""; DOC_HOLLOW_ID=""; DOC_FIGPROSE_ID=""; DOC_RASTER_ID=""
latest_eid(){ curl -sk -b "$1" "$GATE/api/ingestion/events?display_name=$2&limit=1" \
  | python3 -c 'import json,sys
try: evs=json.loads(sys.stdin.read())["events"]; print(evs[0]["id"] if evs else 0)
except Exception: print(0)'; }
# poll_terminal <jar> <docname> <since_id> — prints "STAGE CHUNKS" or TIMEOUT.
# Watermarked on event id, never a ts window (audit_log.ts runs behind the DB
# clock; the same discipline applies to every id-ordered feed here).
poll_terminal(){ local jar="$1" name="$2" since="${3:-0}" i R T
  for i in $(seq 1 60); do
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
# vectors_for <docname> -> "<total> <placeholder_only>"
vectors_for(){ probe doc "$1" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read()); r=list(d.values())[0]
print(r["total"], r["placeholder_only"])'; }

hdr "PRECHECK"
command -v python3 >/dev/null || bad "python3 required on the host"
NUP=$(q "SELECT count(*) FROM users WHERE username='${UP}';")
[ "$NUP" = "1" ] || bad "account missing — docker exec -i -e SMOKE_RUN_ID=$RID kuloko-api python - < tests/wpux3_setup.py"
# α must actually be deployed, or every line below tests the OLD pipeline.
grep -q 'ux3-hollow' "$REPO/appliance/ragtiny.json" \
  && ok "UX3-α is in the flow source ([ux3-hollow] marker present)" \
  || bad "α not in appliance/ragtiny.json — run scripts/patch-flows-ux3-hollow.cjs"
docker exec kuloko-node-red grep -q 'ux3-hollow' /data/node-red/flows.json 2>/dev/null \
  && ok "UX3-α is DEPLOYED in the running Node-RED (not just in the repo)" \
  || bad "α missing from the running flow — docker compose -p kuloko restart node-red"
[ "$FAIL" -eq 0 ] || exit 1

# ── fixtures, all four generated with the pre-ingest container's PyMuPDF ─────
TMPTXT=$(mktemp)
printf 'WP-UX3 checkpoint positive control (run %s). Real prose, no case content.\nThis document exists to prove a normal upload still indexes.\n' "$RID" > "$TMPTXT"

gen(){ docker exec kuloko-pre-ingest python -c "$1" | base64 -d > "$2"; }

TMPHOLLOW=$(mktemp)
gen "
import fitz, base64, sys
doc = fitz.open()
page = doc.new_page(width=200, height=200)
pm = fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 64, 64), 0)
pm.clear_with(128)
# PARTIAL coverage: Docling reads this as a FIGURE and emits an image, which
# the flow rewrites to '![Image]([image omitted])'. A full-page raster would
# yield empty markdown and never reach the hollow branch (see TMPRASTER).
page.insert_image(fitz.Rect(40, 40, 160, 120), pixmap=pm)
sys.stdout.write(base64.b64encode(doc.tobytes()).decode())
" "$TMPHOLLOW"

TMPRASTER=$(mktemp)
gen "
import fitz, base64, sys
doc = fitz.open()
page = doc.new_page(width=200, height=200)
pm = fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 64, 64), 0)
pm.clear_with(128)
page.insert_image(page.rect, pixmap=pm)   # FULL page -> md_content == ''
sys.stdout.write(base64.b64encode(doc.tobytes()).decode())
" "$TMPRASTER"

TMPFIGPROSE=$(mktemp)
gen "
import fitz, base64, sys
S = ('The witness attended the premises at approximately 14:20 and remained on scene '
     'until relieved, recording observations contemporaneously in a notebook which was '
     'later transcribed without alteration or omission of any material particular. ')
prose = ''
while len(prose) < 2600:
    prose += S
doc = fitz.open()
pm = fitz.Pixmap(fitz.csGRAY, fitz.IRect(0, 0, 64, 64), 0)
pm.clear_with(128)
# TWO pages. One page of prose alone would be fast-pathed to PyMuPDF by the
# pre-ingest profiler and would carry NO placeholder at all. A figure-only
# first page puts frac_image at 0.5 >= SCANNED_FRAC, so the document routes to
# Docling and the leading figure really does become a placeholder chunk.
p1 = doc.new_page(width=595, height=842)
p1.insert_image(fitz.Rect(60, 60, 400, 320), pixmap=pm)
p2 = doc.new_page(width=595, height=842)
p2.insert_textbox(fitz.Rect(50, 60, 545, 800), prose.strip(), fontsize=9, fontname='helv')
sys.stdout.write(base64.b64encode(doc.tobytes()).decode())
" "$TMPFIGPROSE"

for f in "$TMPHOLLOW" "$TMPRASTER" "$TMPFIGPROSE"; do
  [ -s "$f" ] || { bad "fixture generation failed ($f)"; exit 1; }
done
note "fixtures: hollow=$(stat -c%s "$TMPHOLLOW")B raster=$(stat -c%s "$TMPRASTER")B figprose=$(stat -c%s "$TMPFIGPROSE")B"

cleanup(){
  docker exec kuloko-api python -c "
import pathlib, time
for _ in range(18):
    pend = [p for d in ('landing', 'pending', 'pending-code')
            for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('${PREFIX}*')]
    if not pend: break
    time.sleep(5)
print('ux3 cleanup: pipeline settled')" >/dev/null 2>&1
  docker exec kuloko-api python -c "
import asyncio
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
DOCS = ['${DOC_TEXT_ID:-$DOC_TEXT}', '${DOC_HOLLOW_ID:-$DOC_HOLLOW}', '${DOC_FIGPROSE_ID:-$DOC_FIGPROSE}', '${DOC_RASTER_ID:-$DOC_RASTER}']
async def main():
    removed = {}
    for doc in DOCS:
        names = await resolve_purge_names(doc)
        removed[doc] = await remove_vectors(names)
    print(f'ux3 cleanup vectors: {removed}')
asyncio.run(main())" 2>/dev/null
  # Run-scoped prefix ONLY. ScrabbleJo.pdf is live corpus and must survive.
  q "DELETE FROM documents                WHERE document_name LIKE '${PREFIX}%';
     DELETE FROM document_compartments    WHERE document_name LIKE '${PREFIX}%';
     DELETE FROM document_labels          WHERE document_name LIKE '${PREFIX}%';
     DELETE FROM document_classifications WHERE document_name LIKE '${PREFIX}%';
     DELETE FROM ingest_files             WHERE source_file  LIKE '${PREFIX}%'
                                             OR filepath     LIKE '%${PREFIX}%';
     DELETE FROM ingestion_events         WHERE display_name LIKE '${PREFIX}%';" >/dev/null
  docker exec kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta'):
    for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('${PREFIX}*'):
        p.unlink(missing_ok=True)
print('ux3 cleanup: files swept')" >/dev/null 2>&1
  rm -f "$TMPTXT" "$TMPHOLLOW" "$TMPRASTER" "$TMPFIGPROSE"
}
trap cleanup EXIT

J=$(mktemp); echo "Login UP ($UP):"; login "$J" "$UP"
ME=$(curl -sk -b "$J" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$ME" = "200" ] || { bad "login failed (auth/me -> $ME) — nothing below is evidence"; exit 1; }

# ============================================================================
# LINE 3 FIRST — the positive control. If a normal document does not index,
# every "no_content" below could be the pipeline being broken rather than the
# detector working, and the whole run is worthless.
# ============================================================================
hdr "3/10 — POSITIVE CONTROL (§6.3), run FIRST: a normal document still indexes"
W3=$(latest_eid "$J" "$DOC_TEXT")
up_split "$(upload "$J" "$TMPTXT" "$DOC_TEXT" "text/plain")"
DOC_TEXT_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "text upload accepted (200)" || bad "text upload -> $UP_CODE"
T3=$(poll_terminal "$J" "$DOC_TEXT_ID" "$W3")
POS_OK=1
case "$T3" in
  indexed\ *) N3=${T3#indexed }
    if [ "${N3:-0}" -ge 1 ] 2>/dev/null; then
      ok "terminal state: indexed, chunk_count=$N3 (>=1) — the pipeline works"; POS_OK=0
    else bad "indexed but chunk_count '$N3' (want >=1)"; fi;;
  *) bad "terminal state '$T3' (want 'indexed N') — POSITIVE CONTROL FAILED";;
esac
read -r VT3 PH3 <<<"$(vectors_for "$DOC_TEXT_ID")"
[ "${VT3:-0}" -ge 1 ] && [ "${PH3:-1}" = "0" ] \
  && ok "normal document holds $VT3 vectors, 0 placeholder-only (α left it alone)" \
  || bad "normal document vectors=$VT3 placeholder-only=$PH3 (want >=1 and 0)"
[ "$POS_OK" -eq 0 ] || note "POSITIVE CONTROL FAILED — treat every line below as unproven"

hdr "1/10 — HOLLOW -> no_content (§6.1): partial-coverage image, zero vectors"
W1=$(latest_eid "$J" "$DOC_HOLLOW")
up_split "$(upload "$J" "$TMPHOLLOW" "$DOC_HOLLOW" "application/pdf")"
DOC_HOLLOW_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "hollow upload accepted (200 — the receipt is unchanged)" \
  || bad "hollow upload -> $UP_CODE"
T1=$(poll_terminal "$J" "$DOC_HOLLOW_ID" "$W1")
[ "$T1" = "no_content 0" ] \
  && ok "terminal state on the UI's surface: no_content, chunk_count 0 (was 'indexed 2')" \
  || bad "terminal state '$T1' (want 'no_content 0')"
read -r VT1 PH1 <<<"$(vectors_for "$DOC_HOLLOW_ID")"
[ "${VT1:-1}" = "0" ] \
  && ok "UX3-β: ZERO vectors written — embedding is downstream of the branch" \
  || bad "hollow document wrote $VT1 vectors (want 0)"
NFAIL=$(curl -sk -b "$J" "$GATE/api/ingestion/events?display_name=$DOC_HOLLOW_ID&limit=50" \
  | python3 -c '
import json,sys
evs=json.loads(sys.stdin.read())["events"]
print(sum(1 for e in evs if e["id"]>int(sys.argv[1]) and e["stage"]=="failed"))' "$W1")
[ "$NFAIL" = "0" ] && ok "no 'failed' stage emitted — a hollow document is not an error" \
  || bad "hollow run emitted $NFAIL failed event(s)"
RREG=""
for i in 1 2 3; do
  RREG=$(curl -sk -b "$J" "$GATE/api/documents?q=$DOC_HOLLOW_ID" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
r=next((r for r in d.get("documents",[]) if r["name"]==sys.argv[1]),None)
print(r["status"] if r else "ABSENT")' "$DOC_HOLLOW_ID")
  [ "$RREG" = "no-content" ] && break; sleep 5
done
[ "$RREG" = "no-content" ] \
  && ok "register row reads 'no-content' — _status_rollup() self-corrects, no UI change" \
  || bad "register row status '$RREG' (want no-content)"

hdr "2/10 — the locked wording, INHERITED not reimplemented (§6.2)"
IP="$REPO/ui/src/components/upload/IngestPanel.tsx"
grep -qF "No extractable text — this document won't be searchable." "$IP" \
  && ok "UI carries the LOCKED UX1-β wording, byte-identical" \
  || bad "locked no-content wording missing from IngestPanel"
grep -q '"no-content"' "$IP" && grep -qF 'k-chip-amber' "$IP" && grep -qF '"⚠"' "$IP" \
  && ok "renders as a WARNING (⚠ + amber) — not 'failed', not a bare ✓" \
  || bad "no-content warning treatment missing (want ⚠ + k-chip-amber)"
python3 -c '
import re,sys
src=open(sys.argv[1]).read()
m=re.search(r"NO_CONTENT_WORDING\s*=\s*\n?\s*\"([^\"]*)\"", src)
sys.exit(0 if (m and "fail" not in m.group(1).lower()) else 1)' "$IP" \
  && ok "the wording contains no 'fail' — a hollow document never reads as failed" \
  || bad "no-content wording missing or contains 'fail'"
# WP-UX4 fixed this line. It used to be `git diff --quiet HEAD -- ui/`, which
# asserts a property of the WORKING TREE, not of UX3 — so the first later WP to
# touch ui/ for any reason turned it red forever (WP-UX4 did, legitimately).
# The durable property UX3-α actually claims is that hollow detection lives in
# the pipeline and the UI knows nothing about it: no UI source may carry the
# placeholder string or the detector. That stays true no matter what else the
# UI grows.
UIHITS=$(grep -rl "image omitted" "$REPO/ui/src" 2>/dev/null | wc -l)
UIDET=$(grep -rl "ux3-hollow\|ux3IsPlaceholderOnly" "$REPO/ui/src" 2>/dev/null | wc -l)
[ "$UIHITS" = "0" ] && [ "$UIDET" = "0" ] \
  && ok "the UI carries NO hollow detection — α is in the pipeline, as UX3-α locks it" \
  || bad "hollow detection leaked into ui/ (placeholder refs=$UIHITS detector refs=$UIDET)"

hdr "4/10 — FALSE-POSITIVE GUARD (§6.4): figure first, then >1800 chars of prose"
note "the wcglp_E-page-* shape — the line that caught revision 1's miscount"
W4=$(latest_eid "$J" "$DOC_FIGPROSE")
up_split "$(upload "$J" "$TMPFIGPROSE" "$DOC_FIGPROSE" "application/pdf")"
DOC_FIGPROSE_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "figure-then-prose upload accepted (200)" \
  || bad "figprose upload -> $UP_CODE"
T4=$(poll_terminal "$J" "$DOC_FIGPROSE_ID" "$W4")
case "$T4" in
  indexed\ *) N4=${T4#indexed }
    ok "terminal state: indexed with chunk_count=$N4 — α did NOT fire on it";;
  *) bad "terminal state '$T4' (want 'indexed N') — α is over-matching, the exact
        failure that would have purged five wcglp_E-page-* documents"; N4=0;;
esac
read -r VT4 PH4 <<<"$(vectors_for "$DOC_FIGPROSE_ID")"
[ "${VT4:-0}" = "${N4:-x}" ] \
  && ok "ALL $VT4 chunks are indexed — the event count and Qdrant agree" \
  || bad "chunk_count=$N4 but $VT4 vectors in Qdrant (chunks were dropped)"
# THE point of the line: the document genuinely contains a placeholder-only
# chunk. Without this, line 4 passes for the trivial reason that there was
# nothing to false-positive on.
[ "${PH4:-0}" -ge 1 ] \
  && ok "NON-VACUOUS: $PH4 of its $VT4 chunks IS a bare placeholder, and the document still indexed" \
  || bad "the fixture produced NO placeholder-only chunk ($PH4) — line 4 proves nothing"
[ "${VT4:-0}" -gt "${PH4:-0}" ] \
  && ok "$(( VT4 - PH4 )) chunks carry real prose — retrievable text preserved" \
  || bad "no prose-bearing chunks survived (total=$VT4 placeholder-only=$PH4)"
HOLLOW_FIG=$(probe doc "$DOC_FIGPROSE_ID" | python3 -c '
import json,sys
r=list(json.loads(sys.stdin.read()).values())[0]
print("HOLLOW" if r["total"]>0 and r["total"]==r["placeholder_only"] else "NOT-HOLLOW")')
[ "$HOLLOW_FIG" = "NOT-HOLLOW" ] \
  && ok "γ classifies it NOT hollow — 'contains a placeholder' ≠ 'is a placeholder'" \
  || bad "γ called the prose-bearing document hollow"

hdr "5/10 — skipped_empty STILL WORKS (§6.5): the two paths are distinct"
W5=$(latest_eid "$J" "$DOC_RASTER")
up_split "$(upload "$J" "$TMPRASTER" "$DOC_RASTER" "application/pdf")"
DOC_RASTER_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && ok "full-page raster upload accepted (200)" \
  || bad "raster upload -> $UP_CODE"
T5=$(poll_terminal "$J" "$DOC_RASTER_ID" "$W5")
[ "$T5" = "no_content 0" ] \
  && ok "raster terminates no_content/0 too — the pre-existing empty path is intact" \
  || bad "raster terminal state '$T5' (want 'no_content 0')"
read -r VT5 PH5 <<<"$(vectors_for "$DOC_RASTER_ID")"
[ "${VT5:-1}" = "0" ] && ok "raster wrote zero vectors" || bad "raster wrote $VT5 vectors"
RSTATUS=$(q "SELECT status FROM ingest_files WHERE source_file='${DOC_RASTER_ID}';")
HSTATUS=$(q "SELECT status FROM ingest_files WHERE source_file='${DOC_HOLLOW_ID}';")
[ "$RSTATUS" = "skipped_empty" ] && [ "$HSTATUS" = "skipped_empty" ] \
  && ok "both land ingest_files.status='skipped_empty' — α reuses the terminal path, by design" \
  || bad "terminal statuses: raster='$RSTATUS' hollow='$HSTATUS' (want both skipped_empty)"
# Same destination, DIFFERENT branch. The branch is the thing under test, and
# the flow logs which one it took. Anchored on the run-scoped filename, never
# on a time window.
# WP-UX4 fixed this too. It used to capture the WHOLE node-red log into a
# variable; that log is now >500,000 lines, and the capture truncated its tail —
# so the hollow document (processed first) was found and the raster (processed
# last) was not, reporting a missing branch that had in fact run. Bound the
# read: this run's four uploads are well inside the last few thousand lines.
LOG=$(docker compose -p kuloko logs --no-color --tail 5000 node-red 2>/dev/null)
grep -qF "[ux3-hollow]" <<<"$LOG" && grep -F "[ux3-hollow]" <<<"$LOG" | grep -qF "$DOC_HOLLOW_ID" \
  && ok "the hollow document took the [ux3-hollow] branch (named in the flow log)" \
  || bad "no [ux3-hollow] log line naming $DOC_HOLLOW_ID"
grep -F "[ingest-skip-empty]" <<<"$LOG" | grep -qF "$DOC_RASTER_ID" \
  && ok "the raster took the pre-existing [ingest-skip-empty] branch" \
  || bad "no [ingest-skip-empty] log line naming $DOC_RASTER_ID"
grep -F "[ux3-hollow]" <<<"$LOG" | grep -qF "$DOC_RASTER_ID" \
  && bad "the raster ALSO hit [ux3-hollow] — the branches are not distinct" \
  || ok "the raster never hit [ux3-hollow]: two paths, both correct, provably distinct"

hdr "6/10 — UX3-δ (§6.6): the ONE live instance, reconciled and retained"
DSTATUS=$(q "SELECT status FROM ingest_files WHERE source_file='${DELTA_DOC}';")
DROWS=$(q "SELECT count(*) FROM ingest_files WHERE source_file='${DELTA_DOC}';")
[ "$DROWS" = "1" ] && ok "the ingest_files row is RETAINED (C6 3a: withdrawal is not destruction)" \
  || bad "ingest_files rows for $DELTA_DOC: $DROWS (want 1, retained)"
[ "$DSTATUS" = "skipped_empty" ] \
  && ok "its terminal status is 'skipped_empty' — identical to what α writes today" \
  || bad "$DELTA_DOC status '$DSTATUS' (want skipped_empty)"
read -r VTD PHD <<<"$(vectors_for "$DELTA_DOC")"
[ "${VTD:-1}" = "0" ] && ok "its $DELTA_VECTORS vectors are GONE (now $VTD)" \
  || bad "$DELTA_DOC still holds $VTD vectors (want 0)"
DFILE=$(docker exec kuloko-api python -c "
import pathlib
hits=[str(p) for d in ('landing','pending','pending-code','processed','failed')
      for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('${DELTA_DOC}')]
print(hits[0] if hits else 'MISSING')" 2>/dev/null)
[ "$DFILE" != "MISSING" ] && ok "the FILE is retained on disk ($DFILE)" \
  || bad "$DELTA_DOC is gone from disk — δ must not destroy the file"
DREG=$(curl -sk -b "$J" "$GATE/api/documents?q=$DELTA_DOC" | python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
r=next((r for r in d.get("documents",[]) if r["name"]==sys.argv[1]),None)
print(r["status"] if r else "ABSENT")' "$DELTA_DOC")
[ "$DREG" = "no-content" ] \
  && ok "the register reads 'no-content' for it — self-corrected, nothing rewrote a state" \
  || bad "register status for $DELTA_DOC: '$DREG' (want no-content)"
CORPUS=$(probe hollow "$PREFIX")
NHOLLOW=$(python3 -c 'import json,sys;print(json.loads(sys.stdin.read())["count"])' <<<"$CORPUS")
[ "$NHOLLOW" = "0" ] \
  && ok "corpus-wide: ZERO hollow documents remain (excluding this run's fixtures)" \
  || bad "$NHOLLOW hollow document(s) still in the corpus: $(python3 -c 'import json,sys;print(sorted(json.loads(sys.stdin.read())["documents"]))' <<<"$CORPUS")"
NPH=$(probe placeholders "$PREFIX" | python3 -c 'import json,sys;print(json.loads(sys.stdin.read())["placeholder_only_chunks"])')
[ "$NPH" = "0" ] \
  && ok "corpus placeholder-ONLY chunk count is 0 (excluding this run's fixtures)" \
  || bad "corpus still holds $NPH placeholder-only chunk(s)"
AUD=$(q "SELECT count(*) FROM audit_log WHERE action='documents.reconcile' AND target_id='${DELTA_DOC}';")
[ "${AUD:-0}" -ge 1 ] \
  && ok "δ is audited as a distinct action (documents.reconcile, $AUD row(s))" \
  || bad "no documents.reconcile audit row for $DELTA_DOC"

hdr "7/10 — δ NON-DESTRUCTIVE (§6.7): per-document chunk counts, asserted by count"
check_count(){ local name="$1" want="$2" got
  got=$(probe doc "$name" | python3 -c '
import json,sys
print(list(json.loads(sys.stdin.read()).values())[0]["total"])')
  [ "$got" = "$want" ] && ok "$name keeps all $want chunks" \
    || bad "$name has $got chunks (want $want) — δ over-reached"; }
check_count "Counterpart Inc Incorporation.pdf" 55
check_count "Religions Role In World Affairs V1.5.pdf" 13
# The five that revision 1 would have purged. They carry 629/247/373/176/694
# characters of real prose behind a leading figure.
for pg in 011 027 159 279 365; do check_count "wcglp_E-page-$pg.pdf" 2; done
WPH=$(probe doc "wcglp_E-page-011.pdf" "wcglp_E-page-027.pdf" "wcglp_E-page-159.pdf" \
       "wcglp_E-page-279.pdf" "wcglp_E-page-365.pdf" \
  | python3 -c 'import json,sys;print(sum(r["placeholder_only"] for r in json.loads(sys.stdin.read()).values()))')
[ "$WPH" = "0" ] \
  && ok "all five wcglp_E-page-* hold ZERO placeholder-only chunks — never hollow, never touched" \
  || bad "$WPH placeholder-only chunk(s) among the five wcglp pages"

hdr "8/10 — retrieval non-regression (§6.8, run separately)"
note "python3 tests/retrieval-eval/run_eval.py --gate   ->   GATE: GREEN, C1 leak gate armed"
note "§8.6 confirmed none of the affected documents is in questions.yaml or baseline.json"
note "(the eval's wcglp refs are pages 019/050/356), so removing 2 vectors moves no answer"

hdr "9/10 — register truth (§6.9): the no-content filter"
NCBODY=$(curl -sk -b "$J" "$GATE/api/documents?status=no-content&limit=1000")
NCJSON=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
rows=d.get("documents",[])
print(len(rows), "YES" if any(r["name"]==sys.argv[1] for r in rows) else "NO",
      "OK" if all(r["status"]=="no-content" for r in rows) and "total" in d else "BAD")' \
  "$DELTA_DOC" <<<"$NCBODY")
read -r NCOUNT NCHAS NCSHAPE <<<"$NCJSON"
[ "$NCHAS" = "YES" ] \
  && ok "the reconciled $DELTA_DOC IS discoverable through ?status=no-content" \
  || bad "$DELTA_DOC absent from the no-content filter"
[ "$NCSHAPE" = "OK" ] \
  && ok "every returned row is status=no-content, response shape unchanged ($NCOUNT rows)" \
  || bad "no-content filter rows/shape wrong"
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$J" "$GATE/api/documents?status=bogus")
[ "$CODE" = "422" ] && ok "unknown status value -> 422 (UX1-ζ validation intact)" \
  || bad "?status=bogus -> $CODE (want 422)"
note "MEASURED, and it is NOT the brief's 16 — see docs/WP-UX3_Findings.md §2."
note "The 16 is a CORPUS figure (15 skipped_empty + 1 hollow) and is correct as"
note "the OCR scope input (UX3-ε). It is not what this filter can ever return:"
note "  - the register rolls split pages up to their PARENT document, so the 12"
note "    wcglp_E-page-* skipped_empty pages are inside wcglp_E.pdf, which is"
note "    indexed (964 vectors, 376 pages) and correctly not no-content;"
note "  - 'C3 Handcheck.pdf' is tagged into the DEACTIVATED compartment"
note "    zz-pixel-check, and C2.1 makes those dark to EVERYONE;"
note "  - the rest of the page is unrelated accounting residue from earlier WPs."
note "The stable, meaningful assertion is the one above: δ's document is now"
note "discoverable there, and it was not before (measured 24 -> 25 rows)."

hdr "10/10 — regression (§6.10, run separately)"
note "tests/smoke_phase0.sh · tests/acceptance_phase1.sh (Part 1 + parts 2-19)"
note "retrieval eval --gate GREEN · ui/: npx tsc --noEmit clean · npx vitest run"
note "(one known failure: ui/src/__tests__/query-workspace.test.tsx, pre-existing)"
note "Compare against the LATEST record in Kuloko_Project_State_Handoff.md §9a."

hdr "HAND UI (run separately — rendered pixels)"
note "Cassie: upload a PARTIAL-COVERAGE image PDF -> the row reads"
note "  'No extractable text — this document won't be searchable.' as a WARNING."
note "  This is F4 from the UX2.1a round, still untested at pixels, and it failed"
note "  twice before because the fixture was a full-page raster (which lands on"
note "  the OLD path and proves nothing about UX3)."
note "Then open the register's no-content filter and confirm ScrabbleJo.pdf is listed."

rm -f "$J"
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines + hand UI, then commit WP-UX3.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Do not commit.\n' "$FAIL"
fi
exit "$FAIL"
