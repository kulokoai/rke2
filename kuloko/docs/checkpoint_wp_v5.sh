#!/usr/bin/env bash
# ============================================================================
# WP-V5 checkpoint — video moments on the appliance.
# Brief: docs/WP-V5_VideoMoments_Kickoff.md · assumptions: WP-V5_Assumptions_Confirmed.md
#
# WHAT THIS PROVES (on a box with KULOKO_VIDEO_INGEST_ENABLED=true, Docling 2.127)
#   1. The appliance publishes Kuloko's video profile and accepts a 2.127 client.
#   2. A verified desktop video document is what gets indexed: timed text,
#      parser=prep-video, the motion frame and the plate read off it.
#   3. Compartments, paired: the member's compartmented video exists for her;
#      for the non-member it is byte-identical to a video that does not exist.
#   4. An unverifiable document falls back, never rejected: indexed by the
#      kuloko-video container (parser=appliance-video) when it runs, or failed
#      with its reason when it does not - never sent to docling-serve.
#   5. The web upload's pinned response is unchanged for a video.
#   6. Faces: with KULOKO_VIDEO_FACE_INDEX on, the face seen at 00:00:04 is a
#      face point of the video, its crop served to the member and identical to
#      a nonexistent crop for the non-member. Off, nothing biometric is stored.
#
# The sources and documents are backend/tests/fixtures/video/: three small
# generated clips and the desktop's REAL output for each (Docling 2.127,
# Kuloko's video profile), so no desktop is needed on the appliance.
#
# RUN:  bash docs/checkpoint_wp_v5.sh
# FIXTURE (once, same rid) - the WP-P1 accounts:
#   docker exec -i -e SMOKE_RUN_ID=v5chk kuloko-api python - < tests/wpp1_setup.py
# Requires: curl, sha256sum, python3, docker; the embedding model pulled.
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13): MECHANICAL. A submit is
# stored under a minted identity <stem>__<12 hex>.<ext>, and Qdrant's `source`
# (chunks and face points) is that identity. The submit answers {document_id,
# outcome, reason}, so the identity is read back from GET
# /api/prep/register-lookup (the caller's own visible matches, newest first)
# and the Qdrant reads use it; the docling-serve negative greps for both the
# identities and the display names. Line 3's lookup assertions follow contract
# v2's shape (A-12): OLD {"exists":true} / {"exists":false}; NEW a non-empty
# "matches" list for the member / {"matches":[]} for the non-member,
# byte-identical to a missing name. Same meaning.
#
# WP-AC4a (2026-11-04, Prep contract v3, API level 6): MECHANICAL. token()
# sends "label_keys":[<key>] (was "compartment_key":<key>); null = []. The
# callers are unchanged (TokenBody ignores unknown fields, so the old field
# would now be silently dropped and line 3's compartmented video would carry
# no label). No assertion changed.
# ============================================================================
set -uo pipefail
GATE="${GATE:-https://query.rag.local}"
RID="${RID:-v5chk}"
PW="compartment-smoke-password-55"
CASSIE="zz-smoke-p1-cassie-$RID"
ALBA="zz-smoke-p1-alba-$RID"
NET="${NET:-kuloko_kuloko-internal}"
FIX="$(cd "$(dirname "$0")/../backend/tests/fixtures/video" && pwd)"
PY=""; for c in python3 python py; do
  if command -v "$c" >/dev/null 2>&1 && [ "$("$c" -c 'print(7)' 2>/dev/null)" = 7 ]; then PY="$c"; break; fi
