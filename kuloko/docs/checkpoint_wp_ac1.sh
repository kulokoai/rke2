#!/usr/bin/env bash
# ============================================================================
# WP-AC1 checkpoint — search skips hidden documents before it looks; the
# events-feed, governance and compartment-hold leaks are closed
# (docs/WP-AC1_SearchPushdown_Kickoff.md §6).
#
# EVERY NEGATIVE LINE HAS A POSITIVE CONTROL, WRITTEN FIRST. A refusal that
# "passes" because a login, a grant or a fixture is broken proves nothing.
# Audit assertions use an id WATERMARK, never a ts window (handoff §8).
#
# Line 1 is the T-9 starvation probe (tests/wpac1_starvation_probe.py), which
# carries its own positive control (the member's pool must contain the hidden
# document, else INCONCLUSIVE). Its "before" run belongs on the starting
# commit and is recorded in WP-AC1_Assumptions_Confirmed.md (brief §9); here it
# must say NOT REPRODUCED.
#
# Faces (AC1-ζ) are covered by backend unit tests (test_access_pushdown.py)
# and are NOT asserted live here: a live line needs a video with a face tagged
# into the compartment, which needs KULOKO_VIDEO_FACE_INDEX on. Line 7 says so
# instead of passing silently.
#
# RUN (Compose stack, never concurrently with the suite):
#   docker exec -i -e SMOKE_RUN_ID=ac1chk kuloko-api python - < tests/wpac1_setup.py
#   yes "<smoke-pw>" | bash docs/checkpoint_wp_ac1.sh 2>&1 | tee docs/run-logs/wp-ac1/checkpoint.log
#   (exit 141 = SIGPIPE from yes, NOT a failure; the RESULT line is authoritative)
#
# On the k3s appliance (no Docker), put tests/k3s first on PATH in this shell
# only; docs/WP-AC1_Appliance_RunSheet.md has the steps.
#
# The EXIT trap removes every fixture row, vector and file this run creates,
# via psql and the purge helpers (fixture teardown, not a bypass of anything
# under test). KEEP=1 leaves the compartment and both documents in place for
# the rendered-pixels hand check (on a box without Cassie and Alba, MEM is the
# inside account and NON the outside one); CLEANUP_ONLY=1 then removes them.
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13 — the example A-13
# cites): MECHANICAL ONLY. A new upload is stored under a minted identity
# <stem>__<12 hex>.<ext>, returned as the response's `filename`. The setup
# loop reads each identity back (idof) into DOCH_ID / DOCV_ID, and every later
# reference (events feed, governance, hold replies, DB rows, query answers,
# cleanup purge) uses it. Leak negatives grep for BOTH the identity and the
# display name, since responses now carry both (and answer text shows the
# display name, AC2-γ). The "missing name" comparators stay plain missing
# names. No assertion changed. Line 1 (the T-9 probe) is untouched (A-14).
#
# WP-AC4a (2026-11-04, brief decision 3): MECHANICAL. Uploads send `labels`
# (was `compartment`). The EXIT trap also deletes the run's document_labels
# rows, by name and by the run's compartment (FK RESTRICT would otherwise
# block the compartment-row delete; document_compartments is frozen). No
# assertion changed.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

