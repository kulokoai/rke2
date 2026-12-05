#!/usr/bin/env bash
# ============================================================================
# WP-V4a checkpoint — photo capture context (Visual Media Search plan v2).
#
# What it proves, on a live appliance (MUBAI):
#   A  the parser's unit test passes INSIDE kuloko-api (the shipped image), and
#      the image has an IANA zone database (America/Toronto resolves)
#   B  migration 0024 is applied: media_assets exists with its grants
#   C  live uploads — POSITIVE CONTROL FIRST:
#      C1 JPEG with EXIF time + offset + GPS     -> exif/exif, UTC instant right
#      C2 JPEG, EXIF time, no offset, operator tz + clock correction
#                                                 -> exif/operator, corrected
#      C3 PNG with no EXIF + operator capture time -> operator/operator
#      C4 PNG with no EXIF, no context             -> unknown, capture_ts NULL
#      C5 invalid operator fields                  -> still 200 (fail-open),
#                                                     named in media_ignored
#      C6 a .txt with media fields                 -> no media row, "not a photo"
#      C7 re-upload C1 with no fields              -> case number kept
#      C8 audit rows (id watermark, never a ts window): no coordinates, no
#         camera identity in ingest.upload detail
#   D  purge of C1 removes its media row (needs a documents.purge account;
#      skipped with a note otherwise)
#
# RUN:  bash docs/checkpoint_wp_v4a.sh 2>&1 | tee docs/run-logs/v4a_checkpoint_$(date +%Y%m%d-%H%M%S).log
#
# Needs: an account holding source.upload (UPLOADER). Fixture names are
# zz-smoke-v4a-<run>-*; the EXIT trap removes vectors, rows and files.
# Do not run concurrently with the acceptance suite (Part 1 sweeps zz-smoke-*).
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13): MECHANICAL ONLY. A new
# upload is stored under a minted identity <stem>__<12 hex>.<ext>, returned as
# the response's `filename`. upload() still prints only the status code; the
# body goes to $TMP/up.json and upid reads the identity from it. Every media
# row, audit target and purge uses the identity. C7's "re-upload" of C1 is
# sent as replace=<C1's identity>: that is what re-uploading THE SAME document
# means after AC2 (a plain upload is now a second document, which by design
# inherits nothing). C7's assertion is unchanged.
# ============================================================================
set -uo pipefail

