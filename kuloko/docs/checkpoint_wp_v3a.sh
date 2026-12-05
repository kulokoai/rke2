#!/usr/bin/env bash
# ============================================================================
# WP-V3a checkpoint — photo search, first usable version.
#
# What it proves, on a live appliance (MUBAI), with migration 0024 applied:
#   A  unit tests inside the shipped kuloko-api image
#      (tests/query_filters_unit.py, tests/media_inline_unit.py)
#   B  "Photo taken between" resolves against the REAL schema: the capture-
#      range allow-list holds the evening photo and not the morning one or
#      the untimed one (resolve_allowed_sources, run in the container)
#   C  ?inline=1 serves a photo in place — POSITIVE CONTROL FIRST — with
#      nosniff + sandbox CSP, and a text file stays an attachment
#   D  the inline view is audited (document.download, inline=true), by id
#      watermark, never a ts window
#   E  optional (OUTSIDER set): a user above the photo's level gets the same
#      403 the download route gives — the inline flag opens no side door
#
# RUN:  bash docs/checkpoint_wp_v3a.sh 2>&1 | tee docs/run-logs/v3a_checkpoint_$(date +%Y%m%d-%H%M%S).log
#
# Needs: UPLOADER with source.upload + source.view (and query.run not needed).
# Fixtures zz-smoke-v3a-<run>-*; the EXIT trap removes rows, vectors, files.
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13): MECHANICAL ONLY. A new
# upload is stored under a minted identity <stem>__<12 hex>.<ext>, returned as
# the response's `filename`. upload() still prints only the status code; the
# body goes to $TMP/up.json and upid reads the identity from it. Every later
# reference (capture-range result, inline/download routes, audit target) uses
# the identity. No assertion changed.
#
# WP-AC3a (A-14, mechanism only): resolve_allowed_sources takes a held level
# set, not a rank. OLD: clearance_rank=<max rank> (every level). NEW: levels=
# a Levels holding every level (levels.ladder). Same documents visible, so the
# allow-list assertions are unchanged.
# ============================================================================
set -uo pipefail

ROOT="${ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
UPLOADER="${UPLOADER:-cassie}"
OUTSIDER="${OUTSIDER:-}"            # optional: an account BELOW the fixture's level
HIGH_CLASS="${HIGH_CLASS:-PROTECTED_B}"   # classification code for E's fixture
RID="${RID:-$(date +%H%M%S)}"
P="zz-smoke-v3a-$RID"

FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
fixture(){ docker exec -i kuloko-api python - --emit-fixture "$1" < "$ROOT/tests/media_unit.py" | base64 -d > "$2"; }
upload(){ local jar="$1" file="$2" name="$3" mime="$4"; shift 4
  curl -sk -o "$TMP/up.json" -w '%{http_code}' -b "$jar" -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$file;filename=$name;type=$mime" "$@"; }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
upid(){ python3 -c 'import json,sys
try: print(json.load(open(sys.argv[1])).get("filename") or "")
except Exception: print("")' "$TMP/up.json"; }

TMP=$(mktemp -d)
cleanup(){
  docker exec kuloko-api python -c "
import asyncio, pathlib, time
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
for _ in range(18):
    if not [p for d in ('landing','pending') for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('$P-*')]: break
    time.sleep(5)
async def main():
    for p in pathlib.Path('/mnt/data/shared/rag-files').glob('*/$P-*'):
        await remove_vectors(await resolve_purge_names(p.name))
asyncio.run(main())
for d in ('landing','pending','processed','failed','meta'):
    for p in pathlib.Path(f'/mnt/data/shared/rag-files/{d}').glob('$P-*'):
        p.unlink(missing_ok=True)
print('v3a cleanup: vectors + files swept')" 2>/dev/null
  q "DELETE FROM documents               WHERE document_name LIKE '$P-%';
     DELETE FROM media_assets            WHERE document_name LIKE '$P-%';
     DELETE FROM document_classifications WHERE document_name LIKE '$P-%';
     DELETE FROM ingest_files            WHERE source_file LIKE '$P-%';
     DELETE FROM ingestion_events        WHERE display_name LIKE '$P-%';" >/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

hdr "A — unit tests inside kuloko-api"
for t in query_filters_unit media_inline_unit; do
  OUT=$(docker exec -i kuloko-api python - < "$ROOT/tests/$t.py" 2>&1)
  printf '%s' "$OUT" | grep -q 'PASS' && ok "$t" || { bad "$t"; printf '%s\n' "$OUT" | tail -8; }
done

hdr "Fixtures as $UPLOADER"
JAR="$TMP/jar"; login "$JAR" "$UPLOADER"
fixture exif-local "$TMP/eve.jpg"; fixture exif-local "$TMP/morn.jpg"; fixture no-exif "$TMP/none.png"
printf 'WP-V3a fixture (run %s).\n' "$RID" > "$TMP/note.txt"
# Same EXIF time (19:42:10); the morning one is shifted by an operator clock
# correction of -11h40m so it lands at 08:02:10 — one fixture, two times.
S1=$(upload "$JAR" "$TMP/eve.jpg"  "$P-eve.jpg"  image/jpeg); EVE=$(upid)
S2=$(upload "$JAR" "$TMP/morn.jpg" "$P-morn.jpg" image/jpeg -F media_clock_offset_s=-42000)
S3=$(upload "$JAR" "$TMP/none.png" "$P-none.png" image/png)
S4=$(upload "$JAR" "$TMP/note.txt" "$P-note.txt" text/plain); NOTE=$(upid)
[ "$S1$S2$S3$S4" = "200200200200" ] && ok "4 fixtures uploaded" \
  || { bad "fixture uploads: $S1 $S2 $S3 $S4 — STOP"; exit 1; }

hdr "B — capture-range allow-list against the real schema"
# WP-AC3a (header): was RANK=$(q "SELECT max(c.rank) FROM classifications c;")
# and clearance_rank=$RANK; now every level as a held set.
ALLOWED=$(docker exec kuloko-api python -c "
import asyncio
from kuloko_api.db import get_engine
from kuloko_api.levels import Levels, ladder
from kuloko_api.query_filters import resolve_allowed_sources
async def main():
    async with get_engine().connect() as conn:
        got = await resolve_allowed_sources(conn,
            {'captured_from': '2026-10-18T17:00', 'captured_to': '2026-10-18T21:00'},
            levels=Levels(tuple(await ladder(conn))), compartments=frozenset())
    print(' '.join(sorted(n for n in got if n.startswith('$P'))))
asyncio.run(main())" 2>&1 | tail -1)
[ "$ALLOWED" = "$EVE" ] && ok "evening range -> only the evening photo" \
  || bad "evening range gave: '${ALLOWED}' (expected $EVE)"

hdr "C — inline photo (positive control first)"
WM=$(q "SELECT coalesce(max(id),0) FROM audit_log;")
H=$(curl -sk -D - -o "$TMP/got.jpg" -b "$JAR" "$GATE/api/documents/$EVE?inline=1" | tr -d '\r')
if printf '%s' "$H" | grep -qi '^content-type: image/jpeg' && printf '%s' "$H" | grep -qi '^content-disposition: inline'; then
  ok "photo served inline as image/jpeg"
else bad "photo inline headers wrong — STOP"; printf '%s\n' "$H" | head -12; exit 1; fi
cmp -s "$TMP/got.jpg" "$TMP/eve.jpg" && ok "bytes identical to the upload" || bad "inline bytes differ"
printf '%s' "$H" | grep -qi '^x-content-type-options: nosniff' && printf '%s' "$H" | grep -qi '^content-security-policy:.*sandbox' \
  && ok "nosniff + sandbox CSP present" || bad "missing nosniff/CSP"
H=$(curl -sk -D - -o /dev/null -b "$JAR" "$GATE/api/documents/$NOTE?inline=1" | tr -d '\r')
printf '%s' "$H" | grep -qi '^content-disposition: attachment' \
  && ok "a text file stays an attachment even with ?inline=1" || bad "text file served inline"

hdr "D — audit"
A=$(q "SELECT detail::text FROM audit_log WHERE id > $WM AND action='document.download'
       AND target_id='$EVE' ORDER BY id LIMIT 1;")
printf '%s' "$A" | grep -q '"inline": true' && ok "inline view audited (inline: true)" || bad "audit: ${A:-<none>}"

hdr "E — the inline flag opens no side door"
if [ -n "$OUTSIDER" ]; then
  S=$(upload "$JAR" "$TMP/eve.jpg" "$P-high.jpg" image/jpeg -F classification="$HIGH_CLASS"); HIGH=$(upid)
  OJ="$TMP/ojar"; login "$OJ" "$OUTSIDER"
  D=$(curl -sk -o /dev/null -w '%{http_code}' -b "$OJ" "$GATE/api/documents/$HIGH")
  I=$(curl -sk -o /dev/null -w '%{http_code}' -b "$OJ" "$GATE/api/documents/$HIGH?inline=1")
  [ "$S" = "200" ] && [ "$D" = "$I" ] && [ "$I" != "200" ] \
    && ok "outsider: download $D, inline $I — identical refusal" || bad "upload=$S download=$D inline=$I"
else
  note "OUTSIDER not set — side-door check skipped (OUTSIDER=<account below $HIGH_CLASS>)"
fi

hdr "RESULT"
[ "$FAIL" -eq 0 ] && echo "WP-V3a checkpoint: ALL PASS" || echo "WP-V3a checkpoint: $FAIL FAILURE(S)"
exit "$FAIL"