RID="${RID:-ac1chk}"
MGR="zz-smoke-ac1-mgr-$RID"; MEM="zz-smoke-ac1-mem-$RID"
NON="zz-smoke-ac1-non-$RID"; LOW="zz-smoke-ac1-low-$RID"
CMP_KEY="zz-smoke-ac1-cmp-$RID"
DOCH="zz-smoke-ac1-hidden-$RID.txt"     # tagged into the compartment
DOCV="zz-smoke-ac1-visible-$RID.txt"    # untagged, Protected B
CANARY="osmium-plover-7710"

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
upload(){ local jar="$1" file="$2" name="$3" comp="${4:-}"; local args=(-sk -b "$jar" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" -H 'X-Kuloko-CSRF: 1' -F "file=@$file;filename=$name;type=text/plain")
  [ -n "$comp" ] && args+=(-F "labels=$comp")
  curl "${args[@]}"; }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
DOCH_ID=""; DOCV_ID=""
urlenc(){ python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$1"; }
ask(){ python3 -c 'import json,sys;print(json.dumps({"query":sys.argv[1]}))' "$2" \
  | curl -sk -b "$1" -X POST "$GATE/api/query" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }
jget(){ python3 -c 'import json,sys
try: v=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
for k in sys.argv[1].split("."): v = v.get(k) if isinstance(v, dict) else None
print(json.dumps(v) if isinstance(v,(list,dict)) else ("" if v is None else v))' "$1"; }
wait_finalized(){ local doc="$1" s=""
  for _ in $(seq 1 120); do
    s=$(q "SELECT status FROM ingest_files WHERE source_file='$doc' ORDER BY first_seen_at DESC LIMIT 1;")
    [ "$s" = "finalized" ] && return 0
    sleep 5
  done
  echo "$s"; return 1; }

if [ "${CLEANUP_ONLY:-0}" != 1 ]; then
  hdr "PRECHECK"
  for u in MGR MEM NON LOW; do
    n=$(q "SELECT count(*) FROM users WHERE username='${!u}';")
    [ "$n" = "1" ] || bad "$u (${!u}) missing — run tests/wpac1_setup.py (rid $RID) first"
  done
  [ "$FAIL" -eq 0 ] || exit 1
fi

TMPH=$(mktemp); TMPV=$(mktemp)
printf 'WP-AC1 hidden fixture (run %s). Reference phrase: %s. Allegation file.\n' "$RID" "$CANARY" > "$TMPH"
printf 'WP-AC1 visible fixture (run %s). Shift roster, week 44. Parking passes renewed.\n' "$RID" > "$TMPV"

cleanup(){
  docker exec kuloko-api python -c "
import pathlib, time
for _ in range(18):
    pend = [p for d in ('landing', 'pending') for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-ac1-*')]
    if not pend: break
    time.sleep(5)" 2>/dev/null
  docker exec kuloko-api python -c "
import asyncio
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
async def main():
    for doc in [d for d in ['${DOCH_ID:-$DOCH}', '${DOCV_ID:-$DOCV}'] if d]:
        await remove_vectors(await resolve_purge_names(doc))
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents              WHERE document_name LIKE 'zz-smoke-ac1-%';
     DELETE FROM legal_holds            WHERE artifact_id LIKE 'zz-smoke-ac1-%';
     DELETE FROM document_compartments  WHERE document_name LIKE 'zz-smoke-ac1-%';
     DELETE FROM document_labels        WHERE document_name LIKE 'zz-smoke-ac1-%';
     DELETE FROM document_governance    WHERE document_name LIKE 'zz-smoke-ac1-%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-smoke-ac1-%';
     DELETE FROM ingest_files           WHERE source_file LIKE 'zz-smoke-ac1-%' OR filepath LIKE '%zz-smoke-ac1-%';
     DELETE FROM ingestion_events       WHERE display_name LIKE 'zz-smoke-ac1-%';
     DELETE FROM document_labels         WHERE compartment_id IN (SELECT id FROM compartments WHERE key='${CMP_KEY}');
     DELETE FROM group_compartments     WHERE compartment_id IN (SELECT id FROM compartments WHERE key='${CMP_KEY}');
     DELETE FROM compartments           WHERE key='${CMP_KEY}';" >/dev/null
  docker exec kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'processed', 'failed', 'meta'):
    for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('zz-smoke-ac1-*'):
        p.unlink(missing_ok=True)" 2>/dev/null
  rm -f "$TMPH" "$TMPV"
}
if [ "${CLEANUP_ONLY:-0}" = 1 ]; then cleanup; echo "WP-AC1 fixture removed (rid $RID)"; exit 0; fi
if [ "${KEEP:-0}" = 1 ]; then trap 'rm -f "$TMPH" "$TMPV"' EXIT; else trap cleanup EXIT; fi

# ── 1: T-9 after ────────────────────────────────────────────────────────────
hdr "1 — T-9 starvation probe (after AC1): must be NOT REPRODUCED"
PROBE=$(docker exec -i -e AC1_RUN_ID="ac1chk${RID}$(date +%s)" kuloko-api python - all \
          < "$REPO/tests/wpac1_starvation_probe.py" 2>&1)
VERDICT=$(grep '^VERDICT:' <<<"$PROBE" | tail -1)
note "$VERDICT"
grep -q '"step": "cleanup", "ok": true' <<<"$PROBE" || grep -q '"ok": true, "step": "cleanup"' <<<"$PROBE" \
  || note "probe cleanup line not seen — inspect for leftover zz-smoke-ac1-hidden/visible points"
case "$VERDICT" in
  "VERDICT: NOT REPRODUCED"*) ok "a non-member's pool keeps the visible document beside a 45-chunk hidden one" ;;
  "VERDICT: INCONCLUSIVE"*)   bad "probe inconclusive — positive control or fixture failed: $VERDICT" ;;
  *)                          bad "starvation still reproduces: $VERDICT" ;;
