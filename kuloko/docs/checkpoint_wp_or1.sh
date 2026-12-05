#!/usr/bin/env bash
# ============================================================================
# WP-OR1 checkpoint — originals stay home.
# docs/WP-OR1_OriginalsStayHome_Kickoff.md §3, §5, §8.
#
#  1. Deploy facts: migration 0037, api_level 10, the documents.keep_originals
#     row, document_origins append-only for the app role, pre-ingest's preview.
#  2. The setting: listed to an administrator, refused to a plain user.
#  3. NOT KEPT (the setting off, its default). A photo and a text note are
#     uploaded with a location. The origin is recorded (location, kind,
#     SHA-256 = the bytes sent, original_kept false); the upload's audit row
#     says original_kept/location_kind and NEVER the location; the photo has a
#     preview. Positive control first: the uploader gets the preview and the
#     origin (200); an outsider gets the byte-identical 404 a nonexistent
#     document gets (D4).
#  4. THE HARD RULE. The note is searched (its sources recorded), the sweep
#     removes its original and the photo's (every copy: landing/, processed/),
#     audited as document.original.removed, and the SAME search returns the
#     SAME sources. The download is now 404, the preview still 200, Retry
#     refuses with "not kept", origin.on_appliance is false.
#  5. KEPT (the setting on): an upload's original survives the sweep.
#  6. A document from before WP-OR1 (no origin row) answers recorded:false.
#
# EVERY NEGATIVE HAS A POSITIVE CONTROL. Audit checks use an id watermark.
# RUN on the k3s appliance from the repo root. Nothing to set. It restores the
# setting as it found it, removes its documents and deactivates its accounts.
# Video stills and "Open original" in the Windows app are the hand check.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
read -r -a KC <<<"${KUBECTL:-sudo k3s kubectl}"; NS="${K3S_NAMESPACE:-rag}"
SMOKE_PW="${SMOKE_PW:-compartment-smoke-password-55}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RID="${RID:-or1chk$(date +%H%M%S)}"
ADM="zz-smoke-or1-adm-$RID"; OUT="zz-smoke-or1-out-$RID"; GRP="zz-smoke-or1-grp-$RID"
RF=/mnt/data/shared/rag-files
TOKEN="zzor1 $RID quokka marmalade lighthouse"
LOCATION='\\fs01\evidence\zz-or1\van.png'

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
kx(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec "deploy/$d" -- "$@"; }
kxi(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec -i "deploy/$d" -- "$@"; }
mkdir -p "$REPO/docs/run-logs/wp-or1"
LOG="${LOG:-$REPO/docs/run-logs/wp-or1/checkpoint-$(date +%Y%m%d-%H%M%S).log}"
exec > >(tee "$LOG") 2>&1
echo "WP-OR1 checkpoint | $(git -C "$REPO" log -1 --oneline 2>/dev/null) | gate $GATE | log $LOG"