ROOT="${ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
UPLOADER="${UPLOADER:-cassie}"
PURGER="${PURGER:-}"                       # optional: an account with documents.purge
RID="${RID:-$(date +%H%M%S)}"
P="zz-smoke-v4a-$RID"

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
# upload <jar> <file> <name> <mime> [extra -F args...] -> prints http code
upload(){ local jar="$1" file="$2" name="$3" mime="$4"; shift 4
  curl -sk -o "$TMP/up.json" -w '%{http_code}' -b "$jar" -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$file;filename=$name;type=$mime" "$@"; }
# WP-AC2: the stored identity of the last upload (the response's `filename`).
upid(){ python3 -c 'import json,sys
try: print(json.load(open(sys.argv[1])).get("filename") or "")
except Exception: print("")' "$TMP/up.json"; }
row(){ q "SELECT capture_time_source||'|'||coalesce(capture_offset_source,'-')||'|'||
          coalesce(to_char(capture_ts AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS'),'-')||'|'||
          coalesce(to_char(capture_local,'YYYY-MM-DD HH24:MI:SS'),'-')||'|'||
          coalesce(case_number,'-')
          FROM media_assets WHERE document_name='$1';"; }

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
print('v4a cleanup: vectors + files swept')" 2>/dev/null
  q "DELETE FROM documents               WHERE document_name LIKE '$P-%';
     DELETE FROM media_assets            WHERE document_name LIKE '$P-%';
     DELETE FROM document_classifications WHERE document_name LIKE '$P-%';
     DELETE FROM ingest_files            WHERE source_file LIKE '$P-%';
     DELETE FROM ingestion_events        WHERE display_name LIKE '$P-%';" >/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

# ── A — unit test inside the shipped image ──────────────────────────────────
hdr "A — tests/media_unit.py inside kuloko-api"
UNIT=$(docker exec -i kuloko-api python - < "$ROOT/tests/media_unit.py" 2>&1)
if printf '%s' "$UNIT" | grep -q '^PASS: media_unit'; then ok "$(printf '%s' "$UNIT" | grep '^PASS')"
else bad "media_unit failed in the container"; printf '%s\n' "$UNIT" | tail -20; fi
if printf '%s' "$UNIT" | grep -q 'no IANA zone database'; then
  bad "kuloko-api has no IANA zone database — named time zones are ignored (fixed offsets still work)"
else ok "IANA zone database present (America/Toronto EDT/EST checks ran)"; fi

# ── B — schema ──────────────────────────────────────────────────────────────
hdr "B — migration 0024"
[ "$(q "SELECT version_num FROM alembic_version;")" = "0024" ] \
  && ok "alembic head is 0024" || bad "alembic head is $(q 'SELECT version_num FROM alembic_version;') (expected 0024)"
GR=$(q "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) FROM information_schema.role_table_grants
        WHERE table_name='media_assets' AND grantee='kuloko_api';")
[ "$GR" = "DELETE,INSERT,SELECT,UPDATE" ] && ok "kuloko_api grants: $GR" || bad "kuloko_api grants: ${GR:-<none>}"

# ── C — live uploads ────────────────────────────────────────────────────────
hdr "C — live uploads as $UPLOADER"
JAR="$TMP/jar"; login "$JAR" "$UPLOADER"
fixture exif-offset "$TMP/c1.jpg"; fixture exif-local "$TMP/c2.jpg"; fixture no-exif "$TMP/c3.png"
cp "$TMP/c3.png" "$TMP/c4.png"; cp "$TMP/c3.png" "$TMP/c5.png"
printf 'WP-V4a fixture (run %s). Not a photo.\n' "$RID" > "$TMP/c6.txt"
WM=$(q "SELECT coalesce(max(id),0) FROM audit_log;")

# C1 — positive control: if this fails, every later check proves nothing.
S=$(upload "$JAR" "$TMP/c1.jpg" "$P-c1.jpg" image/jpeg -F media_case_number=26-V4A); I1=$(upid)
R=$(row "$I1")
if [ "$S" = "200" ] && [ "$R" = "exif|exif|2026-10-18 23:42:10|2026-10-18 19:42:10|26-V4A" ]; then
  ok "C1 positive control: EXIF time + offset -> 23:42:10 UTC, case 26-V4A"
else bad "C1 positive control: http=$S row=${R:-<none>} — STOP, later checks are meaningless"; exit 1; fi

S=$(upload "$JAR" "$TMP/c2.jpg" "$P-c2.jpg" image/jpeg \
      -F media_timezone=America/Toronto -F media_clock_offset_s=-600); I2=$(upid)
R=$(row "$I2")
[ "$S" = "200" ] && [ "$R" = "exif|operator|2026-10-18 23:32:10|2026-10-18 19:32:10|-" ] \
  && ok "C2 operator timezone + 10-min clock correction applied" || bad "C2 http=$S row=${R:-<none>}"

S=$(upload "$JAR" "$TMP/c3.png" "$P-c3.png" image/png -F media_captured_at=2026-10-18T20:05:00-04:00); I3=$(upid)
R=$(row "$I3")
[ "$S" = "200" ] && [ "$R" = "operator|operator|2026-10-19 00:05:00|2026-10-18 20:05:00|-" ] \
  && ok "C3 operator capture time for a photo with no EXIF" || bad "C3 http=$S row=${R:-<none>}"

S=$(upload "$JAR" "$TMP/c4.png" "$P-c4.png" image/png); I4=$(upid)
R=$(row "$I4")
[ "$S" = "200" ] && [ "$R" = "unknown|-|-|-|-" ] \
  && ok "C4 no EXIF, no context -> unknown, never invented" || bad "C4 http=$S row=${R:-<none>}"

S=$(upload "$JAR" "$TMP/c5.png" "$P-c5.png" image/png -F media_timezone=Mars/Olympus -F media_clock_offset_s=ten); I5=$(upid)
[ "$S" = "200" ] && [ -n "$(row "$I5")" ] \
  && ok "C5 invalid fields do not block the upload (fail-open)" || bad "C5 http=$S"

S=$(upload "$JAR" "$TMP/c6.txt" "$P-c6.txt" text/plain -F media_case_number=26-V4A); I6=$(upid)
N=$(q "SELECT count(*) FROM media_assets WHERE document_name='$I6';")
[ "$S" = "200" ] && [ "$N" = "0" ] && ok "C6 non-photo: uploaded, no media row" || bad "C6 http=$S rows=$N"

S=$(upload "$JAR" "$TMP/c1.jpg" "$P-c1.jpg" image/jpeg -F replace="$I1")
R=$(row "$I1")
[ "$S" = "200" ] && [ "${R##*|}" = "26-V4A" ] \
  && ok "C7 re-upload without fields keeps the stored case number" || bad "C7 http=$S row=${R:-<none>}"

# C8 — audit, by id watermark.
AUD(){ q "SELECT detail::text FROM audit_log WHERE id > $WM AND action='ingest.upload'
          AND target_id='$1' ORDER BY id LIMIT 1;"; }
A1=$(AUD "$I1"); A5=$(AUD "$I5"); A6=$(AUD "$I6")
printf '%s' "$A1" | grep -q '"capture_time_source": "exif"' && printf '%s' "$A1" | grep -q '"gps_present": true' \
  && ok "C8 audit carries capture provenance" || bad "C8 audit C1: ${A1:-<none>}"
if printf '%s' "$A1" | grep -qE '43\.65|79\.38|Hikvision|DS-2CD'; then bad "C8 audit leaks coordinates or camera identity"
else ok "C8 audit holds no coordinates and no camera identity"; fi
printf '%s' "$A5" | grep -q '"timezone": "unknown timezone"' && printf '%s' "$A5" | grep -q '"clock_offset_s"' \
  && ok "C8 ignored fields are named in media_ignored" || bad "C8 audit C5: ${A5:-<none>}"
printf '%s' "$A6" | grep -q '"case_number": "not a photo"' \
  && ok "C8 non-photo media fields recorded as ignored" || bad "C8 audit C6: ${A6:-<none>}"

# ── D — purge removes the media row ─────────────────────────────────────────
hdr "D — purge"
if [ -n "$PURGER" ]; then
  PJ="$TMP/pjar"; login "$PJ" "$PURGER"
  sleep 20   # let C1's pipeline run settle before purging it
  S=$(curl -sk -o /dev/null -w '%{http_code}' -b "$PJ" -X POST -H 'X-Kuloko-CSRF: 1' \
        -H 'Content-Type: application/json' -d '{"confirm": true}' \
        "$GATE/api/documents/$I1/purge")
  N=$(q "SELECT count(*) FROM media_assets WHERE document_name='$I1';")
  [ "$S" = "200" ] && [ "$N" = "0" ] && ok "purge removed the media row" || bad "purge http=$S rows left=$N"
else
  note "PURGER not set — purge check skipped (PURGER=<account with documents.purge> to run it)"
fi

hdr "RESULT"
[ "$FAIL" -eq 0 ] && echo "WP-V4a checkpoint: ALL PASS" || echo "WP-V4a checkpoint: $FAIL FAILURE(S)"
exit "$FAIL"