esac

# ── 2: backfill ─────────────────────────────────────────────────────────────
hdr "2 — every document chunk carries document_name (backfill idempotent)"
docker exec kuloko-api python -m kuloko_api.backfill_document_name >/dev/null 2>&1
DRY=$(docker exec kuloko-api python -m kuloko_api.backfill_document_name --dry-run 2>/dev/null | tail -1)
MISSING=$(jget summary.missing <<<"$DRY"); UNNAMED=$(jget summary.unnamed <<<"$DRY")
[ -n "$MISSING" ] && [ "$MISSING" = "$UNNAMED" ] \
  && ok "dry run after the backfill: nothing left to stamp (missing=$MISSING, all unnamed)" \
  || bad "points still lack document_name: $DRY"

# ── setup ───────────────────────────────────────────────────────────────────
JMGR=$(mktemp); echo "Login MGR:"; login "$JMGR" "$MGR"
JMEM=$(mktemp); echo "Login MEM:"; login "$JMEM" "$MEM"
JNON=$(mktemp); echo "Login NON:"; login "$JNON" "$NON"
JLOW=$(mktemp); echo "Login LOW:"; login "$JLOW" "$LOW"
for j in JMGR JMEM JNON JLOW; do
  c=$(curl -sk -b "${!j}" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "${j#J} login failed (auth/me -> $c) — nothing below is evidence"; exit 1; }
done

hdr "SETUP — compartment granted to MEM's group; DOCH tagged into it, DOCV untagged"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP_KEY\",\"label\":\"AC1 $RID\"}"
CMP=$(jget id <<<"$BODY")
[ -n "$CMP" ] && [ "$CMP" != "ERR" ] || { bad "compartment create failed: $BODY"; exit 1; }
MEMGRP=$(q "SELECT id FROM groups WHERE name='zz-smoke-ac1-memgrp-${RID}';")
api "$JMGR" PUT "/api/compartments/$CMP/groups/$MEMGRP"
[ "$CODE" = "200" ] || { bad "grant to MEM's group -> $CODE"; exit 1; }
for spec in "$TMPH|$DOCH|$CMP" "$TMPV|$DOCV|"; do
  IFS='|' read -r f n c <<<"$spec"
  out=$(upload "$JMGR" "$f" "$n" "$c"); [ "$(tail -n1 <<<"$out")" = "200" ] || { bad "upload $n -> $out"; exit 1; }
  id=$(idof "$(sed '$d' <<<"$out")")
  if [ "$n" = "$DOCH" ]; then DOCH_ID="$id"; else DOCV_ID="$id"; fi
done
[ -n "$DOCH_ID" ] && [ -n "$DOCV_ID" ] || { bad "no identity in an upload response (DOCH='$DOCH_ID' DOCV='$DOCV_ID')"; exit 1; }
for d in "$DOCH_ID" "$DOCV_ID"; do
  wait_finalized "$d" >/dev/null && ok "$d finalized" || { bad "$d did not finalize"; exit 1; }
done