"${KC[@]}" -n "$NS" get deploy kuloko-api kuloko-db >/dev/null || { echo "PREFLIGHT: kubectl failed. Run this on the appliance."; exit 1; }
q(){ kx kuloko-db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
login(){ PW="$SMOKE_PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; }
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' ${jar:+-b "$jar"} -X "$m" "$GATE$p" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' ${d:+-d "$d"})
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
# GET to a file: status, content type and size, nothing else printed.
fetch(){ local jar="$1" p="$2"; curl -sk -b "$jar" -o "$WORK/got" -w '%{http_code} %{content_type} %{size_download}' "$GATE$p" -H 'X-Kuloko-CSRF: 1'; }
jget(){ python3 -c 'import json,sys
try: v=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
for k in sys.argv[1].split("."): v = v.get(k) if isinstance(v, dict) else None
print(json.dumps(v) if isinstance(v,(list,dict)) else ("" if v is None else v))' "$1"; }
wm(){ q "SELECT COALESCE(max(id),0) FROM audit_log;"; }
upload(){ # jar file sent-name type level [location kind]
  local args=(-sk -b "$1" -w $'\n%{http_code}' -X POST "$GATE/api/ingest/upload" -H 'X-Kuloko-CSRF: 1'
              -F "file=@$2;filename=$3;type=$4" -F "classification=$5")
  [ -n "${6:-}" ] && args+=(-F "location=$6" -F "location_kind=$7")
  local out; out=$(curl "${args[@]}"); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
sources(){ python3 -c 'import re,sys;print(" ".join(sorted(set(re.findall(r"\"source\"\s*:\s*\"([^\"]+)\"", sys.stdin.read())))))'; }
search(){ curl -sk -b "$1" -X POST "$GATE/api/query" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
    -d "$(python3 -c 'import json,sys;print(json.dumps({"query":"What does the note say about the "+sys.argv[1]+"?","top_k":8}))' "$TOKEN")" | sources; }
sweep_now(){ kx kuloko-api python -c "
import asyncio
from kuloko_api import originals
originals.SWEEP_AFTER_S = 0
print(asyncio.run(originals.sweep_once()))" 2>/dev/null | tail -1; }
files_of(){ kx kuloko-api sh -c "ls $RF/landing/$1 $RF/processed/$1 2>/dev/null" | tr '\n' ' '; }
wait_indexed(){ # document_name -> waits for its latest run's indexed/no_content event
  local n="$1" i
  for i in $(seq 1 60); do
    [ "$(q "SELECT count(*) FROM ingestion_events e JOIN (SELECT DISTINCT ON (document_name) document_id FROM document_origins
           WHERE document_name = '$n' ORDER BY document_name, recorded_at DESC) o ON o.document_id = e.document_id
           WHERE e.stage IN ('indexed','no_content');")" -ge 1 ] 2>/dev/null && return 0
    sleep 10
  done
  return 1; }

API_LEVEL=$(curl -sk "$GATE/api/version" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("api_level",""))
except Exception: print("ERR")')
[ "${API_LEVEL:-0}" -ge 10 ] 2>/dev/null || { echo "PREFLIGHT: api_level '$API_LEVEL' (expected 10 or later): WP-OR1 is not deployed."; exit 1; }
ORIG=$(q "SELECT value::text FROM appliance_policies WHERE key = 'documents.keep_originals';")
[ -n "$ORIG" ] || { echo "PREFLIGHT: no documents.keep_originals row: migration 0037 has not run."; exit 1; }
LEVEL=$(q "SELECT code FROM classifications WHERE NOT COALESCE(hidden, false) ORDER BY rank OFFSET 1 LIMIT 1;")
[ -n "$LEVEL" ] || { echo "PREFLIGHT: no level above the base level is in use; an outsider can't be shown a refusal."; exit 1; }
WORK=$(mktemp -d)

cleanup(){
  q "UPDATE appliance_policies SET value = '$ORIG'::jsonb WHERE key = 'documents.keep_originals';" >/dev/null
  kx kuloko-api python -c "
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
from kuloko_api.originals import drop_previews
async def main():
    async with get_engine().connect() as c:
        rows = (await c.execute(text(\"SELECT DISTINCT document_name FROM document_classifications \"
            \"WHERE document_name LIKE :r\"), {'r': 'zz-or1-%$RID%'})).all()
    for (n,) in rows:
        await remove_vectors(await resolve_purge_names(n))
        drop_previews(n)
asyncio.run(main())" >/dev/null 2>&1
  q "DELETE FROM document_origins         WHERE document_name LIKE 'zz-or1-%$RID%';
     DELETE FROM documents                WHERE document_name LIKE 'zz-or1-%$RID%';
     DELETE FROM media_assets             WHERE document_name LIKE 'zz-or1-%$RID%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-or1-%$RID%';
     DELETE FROM ingest_files             WHERE source_file LIKE 'zz-or1-%$RID%' OR filepath LIKE '%zz-or1-%$RID%';
     DELETE FROM ingestion_events         WHERE display_name LIKE 'zz-or1-%$RID%';" >/dev/null
  kx kuloko-api sh -c "for d in landing pending processed failed meta; do rm -f $RF/\$d/zz-or1-*$RID*; done" 2>/dev/null
  q "DELETE FROM group_members WHERE user_id IN (SELECT id FROM users WHERE username IN ('$ADM','$OUT'));
     DELETE FROM group_permissions WHERE group_id IN (SELECT id FROM groups WHERE name = '$GRP');
     DELETE FROM groups WHERE name = '$GRP';
     UPDATE users SET is_active = false WHERE username IN ('$ADM','$OUT');" >/dev/null
  kx kuloko-api python -c "
import asyncio
from kuloko_api.rbac import invalidate_permissions
asyncio.run(invalidate_permissions())" >/dev/null 2>&1
  rm -rf "$WORK" "${JADM:-}" "${JOUT:-}"
}
trap cleanup EXIT

hdr "1 — deploy facts"
V=$(q "SELECT version_num FROM alembic_version;")
[ "$V" = "0037" ] && ok "alembic at 0037" || note "alembic is '$V' (0037 expected; later is fine)"
[ "$API_LEVEL" = "10" ] && ok "api_level 10" || note "api_level $API_LEVEL (later than 10)"
[ "$ORIG" = "false" ] && ok "Keep original files: false (the default, Q-3)" || note "Keep original files is '$ORIG' on this appliance (restored afterwards)"
P=$(q "SELECT has_table_privilege('kuloko_api','document_origins','INSERT')::text || ',' ||
          has_table_privilege('kuloko_api','document_origins','UPDATE')::text || ',' ||
          has_table_privilege('kuloko_api','document_origins','DELETE')::text;")
[ "$P" = "true,false,false" ] && ok "document_origins: the app role may INSERT, never UPDATE or DELETE" || bad "document_origins privileges are '$P' (expected true,false,false)"
PRE=$(kx kuloko-api python -c "
import struct, zlib, httpx
from kuloko_api.config import get_settings
def png(w, h):
    raw = b''.join(b'\x00' + b'\xff\xcc\x00' * w for _ in range(h))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')
r = httpx.post(get_settings().pre_ingest_url.rstrip('/') + '/v1/preview', content=png(1280, 640), timeout=60)
print(r.status_code, r.headers.get('content-type'), r.headers.get('x-preview-width'), r.headers.get('x-source-width'))" 2>&1 | tail -1)
[ "$PRE" = "200 image/jpeg 640 1280" ] && ok "pre-ingest /v1/preview: 1280 px PNG -> 640 px JPEG" || bad "pre-ingest preview answered '$PRE'"

hdr "SETUP — an administrator (uploads) and an outsider (the base level only)"
kxi kuloko-api env RID="$RID" PW="$SMOKE_PW" ADM="$ADM" OUT="$OUT" GRP="$GRP" python - <<'PY'
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.security import hash_password
PW, ADM, OUT, GRP = os.environ["PW"], os.environ["ADM"], os.environ["OUT"], os.environ["GRP"]
async def main():
    async with get_engine().begin() as c:
        for u in (ADM, OUT):
            await c.execute(text("INSERT INTO users (username, display_name, password_hash) VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, is_active = true, "
                "must_change_password = false, totp_enabled = false, totp_secret = NULL"),
                {"u": u, "h": hash_password(PW)})
        await c.execute(text("INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
            "WHERE g.name = 'Administrators' AND u.username = :u ON CONFLICT DO NOTHING"), {"u": ADM})
        await c.execute(text("INSERT INTO groups (name, description) VALUES (:g, 'ephemeral OR1 checkpoint') "
            "ON CONFLICT (name) DO NOTHING"), {"g": GRP})
        for slug in ("source.view", "query.run"):
            await c.execute(text("INSERT INTO group_permissions (group_id, permission_slug) SELECT id, :s "
                "FROM groups WHERE name = :g ON CONFLICT DO NOTHING"), {"g": GRP, "s": slug})
        await c.execute(text("INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
            "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"), {"g": GRP, "u": OUT})
    await invalidate_permissions()
    print("accounts ready")
asyncio.run(main())
PY
JADM=$(mktemp); JOUT=$(mktemp); login "$JADM" "$ADM"; login "$JOUT" "$OUT"
for j in "$JADM" "$JOUT"; do
  c=$(curl -sk -b "$j" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "a run account cannot log in (auth/me -> $c): nothing below is evidence"; exit 1; }
done
ok "both run accounts log in"

hdr "2 — the setting"
api "$JADM" GET /api/admin/policies
grep -q '"documents.keep_originals"' <<<"$BODY" && ok "an administrator sees Keep original files" || bad "documents.keep_originals not listed ($CODE)"
api "$JOUT" PUT /api/admin/policies/documents.keep_originals '{"value": true}'
[ "$CODE" = "403" ] && ok "a plain user cannot change it (403)" || bad "a plain user's change answered $CODE"
api "$JADM" PUT /api/admin/policies/documents.keep_originals '{"value": false}'
[ "$CODE" = "200" ] && ok "set to OFF for the run" || bad "setting OFF answered $CODE"

hdr "3 — not kept: origin, preview, and the gate"
python3 - "$WORK/van.png" <<'PY'
import struct, sys, zlib
w, h = 1600, 800
raw = b''.join(b'\x00' + b'\xff\xcc\x00' * w for _ in range(h))
chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
open(sys.argv[1], 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
                              + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))
PY
printf 'Field note %s. The %s is a test phrase used only to check that search works after the original file has been removed from the appliance.\n' "$RID" "$TOKEN" >"$WORK/note.txt"
SHA_VAN=$(sha256sum "$WORK/van.png" | cut -d' ' -f1)
W0=$(wm)
upload "$JADM" "$WORK/van.png" "zz-or1-van-$RID.png" image/png "$LEVEL" "$LOCATION" network
VAN=$(jget filename <<<"$BODY")
[ "$CODE" = "200" ] && [ -n "$VAN" ] && ok "photo uploaded as $VAN at $LEVEL" || { bad "photo upload answered $CODE"; exit 1; }
upload "$JADM" "$WORK/note.txt" "zz-or1-note-$RID.txt" text/plain "$LEVEL" 'Shelf 4, box 12' typed
NOTE=$(jget filename <<<"$BODY")
[ "$CODE" = "200" ] && [ -n "$NOTE" ] && ok "note uploaded as $NOTE" || { bad "note upload answered $CODE"; exit 1; }

ROW=$(q "SELECT location || '|' || location_kind || '|' || sha256 || '|' || original_kept::text FROM document_origins WHERE document_name = '$VAN';")
[ "$ROW" = "$LOCATION|network|$SHA_VAN|false" ] && ok "origin recorded: location, network, SHA-256 of the bytes sent, not kept" || bad "origin row is '$ROW'"
ROW=$(q "SELECT location_kind FROM document_origins WHERE document_name = '$NOTE';")
[ "$ROW" = "typed" ] && ok "a typed location is recorded as typed" || bad "the note's location kind is '$ROW'"
AUD=$(q "SELECT (detail->>'original_kept') || '|' || (detail->>'location_kind') || '|' || (detail::text LIKE '%fs01%')::text FROM audit_log
         WHERE id > $W0 AND action = 'ingest.upload' AND target_id = '$VAN' ORDER BY id DESC LIMIT 1;")
[ "$AUD" = "false|network|false" ] && ok "the upload's audit row: original_kept false, kind network, and no location in it" || bad "the upload's audit row reads '$AUD'"

R=""; for i in $(seq 1 12); do R=$(fetch "$JADM" "/api/documents/$VAN/preview"); [ "${R%% *}" = "200" ] && break; sleep 5; done
SIZE=${R##* }
[ "${R%% *}" = "200" ] && [ "$(echo "$R" | cut -d' ' -f2)" = "image/jpeg" ] && [ "$SIZE" -lt 200000 ] 2>/dev/null \
  && ok "POSITIVE: the uploader gets the preview (JPEG, $SIZE bytes)" || bad "the uploader's preview answered '$R'"
api "$JADM" GET "/api/documents/$VAN/origin"
[ "$CODE" = "200" ] && [ "$(jget location <<<"$BODY")" = "$LOCATION" ] && ok "POSITIVE: the uploader gets the origin with its location" || bad "the uploader's origin answered $CODE"
api "$JOUT" GET "/api/documents/zz-or1-none-$RID.png/origin"; NONE_CODE=$CODE; NONE_BODY=$BODY
api "$JOUT" GET "/api/documents/$VAN/origin"
[ "$CODE" = "$NONE_CODE" ] && [ "$BODY" = "$NONE_BODY" ] && [ "$CODE" = "404" ] && ok "the outsider's origin is the byte-identical 404 of a nonexistent document" || bad "the outsider's origin answered $CODE '$BODY'"
api "$JOUT" GET "/api/documents/zz-or1-none-$RID.png/preview"; NONE_CODE=$CODE; NONE_BODY=$BODY
api "$JOUT" GET "/api/documents/$VAN/preview"
[ "$CODE" = "$NONE_CODE" ] && [ "$BODY" = "$NONE_BODY" ] && [ "$CODE" = "404" ] && ok "the outsider's preview is the byte-identical 404 of a nonexistent document" || bad "the outsider's preview answered $CODE"

hdr "4 — the hard rule: search is the same once the originals are gone"
wait_indexed "$NOTE" && ok "the note is indexed" || bad "the note was not indexed within 10 minutes"
wait_indexed "$VAN" || note "the photo is not indexed yet (vision model busy?)"
BEFORE=$(search "$JADM")
grep -q "$NOTE" <<<"$BEFORE" && ok "POSITIVE: search finds the note: $BEFORE" || bad "search did not find the note before the sweep ($BEFORE)"
[ -n "$(files_of "$NOTE")" ] && ok "POSITIVE: the note's original is on the appliance before the sweep" || bad "the note's original was already gone before the sweep"
W1=$(wm)
N=$(sweep_now)
GONE_NOTE=$(files_of "$NOTE"); GONE_VAN=$(files_of "$VAN")
[ -z "$GONE_NOTE" ] && ok "the sweep removed every copy of the note's original (landing/, processed/)" || bad "left behind: $GONE_NOTE"
[ -z "$GONE_VAN" ] && ok "the sweep removed every copy of the photo's original" || note "photo copies remain: $GONE_VAN (not indexed yet?)"
AUD=$(q "SELECT count(*) FROM audit_log WHERE id > $W1 AND action = 'document.original.removed' AND target_id = '$NOTE';")
[ "$AUD" = "1" ] && ok "audited once: document.original.removed" || bad "document.original.removed rows for the note: $AUD"
AFTER=$(search "$JADM")
[ "$AFTER" = "$BEFORE" ] && ok "THE SAME SEARCH, THE SAME SOURCES: $AFTER" || bad "search changed: before '$BEFORE' after '$AFTER'"
R=$(fetch "$JADM" "/api/documents/$NOTE"); [ "${R%% *}" = "404" ] && ok "the download is now 404" || bad "the download answered '$R'"
R=$(fetch "$JADM" "/api/documents/$VAN/preview"); [ "${R%% *}" = "200" ] && ok "the photo's preview is still served" || bad "the preview answered '$R' after the sweep"
api "$JADM" GET "/api/documents/$NOTE/origin"
[ "$(jget on_appliance <<<"$BODY")" = "False" ] || [ "$(jget on_appliance <<<"$BODY")" = "false" ] && ok "origin says the appliance no longer holds it" || bad "origin.on_appliance is '$(jget on_appliance <<<"$BODY")'"
api "$JADM" POST "/api/documents/$NOTE/reingest"
[ "$CODE" = "409" ] && grep -q "not kept on the appliance" <<<"$BODY" && ok "Retry refuses: the original is not kept (409)" || bad "Retry answered $CODE $BODY"

hdr "5 — kept: the setting on keeps the original"
api "$JADM" PUT /api/admin/policies/documents.keep_originals '{"value": true}'
[ "$CODE" = "200" ] && ok "set to ON" || bad "setting ON answered $CODE"
printf 'Kept note %s.\n' "$RID" >"$WORK/kept.txt"
upload "$JADM" "$WORK/kept.txt" "zz-or1-kept-$RID.txt" text/plain "$LEVEL"
KEPT=$(jget filename <<<"$BODY")
ROW=$(q "SELECT location_kind || '|' || original_kept::text FROM document_origins WHERE document_name = '$KEPT';")
[ "$ROW" = "none|true" ] && ok "recorded: no location, kept" || bad "the kept upload's origin is '$ROW'"
wait_indexed "$KEPT" || note "the kept note is not indexed yet"
sweep_now >/dev/null
[ -n "$(files_of "$KEPT")" ] && ok "the sweep left the kept original alone" || bad "the sweep removed a kept original"

hdr "6 — a document from before WP-OR1"
OLD=$(q "SELECT dc.document_name FROM document_classifications dc JOIN classifications c ON c.id = dc.classification_id
         WHERE NOT EXISTS (SELECT 1 FROM document_origins o WHERE o.document_name = dc.document_name)
         AND dc.document_name NOT LIKE 'zz-%' ORDER BY dc.created_at DESC LIMIT 1;")
if [ -n "$OLD" ]; then
  api "$JADM" GET "/api/documents/$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$OLD")/origin"
  [ "$CODE" = "200" ] && [ "$(jget recorded <<<"$BODY")" = "False" -o "$(jget recorded <<<"$BODY")" = "false" ] \
    && ok "an older document answers recorded:false (nothing changes for it, Q-4)" || bad "an older document's origin answered $CODE $BODY"
else
  note "no document from before WP-OR1 on this appliance"
fi

echo
[ "$FAIL" -eq 0 ] && echo "WP-OR1 CHECKPOINT: ALL PASS" || echo "WP-OR1 CHECKPOINT: $FAIL FAILED"
exit "$FAIL"