done
FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  \033[33mNOTE\033[0m  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
jf(){ "$PY" -c "import sys,json; d=json.load(sys.stdin); print(d$1)" ; }

login() { local jar="$WORK/$1.jar"
  curl -sk -c "$jar" -o /dev/null -X POST "$GATE/api/auth/login" \
    -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
    -d "{\"username\":\"$1\",\"password\":\"$PW\"}"; echo "$jar"; }
token() {  # jar sha filename rank keyjson|null
  # WP-AC4a (Prep contract v3): one key becomes the list label_keys; null = [].
  # OLD body: ...,"classification_rank":$4,"compartment_key":$5}
  local keys="[]"; [ "$5" != null ] && keys="[$5]"
  curl -sk -b "$1" -o "$WORK/tok.json" -w '%{http_code}' -X POST "$GATE/api/prep/token" \
    -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
    -d "{\"source_sha256\":\"$2\",\"filename\":\"$3\",\"classification_rank\":$4,\"label_keys\":$keys}" > "$WORK/code"; }
submit() {  # jar videofile extractionfile manifestfile
  curl -sk -b "$1" -X POST "$GATE/api/prep/submit" -H 'X-Kuloko-CSRF: 1' \
    -F "manifest=<$4" -F "source=@$2;type=video/mp4" -F "extraction=@$3;type=application/json"; }
manifest() {  # token extsha dver phash -> file
  printf '{"token":"%s","docling_version":"%s","profile_hash":"%s","extraction_sha256":"%s","build_id":"0.1.0","ocr_pass":false}' \
    "$1" "$3" "$4" "$2" > "$WORK/man.json"; echo "$WORK/man.json"; }
wait_terminal() {  # jar id -> final status json (videos: description takes a while)
  local s; for _ in $(seq 1 200); do
    s="$(curl -sk -b "$1" "$GATE/api/prep/status/$2")"
    echo "$s" | grep -qE '"status":"(finalized|skipped_empty|failed|stalled)"' && break; sleep 3; done
  echo "$s"; }
qdrant() {  # collection json-body -> raw json
  docker run --rm --network "$NET" curlimages/curl:latest -s -X POST \
    "http://qdrant:6333/collections/$1/points/scroll" -H 'Content-Type: application/json' -d "$2"; }
chunks() {  # collection source -> "parser|text" lines
  qdrant "$1" "{\"filter\":{\"must\":[{\"key\":\"source\",\"match\":{\"value\":\"$2\"}}]},\"limit\":50,\"with_payload\":true,\"with_vector\":false}" \
  | "$PY" -c "import sys,json; [print((p['payload'].get('parser') or '')+'|'+' '.join((p['payload'].get('text') or '').split())) for p in json.load(sys.stdin)['result']['points']]"; }
ident_of() {  # jar display-name -> the newest visible identity with that display name
  curl -sk -b "$1" "$GATE/api/prep/register-lookup?filename=$2" | "$PY" -c 'import sys,json
try: m=json.load(sys.stdin).get("matches") or []
except Exception: m=[]
print(m[0]["document"] if m else "")'; }
stage() {  # fixture-name newname -> copies of the clip and its desktop document
  cp "$FIX/$1.mp4" "$WORK/$2"; cp "$FIX/$1.json" "$WORK/$2.json"; }

[ -n "$PY" ] || { echo "python3 or py required"; exit 2; }
CJ="$(login "$CASSIE")"; AJ="$(login "$ALBA")"
curl -sk -b "$CJ" "$GATE/api/prep/bootstrap" -o "$WORK/boot.json"
PH="$(jf "['extraction_profile']['profile_hash']" < "$WORK/boot.json")"
DV="$(jf "['extraction_profile']['docling_version']" < "$WORK/boot.json")"
[ -n "$PH" ] && [ -n "$DV" ] || { echo "fixture/bootstrap failed — re-seed tests/wpp1_setup.py"; exit 2; }
VIDEO_SVC=0
docker exec kuloko-api python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://kuloko-video:8095/health', timeout=5).status==200 else 1)" >/dev/null 2>&1 && VIDEO_SVC=1
FACE_INDEX="$(docker exec kuloko-api printenv KULOKO_VIDEO_FACE_INDEX 2>/dev/null || echo false)"

hdr "1  the appliance publishes Kuloko's video profile"
[ "$(jf "['extraction_profile']['options'].get('video',{}).get('engine')" < "$WORK/boot.json")" = "kuloko-video" ] \
  && ok "profile carries the video object (engine kuloko-video)" || bad "no video profile published — is KULOKO_VIDEO_INGEST_ENABLED on?"
[ "$DV" = "2.127.0" ] && ok "Docling 2.127.0 accepted" || bad "appliance publishes Docling $DV, not 2.127.0"
jf "['policy']['accepted_types']" < "$WORK/boot.json" | grep -q "'mp4'" \
  && ok "mp4 is an accepted type" || bad "mp4 not accepted"
[ "$VIDEO_SVC" = 1 ] && ok "kuloko-video is healthy on the internal network" \
  || note "kuloko-video not running: section 4 checks the fail-with-reason path instead"

hdr "2  a verified desktop document is what gets indexed"
cd "$WORK"
NAME="v5-cctv-$RID.mp4"; stage cctv_clip "$NAME"
SHA="$(sha256sum "$NAME" | cut -d' ' -f1)"; ESHA="$(sha256sum "$NAME.json" | cut -d' ' -f1)"
token "$CJ" "$SHA" "$NAME" 2 '"p1-smoke-heron"'; TOK="$(jf "['token']" < tok.json)"
R="$(submit "$CJ" "$NAME" "$NAME.json" "$(manifest "$TOK" "$ESHA" "$DV" "$PH")")"
echo "$R" | grep -q '"outcome":"accepted-bypass"' && ok "verified video document -> accepted-bypass" || bad "bypass submit: $R"
ST="$(wait_terminal "$CJ" "$(echo "$R" | jf "['document_id']")")"
echo "$ST" | grep -q '"status":"finalized"' && ok "Sent -> Ingested (finalized)" || bad "status: $ST"
NAME_ID="$(ident_of "$CJ" "$NAME")"
PTS="$(chunks rag-protected-b "$NAME_ID")"
echo "$PTS" | grep -q '^prep-video|' && ok "chunks carry parser=prep-video" || bad "parser: $PTS"
echo "$PTS" | grep -q '\[00:00:39\] Movement' && ok "the van's motion frame is a timed entry at 00:00:39" || bad "no motion entry: $PTS"
echo "$PTS" | grep -q '\[00:00:39\] Text on screen: KULOKO DINER VAN 4471' \
  && ok "the plate read off that frame, with its time" || bad "no on-screen text entry"
echo "$PTS" | grep -q 'Movement (AI-written description' \
  && ok "the frame was described by the appliance's describer" \
  || note "no description (describer unavailable?) - the entry says so, the time is kept"

hdr "3  compartments, paired (D4)"
LC="$(curl -sk -b "$CJ" "$GATE/api/prep/register-lookup?filename=$NAME")"
LA="$(curl -sk -b "$AJ" "$GATE/api/prep/register-lookup?filename=$NAME")"
LN="$(curl -sk -b "$AJ" "$GATE/api/prep/register-lookup?filename=no-such-video-$RID.mp4")"
[ "$(echo "$LC" | jf ".get('matches') and 'nonempty'")" = nonempty ] && ok "POSITIVE: the member sees her compartmented video exists" || bad "member lookup: $LC"
[ "$LA" = "$LN" ] && [ "$LA" = '{"matches":[]}' ] \
  && ok "non-member: compartmented video == nonexistent (byte-identical)" || bad "lookup oracle: $LA vs $LN"

hdr "4  an unverifiable document falls back; a video never reaches docling-serve"
TNAME="v5-tampered-$RID.mp4"; stage canary_clip "$TNAME"
TSHA="$(sha256sum "$TNAME" | cut -d' ' -f1)"
token "$CJ" "$TSHA" "$TNAME" 2 null; TT="$(jf "['token']" < tok.json)"
TR="$(submit "$CJ" "$TNAME" "$TNAME.json" "$(manifest "$TT" "$(printf x | sha256sum | cut -d' ' -f1)" "$DV" "$PH")")"
echo "$TR" | grep -q '"outcome":"accepted-fallback"' && echo "$TR" | grep -q 'did not match its manifest hash' \
  && ok "tampered document -> accepted-fallback (hash), never rejected" || bad "tampered: $TR"
TS="$(wait_terminal "$CJ" "$(echo "$TR" | jf "['document_id']")")"
TNAME_ID="$(ident_of "$CJ" "$TNAME")"
if [ "$VIDEO_SVC" = 1 ]; then
  echo "$TS" | grep -q '"status":"finalized"' && chunks rag-protected-b "$TNAME_ID" | grep -q '^appliance-video|.*Speech: .*[Cc]anary' \
    && ok "the container prepared it: finalized, parser=appliance-video, the spoken canary transcribed" \
    || bad "container fallback: $TS"
else
  echo "$TS" | grep -q '"status":"failed"' && ok "no video service: failed (the reason is in the video.prepare audit row)" \
    || bad "without the container it must fail, not hang or go to Docling: $TS"
fi
DPAT="$TNAME\|$NAME"; for i in "$TNAME_ID" "$NAME_ID"; do [ -n "$i" ] && DPAT="$DPAT\|$i"; done
docker logs --since 30m kuloko-docling 2>&1 | grep -q "$DPAT" \
  && bad "a video reached docling-serve" || ok "docling-serve never saw either video"

hdr "5  the pinned web upload response is unchanged for a video"
WNAME="v5-web-$RID.mp4"; cp "$FIX/canary_clip.mp4" "$WNAME"
WR="$(curl -sk -b "$CJ" -X POST "$GATE/api/ingest/upload" -H 'X-Kuloko-CSRF: 1' -F "file=@$WNAME;type=video/mp4")"
echo "$WR" | grep -q '"filename"' && ! echo "$WR" | grep -q 'outcome\|document_id\|compartment_cue' \
  && ok "web upload body is the raw pipeline passthrough" || bad "web upload body changed: $WR"

hdr "6  faces seen in a video (KULOKO_VIDEO_FACE_INDEX=$FACE_INDEX)"
FNAME="v5-face-$RID.mp4"; stage face_clip "$FNAME"
FSHA="$(sha256sum "$FNAME" | cut -d' ' -f1)"; FESHA="$(sha256sum "$FNAME.json" | cut -d' ' -f1)"
token "$CJ" "$FSHA" "$FNAME" 2 '"p1-smoke-heron"'; FT="$(jf "['token']" < tok.json)"
FR="$(submit "$CJ" "$FNAME" "$FNAME.json" "$(manifest "$FT" "$FESHA" "$DV" "$PH")")"
wait_terminal "$CJ" "$(echo "$FR" | jf "['document_id']")" >/dev/null
FNAME_ID="$(ident_of "$CJ" "$FNAME")"
chunks rag-protected-b "$FNAME_ID" | grep -q '\[00:00:04\] A face is visible\.' \
  && ok "the face moment is a timed entry, whatever the switch" || bad "no face entry"
FP="$(qdrant faces "{\"filter\":{\"must\":[{\"key\":\"source\",\"match\":{\"value\":\"$FNAME_ID\"}}]},\"limit\":10,\"with_payload\":true,\"with_vector\":false}")"
NFP="$(echo "$FP" | "$PY" -c "import sys,json; print(len(json.load(sys.stdin)['result']['points']))")"
if [ "$FACE_INDEX" = "true" ]; then
  [ "$NFP" -ge 1 ] && echo "$FP" | grep -q '"media_kind":"video"' && echo "$FP" | grep -q '"offset_s":4.0' \
    && ok "a face point of the video, at 4.0 s" || bad "face points: $FP"
  IMG="$(echo "$FP" | "$PY" -c "import sys,json; print(json.load(sys.stdin)['result']['points'][0]['payload']['image_id'])")"
  C="$(curl -sk -b "$CJ" -o /dev/null -w '%{http_code}' "$GATE/api/faces/images/$IMG")"
  A="$(curl -sk -b "$AJ" -w ' %{http_code}' "$GATE/api/faces/images/$IMG")"
  N="$(curl -sk -b "$AJ" -w ' %{http_code}' "$GATE/api/faces/images/00000000-0000-4000-8000-000000000000")"
  [ "$C" = 200 ] && ok "POSITIVE: the member is served the crop" || bad "member crop: $C"
  [ "$A" = "$N" ] && echo "$A" | grep -q ' 404$' \
    && ok "non-member: the crop == a nonexistent crop (byte-identical 404)" || bad "crop oracle: $A vs $N"
else
  [ "$NFP" = 0 ] && ok "switch off: no face point stored for the video" || bad "faces stored with the switch off: $NFP"
fi

printf '\n'; if [ "$FAIL" -eq 0 ]; then echo "WP-V5 CHECKPOINT: PASSED"; else echo "WP-V5 CHECKPOINT: $FAIL FAILURE(S)"; fi
exit "$FAIL"