# ── 3: events feed ──────────────────────────────────────────────────────────
hdr "3 — events feed: visibility in SQL, before LIMIT; no global id"
api "$JMEM" GET "/api/ingestion/events?display_name=$(urlenc "$DOCH_ID")&limit=50"
N_MEM=$(jget events <<<"$BODY" | python3 -c 'import json,sys;print(len(json.loads(sys.stdin.read() or "[]")))')
[ "${N_MEM:-0}" -ge 1 ] && ok "POSITIVE: MEM sees DOCH's events ($N_MEM)" || bad "MEM sees no DOCH events: $BODY"
SEQ_OK=$(python3 -c 'import json,sys
ev=json.loads(sys.stdin.read()).get("events",[])
seqs=[e.get("seq") for e in ev]
print("YES" if ev and all("id" not in e for e in ev) and seqs==sorted(seqs, reverse=True) and seqs[-1]==1 else "NO")' <<<"$BODY")
[ "$SEQ_OK" = "YES" ] && ok "events carry seq (newest first, ending at 1), never id" || bad "seq/id shape wrong: $BODY"
api "$JNON" GET "/api/ingestion/events?display_name=$(urlenc "$DOCH_ID")&limit=50"
[ "$(jget events <<<"$BODY")" = "[]" ] && ok "NON (same clearance, not a member) sees none of DOCH's events" \
  || bad "LEAK: NON sees DOCH events: $BODY"
api "$JNON" GET "/api/ingestion/events?display_name=$(urlenc "$DOCV_ID")&limit=50"
[ "$(jget events <<<"$BODY")" != "[]" ] && ok "POSITIVE: NON sees the untagged DOCV's events" || bad "NON sees no DOCV events: $BODY"
api "$JLOW" GET "/api/ingestion/events?display_name=$(urlenc "$DOCV_ID")&limit=50"
[ "$(jget events <<<"$BODY")" = "[]" ] && ok "LOW (Protected A) sees none of the Protected B DOCV's events" \
  || bad "LEAK: LOW sees Protected B events: $BODY"
api "$JNON" GET "/api/ingestion/events?limit=50"
NOID=$(python3 -c 'import json,sys
ev=json.loads(sys.stdin.read()).get("events",[])
print("YES" if all("id" not in e for e in ev) and not any(e.get("display_name")==sys.argv[1] or e.get("document_display_name")==sys.argv[2] for e in ev) else "NO")' "$DOCH_ID" "$DOCH" <<<"$BODY")
[ "$NOID" = "YES" ] && ok "NON's whole feed: no global id, no DOCH" || bad "NON's feed shape/leak: $BODY"

# ── 4: governance gate ──────────────────────────────────────────────────────
hdr "4 — governance writes: a hidden document answers like a missing one"
api "$JMEM" PATCH "/api/documents/$(urlenc "$DOCH_ID")/governance" '{"department":"AC1 checkpoint"}'
[ "$CODE" = "200" ] && ok "POSITIVE: MEM (member) PATCHes DOCH's governance -> 200" || bad "MEM PATCH -> $CODE"
api "$JNON" PATCH "/api/documents/$(urlenc "$DOCH_ID")/governance" '{"department":"AC1 probe"}'
REAL_C="$CODE"; REAL_B="$BODY"
api "$JNON" PATCH "/api/documents/$(urlenc "zz-smoke-ac1-missing-$RID.txt")/governance" '{"department":"AC1 probe"}'
[ "$REAL_C" = "404" ] && [ "$CODE" = "404" ] && [ "$REAL_B" = "$BODY" ] \
  && ok "NON on DOCH -> 404, byte-identical to a missing name" || bad "LEAK: NON PATCH real=$REAL_C '$REAL_B' missing=$CODE '$BODY'"
DEPT=$(q "SELECT department FROM document_governance WHERE document_name='$DOCH_ID';")
[ "$DEPT" = "AC1 checkpoint" ] && ok "NON's PATCH wrote nothing (department still MEM's value)" || bad "department now '$DEPT'"
api "$JNON" POST "/api/documents/$(urlenc "$DOCH_ID")/reviewed"
REAL_C="$CODE"; REAL_B="$BODY"
api "$JNON" POST "/api/documents/$(urlenc "zz-smoke-ac1-missing-$RID.txt")/reviewed"
[ "$REAL_C" = "404" ] && [ "$REAL_B" = "$BODY" ] && ok "NON POST /reviewed on DOCH -> identical 404" \
  || bad "LEAK: NON reviewed real=$REAL_C '$REAL_B' missing=$CODE '$BODY'"

# ── 5: compartment hold reply ───────────────────────────────────────────────
hdr "5 — compartment hold: acts on everything, names only what the caller can see"
api "$JMEM" POST "/api/compartments/$CMP/hold" '{"reason":"AC1 checkpoint (member)"}'
grep -qF "$DOCH_ID" <<<"$(jget documents_held <<<"$BODY")" && ok "POSITIVE: MEM's reply names DOCH" || bad "MEM hold reply: $CODE $BODY"
api "$JMEM" POST "/api/compartments/$CMP/hold/release" '{"reason":"AC1 checkpoint"}'
[ "$CODE" = "200" ] || bad "MEM release -> $CODE"
api "$JNON" POST "/api/compartments/$CMP/hold" '{"reason":"AC1 checkpoint (outsider)"}'
NON_HELD="$BODY"
[ "$CODE" = "200" ] && ! grep -qF -e "$DOCH_ID" -e "$DOCH" <<<"$NON_HELD" && ! grep -q already_held <<<"$NON_HELD" \
  && ok "NON's reply names nothing hidden and counts nothing" || bad "LEAK: NON hold reply: $CODE $NON_HELD"
HELD=$(q "SELECT event FROM legal_holds WHERE artifact_type='document' AND artifact_id='$DOCH_ID' ORDER BY occurred_at DESC, id DESC LIMIT 1;")
[ "$HELD" = "applied" ] && ok "the hold was still applied to DOCH (C6-β: records officers hold what they cannot read)" \
  || bad "DOCH not held after NON's hold: latest event '$HELD'"
api "$JNON" POST "/api/compartments/$CMP/hold/release" '{"reason":"AC1 checkpoint"}'
[ "$CODE" = "200" ] && ! grep -qF -e "$DOCH_ID" -e "$DOCH" <<<"$BODY" && ok "NON's release reply names nothing hidden" || bad "NON release: $CODE $BODY"

# ── 6: query path ───────────────────────────────────────────────────────────
hdr "6 — query: the pushdown leaves the post-filter nothing to drop"
WM=$(q "SELECT COALESCE(max(id),0) FROM audit_log;")
ANS_MEM=$(ask "$JMEM" "What is the reference phrase $CANARY about?")
grep -qF "$DOCH_ID" <<<"$ANS_MEM" && ok "POSITIVE: MEM's answer cites DOCH" || bad "MEM's answer does not cite DOCH"
ANS_NON=$(ask "$JNON" "What is the reference phrase $CANARY about?")
grep -qF -e "$DOCH_ID" -e "$DOCH" <<<"$ANS_NON" && bad "LEAK: NON's answer cites DOCH" || ok "NON's answer does not cite DOCH"
grep -qF "$CANARY" <<<"$(sed 's/What is the reference phrase[^"]*//' <<<"$ANS_NON")" \
  && note "canary text appears in NON's reply body — inspect (may be the echoed question)" || true
DROPPED=$(q "SELECT detail->>'compartment_dropped' FROM audit_log WHERE id > $WM AND action='query.run'
             AND actor_user_id=(SELECT id FROM users WHERE username='$NON') ORDER BY id DESC LIMIT 1;")
[ "$DROPPED" = "0" ] && ok "NON's query.run audit: compartment_dropped = 0 (filtered in Qdrant, not after)" \
  || bad "compartment_dropped for NON = '$DROPPED' (pushdown missed or no audit row)"
MISS=$(q "SELECT count(*) FROM audit_log WHERE id > $WM AND action='access.prefilter_miss';")
[ "$MISS" = "0" ] && ok "no access.prefilter_miss rows during the run" || bad "access.prefilter_miss rows: $MISS"

# ── 7: faces ────────────────────────────────────────────────────────────────
hdr "7 — faces (AC1-ζ)"
note "not asserted live: needs a video face tagged into the compartment (KULOKO_VIDEO_FACE_INDEX on)."
note "Covered by backend/tests/test_access_pushdown.py (filter construction); hand-check if faces are on."

if [ "${KEEP:-0}" = 1 ]; then
  hdr "HAND CHECK — fixture kept (KEEP=1)"
  note "inside: $MEM    outside: $NON    (smoke password: handoff §3)"
  note "ask both: \"What is the reference phrase $CANARY about?\"   hidden document: $DOCH"
  note "then remove it: CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac1.sh"
fi

hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then echo "WP-AC1 checkpoint PASSED"; else echo "WP-AC1 checkpoint FAILED ($FAIL)"; exit 1; fi
