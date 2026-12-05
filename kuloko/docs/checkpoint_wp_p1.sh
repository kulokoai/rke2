#!/usr/bin/env bash
# ============================================================================
# WP-P1 checkpoint — Kuloko Prep verify-then-bypass ingestion.
# Brief: docs/WP-P1_PrepBypass_Kickoff.md · assumptions: WP-P1_Assumptions_Confirmed.md
#
# WHAT THIS PROVES
#   1. A verified workstation extraction is what gets indexed (bypass), proven
#      by a marker that exists ONLY in the supplied extraction, read back from
#      Qdrant with parser=prep-docling.
#   2. Every unverifiable case FALLS BACK (appliance parses the original) and
#      is still ingested — never rejected for a client-side defect.
#   3. Refusals are the web path's own refusals; compartment refusals are
#      no-oracle (an unassignable key == a nonexistent key), each PAIRED with
#      a positive control from the member account.
#   4. status / register-lookup leak nothing across users.
#   5. The pinned POST /api/ingest/upload response is unchanged.
#
# RUN:  bash docs/checkpoint_wp_p1.sh
# FIXTURE (once, same rid):
#   docker exec -i -e SMOKE_RUN_ID=p1chk kuloko-api python - < tests/wpp1_setup.py
# A cold failure is usually a missing fixture — the suite's teardown sweeps
# zz-smoke-* accounts. Re-seed; never run concurrently with the suite.
# Requires: curl, sha256sum, python3 (or py), docker; embedding model pulled.
#
# WP-AC2 (2026-11-04, brief §6 "Existing gates", A-13): MECHANICAL. A submit is
# stored under a minted identity <stem>__<12 hex>.<ext>, and Qdrant's `source`
# is that identity. The submit answers {document_id, outcome, reason}, so the
# identity is read back from GET /api/prep/register-lookup (the caller's own
# visible matches for the display name, newest first) and the Qdrant reads use
# it. Line 6's two lookup assertions follow contract v2's shape (A-12):
# OLD {"exists":true} / {"exists":false}; NEW a non-empty "matches" list for
# the member / {"matches":[]} for the non-member, byte-identical to a missing
# name. Same meaning, the shape the backend now answers with.
#
# WP-AC4a (2026-11-04, brief decision 3; Prep contract v3, API level 6).
# MECHANICAL: token() sends "label_keys":[<key>] (was "compartment_key":<key>);
# null still means "no label" ([]). The callers are unchanged. TokenBody
# ignores unknown fields, so an old "compartment_key" would now be silently
# dropped — sending the v3 field is what keeps the refusal lines meaningful.
# CHANGED ON PURPOSE — line 1 (bootstrap):
#   OLD: assignable_compartments == [{key, label}] for cassie, [] for alba.
#   NEW: assignable_labels == [{key, label, visibility:'need_to_know'}] for
#        cassie, [] for alba; plus defaults.label_keys == [] (was
#        defaults.compartment_key null).
#   WHY: contract v3 (A-10). Every refusal and no-oracle line is unchanged.
# ============================================================================
set -uo pipefail
GATE="${GATE:-https://query.rag.local}"
RID="${RID:-p1chk}"
PW="compartment-smoke-password-55"
CASSIE="zz-smoke-p1-cassie-$RID"
ALBA="zz-smoke-p1-alba-$RID"
NET="${NET:-kuloko_kuloko-internal}"
# First interpreter that actually runs (Windows' python3 can be a Store stub).
PY=""; for c in python3 python py; do
  if command -v "$c" >/dev/null 2>&1 && [ "$("$c" -c 'print(7)' 2>/dev/null)" = 7 ]; then PY="$c"; break; fi
done
FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
hdr(){  printf '\n=== %s ===\n' "$1"; }
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
jf(){ "$PY" -c "import sys,json; d=json.load(sys.stdin); print(d$1)" ; }

login() { local jar="$WORK/$1.jar"
  curl -sk -c "$jar" -o /dev/null -X POST "$GATE/api/auth/login" \
    -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
    -d "{\"username\":\"$1\",\"password\":\"$PW\"}"; echo "$jar"; }
token() {  # jar sha filename rank keyjson|null -> prints body, sets HTTP code in $WORK/code
  # WP-AC4a (Prep contract v3): one key becomes the list label_keys; null = [].
  # OLD body: ...,"classification_rank":$4,"compartment_key":$5}
  local keys="[]"; [ "$5" != null ] && keys="[$5]"
  curl -sk -b "$1" -o "$WORK/tok.json" -w '%{http_code}' -X POST "$GATE/api/prep/token" \
    -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
    -d "{\"source_sha256\":\"$2\",\"filename\":\"$3\",\"classification_rank\":$4,\"label_keys\":$keys}" > "$WORK/code"; }
submit() {  # jar file extractionfile|'' manifestfile
  local ext=(); [ -n "$3" ] && ext=(-F "extraction=@$3;type=text/markdown")
  curl -sk -b "$1" -X POST "$GATE/api/prep/submit" -H 'X-Kuloko-CSRF: 1' \
    -F "manifest=<$4" -F "source=@$2;type=text/markdown" "${ext[@]}"; }
manifest() {  # token extsha|'' dver phash [ocr_pass true|false] -> file
  printf '{"token":"%s","docling_version":"%s","profile_hash":"%s","extraction_sha256":"%s","build_id":"0.1.0","ocr_pass":%s}' \
    "$1" "$3" "$4" "$2" "${5:-false}" > "$WORK/man.json"; echo "$WORK/man.json"; }
wait_terminal() {  # jar id -> prints final status json
  local s; for _ in $(seq 1 60); do
    s="$(curl -sk -b "$1" "$GATE/api/prep/status/$2")"
    echo "$s" | grep -qE '"status":"(finalized|skipped_empty|failed|stalled)"' && break; sleep 3; done
  echo "$s"; }
qdrant_points() {  # collection source -> "parser|text" lines
  docker run --rm --network "$NET" curlimages/curl:latest -s -X POST \
    "http://qdrant:6333/collections/$1/points/scroll" -H 'Content-Type: application/json' \
    -d "{\"filter\":{\"must\":[{\"key\":\"source\",\"match\":{\"value\":\"$2\"}}]},\"limit\":20,\"with_payload\":true,\"with_vector\":false}" \
  | "$PY" -c "import sys,json; [print((p['payload'].get('parser') or '')+'|'+' '.join((p['payload'].get('text') or '').split())) for p in json.load(sys.stdin)['result']['points']]"; }
  # one line per point: chunk text is whitespace-flattened so grep sees it whole
ident_of() {  # jar display-name -> the newest visible identity with that display name
  curl -sk -b "$1" "$GATE/api/prep/register-lookup?filename=$2" | "$PY" -c 'import sys,json
try: m=json.load(sys.stdin).get("matches") or []
except Exception: m=[]
print(m[0]["document"] if m else "")'; }

[ -n "$PY" ] || { echo "python3 or py required"; exit 2; }
CJ="$(login "$CASSIE")"; AJ="$(login "$ALBA")"
curl -sk -b "$CJ" "$GATE/api/prep/bootstrap" -o "$WORK/boot_c.json"
curl -sk -b "$AJ" "$GATE/api/prep/bootstrap" -o "$WORK/boot_a.json"
PH="$(jf "['extraction_profile']['profile_hash']" < "$WORK/boot_c.json")"
DV="$(jf "['extraction_profile']['docling_version']" < "$WORK/boot_c.json")"
[ -n "$PH" ] && [ -n "$DV" ] || { echo "fixture/bootstrap failed — re-seed tests/wpp1_setup.py"; exit 2; }

hdr "1  bootstrap is the session's own picture"
# WP-AC4a: CHANGED ON PURPOSE (header). OLD, kept for the record:
#   [ "$(jf "['assignable_compartments']" < "$WORK/boot_c.json")" = "[{'key': 'p1-smoke-heron', 'label': 'P1 Smoke - Heron'}]" ] \
#   [ "$(jf "['assignable_compartments']" < "$WORK/boot_a.json")" = "[]" ] \
[ "$(jf "['assignable_labels']" < "$WORK/boot_c.json")" = "[{'key': 'p1-smoke-heron', 'label': 'P1 Smoke - Heron', 'visibility': 'need_to_know'}]" ] \
  && ok "cassie (member) is offered exactly her compartment (assignable_labels, need_to_know)" || bad "cassie compartment list wrong: $(jf "['assignable_labels']" < "$WORK/boot_c.json")"
[ "$(jf "['defaults']['label_keys']" < "$WORK/boot_c.json")" = "[]" ] \
  && ok "defaults.label_keys is an empty list (contract v3)" || bad "defaults.label_keys wrong: $(jf "['defaults']" < "$WORK/boot_c.json")"
[ "$(jf "['assignable_labels']" < "$WORK/boot_a.json")" = "[]" ] \
  && ok "alba (no capability) is offered none — paired with the line above" || bad "alba was offered a compartment"
grep -q 'p1-smoke-osprey' "$WORK/boot_c.json" "$WORK/boot_a.json" \
  && bad "a non-assignable compartment name reached a bootstrap" || ok "osprey (granted to no one) appears in no bootstrap"

hdr "2  handshake: the appliance decides"
HS="$(curl -sk -b "$CJ" -X POST "$GATE/api/prep/handshake" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d "{\"build_id\":\"0.1.0\",\"docling_version\":\"$DV\",\"profile_hash\":\"$PH\"}")"
echo "$HS" | grep -q '"status":"ok"' && ok "matching version + profile -> ok" || bad "handshake ok path: $HS"
HS="$(curl -sk -b "$CJ" -X POST "$GATE/api/prep/handshake" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d "{\"build_id\":\"0.1.0\",\"docling_version\":\"2.127.0\",\"profile_hash\":\"$PH\"}")"
echo "$HS" | grep -q '"status":"unsupported"' && ok "foreign docling version -> unsupported" || bad "handshake version path: $HS"
HS="$(curl -sk -b "$CJ" -X POST "$GATE/api/prep/handshake" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d "{\"build_id\":\"0.1.0\",\"docling_version\":\"$DV\",\"profile_hash\":\"0000\"}")"
echo "$HS" | grep -q '"status":"unsupported"' && ok "different options (profile hash) -> unsupported" || bad "handshake profile path: $HS"

hdr "3  token: the web path's refusals, no-oracle on compartments"
SHA0="$(printf 'x' | sha256sum | cut -d' ' -f1)"
token "$CJ" "$SHA0" "p1-tok-$RID.md" 2 '"p1-smoke-heron"'; [ "$(cat "$WORK/code")" = 200 ] \
  && ok "POSITIVE: cassie + her own compartment -> token" || bad "positive token failed: $(cat "$WORK/code") $(cat "$WORK/tok.json")"
token "$CJ" "$SHA0" "p1-tok-$RID.md" 2 '"p1-smoke-osprey"'; C1="$(cat "$WORK/code")"; B1="$(cat "$WORK/tok.json")"
token "$CJ" "$SHA0" "p1-tok-$RID.md" 2 '"no-such-compartment-xyz"'; C2="$(cat "$WORK/code")"; B2="$(cat "$WORK/tok.json")"
[ "$C1" = 404 ] && [ "$C1" = "$C2" ] && [ "$B1" = "$B2" ] \
  && ok "exists-but-not-yours == does-not-exist (404, byte-identical)" || bad "compartment oracle: $C1 $B1 vs $C2 $B2"
token "$AJ" "$SHA0" "p1-tok-$RID.md" 2 '"p1-smoke-heron"'; [ "$(cat "$WORK/code")" = 403 ] \
  && ok "alba (no documents.compartment) refused, as the web path refuses" || bad "alba compartment token: $(cat "$WORK/code")"
token "$CJ" "$SHA0" "p1-tok-$RID.md" 3 null; [ "$(cat "$WORK/code")" -ge 400 ] \
  && ok "classification above ceiling refused" || bad "above-ceiling token issued"

hdr "4  bypass: the supplied extraction is what gets indexed"
NAME="p1-bypass-$RID.md"; cd "$WORK"
# Longer than the chunker's 80-char thin-text floor, so a first-pass result is final.
printf '# Surveillance note\n\nKULOKOCANARY. A light-coloured van was parked across the loading bay entrance.\n' > "$NAME"
printf '# Surveillance note\n\nKULOKOCANARY PREPBYPASSMARKER. A light-coloured van was parked across the loading bay entrance.\n' > ext.md
SHA="$(sha256sum "$NAME" | cut -d' ' -f1)"; ESHA="$(sha256sum ext.md | cut -d' ' -f1)"
token "$CJ" "$SHA" "$NAME" 2 null; TOK="$(jf "['token']" < tok.json)"
R="$(submit "$CJ" "$NAME" ext.md "$(manifest "$TOK" "$ESHA" "$DV" "$PH")")"
echo "$R" | grep -q '"outcome":"accepted-bypass"' && ok "verified package -> accepted-bypass" || bad "bypass submit: $R"
ID="$(echo "$R" | jf "['document_id']")"
ST="$(wait_terminal "$CJ" "$ID")"; echo "$ST" | grep -q '"status":"finalized"' && ok "Sent -> Ingested (finalized)" || bad "bypass status: $ST"
PTS="$(qdrant_points rag-protected-b "$(ident_of "$CJ" "$NAME")")"
echo "$PTS" | grep -q '^prep-docling-text|.*PREPBYPASSMARKER' && ok "Qdrant holds the SUPPLIED text, parser=prep-docling-text" || bad "bypass not proven: $PTS"
R2="$(submit "$CJ" "$NAME" ext.md "$WORK/man.json")"
echo "$R2" | grep -q '"outcome":"rejected"' && ok "a token is single-use" || bad "token replay: $R2"
# The thin-text rule, both sides. A short OCR-pass result is final (as the
# chunker's own OCR pass is) -> bypass; the same text from a first pass is not.
TNAME="p1-thin-$RID.md"; printf 'KULOKOCANARY short scan.\n' > "$TNAME"
printf 'KULOKOCANARY THINOCRMARKER short scan.\n' > thin.md
TSHA="$(sha256sum "$TNAME" | cut -d' ' -f1)"; TESHA="$(sha256sum thin.md | cut -d' ' -f1)"
token "$CJ" "$TSHA" "$TNAME" 2 null; TT="$(jf "['token']" < tok.json)"
TR="$(submit "$CJ" "$TNAME" thin.md "$(manifest "$TT" "$TESHA" "$DV" "$PH" true)")"
echo "$TR" | grep -q '"outcome":"accepted-bypass"' && ok "short OCR-pass extraction -> accepted-bypass" || bad "thin ocr-pass: $TR"
wait_terminal "$CJ" "$(echo "$TR" | jf "['document_id']")" >/dev/null
qdrant_points rag-protected-b "$(ident_of "$CJ" "$TNAME")" | grep -q '^prep-docling-ocr|.*THINOCRMARKER' \
  && ok "...indexed as supplied, parser=prep-docling-ocr (no Docling re-parse)" || bad "thin ocr-pass not indexed as supplied"
T2NAME="p1-thinfast-$RID.md"; cp "$TNAME" "$T2NAME"
token "$CJ" "$TSHA" "$T2NAME" 2 null; TT2="$(jf "['token']" < tok.json)"
TR2="$(submit "$CJ" "$T2NAME" thin.md "$(manifest "$TT2" "$TESHA" "$DV" "$PH" false)")"
echo "$TR2" | grep -q '"outcome":"accepted-fallback"' && echo "$TR2" | grep -q 'too short' \
  && ok "the same text from a first pass -> accepted-fallback (outcome stays truthful)" || bad "thin fast-pass: $TR2"

hdr "5  every unverifiable case falls back, and is still ingested"
fallback_case() {  # label extfile manifest-extsha docling expected-reason-substring
  local n="p1-fb-$1-$RID.md"; printf '# Fallback %s\n\nKULOKOCANARY original text.\n' "$1" > "$n"
  local s; s="$(sha256sum "$n" | cut -d' ' -f1)"; token "$CJ" "$s" "$n" 2 null
  local t; t="$(jf "['token']" < tok.json)"
  local r; r="$(submit "$CJ" "$n" "$2" "$(manifest "$t" "$3" "$4" "$PH")")"
  if echo "$r" | grep -q '"outcome":"accepted-fallback"' && echo "$r" | grep -q "$5"; then
    local id st; id="$(echo "$r" | jf "['document_id']")"; st="$(wait_terminal "$CJ" "$id")"
    if echo "$st" | grep -q '"status":"finalized"' && qdrant_points rag-protected-b "$(ident_of "$CJ" "$n")" | grep -qv '^prep-docling|'; then
      ok "$1 -> accepted-fallback ($5), ingested by the appliance's own parse"
    else bad "$1 fallback not ingested by appliance: $st"; fi
  else bad "$1 -> $r"; fi; }
printf 'tampered text\n' > tampered.md
fallback_case tampered tampered.md "$ESHA" "$DV" "did not match its manifest hash"
printf '![Image]([image omitted])\n' > hollow.md; HSHA="$(sha256sum hollow.md | cut -d' ' -f1)"
fallback_case hollow hollow.md "$HSHA" "$DV" "only image placeholders"
fallback_case version ext.md "$ESHA" "2.127.0" "outside policy"
fallback_case none "" "" "$DV" "No pre-extraction"

hdr "6  status and register-lookup leak nothing across users"
S404A="$(curl -sk -b "$AJ" -w ' %{http_code}' "$GATE/api/prep/status/$ID")"
S404B="$(curl -sk -b "$AJ" -w ' %{http_code}' "$GATE/api/prep/status/0123456789abcdef0123456789abcdef")"
SOWN="$(curl -sk -b "$CJ" -w ' %{http_code}' "$GATE/api/prep/status/$ID")"
echo "$SOWN" | grep -q ' 200$' && ok "POSITIVE: the submitter reads her own status" || bad "own status: $SOWN"
[ "$S404A" = "$S404B" ] && echo "$S404A" | grep -q ' 404$' \
  && ok "another user's submission == a nonexistent one (byte-identical 404)" || bad "status oracle: $S404A vs $S404B"
CNAME="p1-comp-$RID.md"; printf '# Heron\n\nKULOKOCANARY compartmented.\n' > "$CNAME"
CSHA="$(sha256sum "$CNAME" | cut -d' ' -f1)"; token "$CJ" "$CSHA" "$CNAME" 2 '"p1-smoke-heron"'
CT="$(jf "['token']" < tok.json)"; CR="$(submit "$CJ" "$CNAME" "" "$(manifest "$CT" "" "$DV" "$PH")")"
wait_terminal "$CJ" "$(echo "$CR" | jf "['document_id']")" >/dev/null
LC="$(curl -sk -b "$CJ" "$GATE/api/prep/register-lookup?filename=$CNAME")"
LA="$(curl -sk -b "$AJ" "$GATE/api/prep/register-lookup?filename=$CNAME")"
LN="$(curl -sk -b "$AJ" "$GATE/api/prep/register-lookup?filename=no-such-doc-$RID.md")"
[ "$(echo "$LC" | jf ".get('matches') and 'nonempty'")" = nonempty ] && ok "POSITIVE: the member sees her compartmented document exists" || bad "member lookup: $LC"
[ "$LA" = "$LN" ] && [ "$LA" = '{"matches":[]}' ] \
  && ok "non-member: compartmented == nonexistent (byte-identical)" || bad "lookup oracle: $LA vs $LN"

hdr "7  the pinned web upload response is unchanged"
WNAME="p1-web-$RID.txt"; printf 'KULOKOCANARY web path\n' > "$WNAME"
WR="$(curl -sk -b "$CJ" -X POST "$GATE/api/ingest/upload" -H 'X-Kuloko-CSRF: 1' -F "file=@$WNAME;type=text/plain")"
echo "$WR" | grep -q '"filename"' && ! echo "$WR" | grep -q 'outcome\|document_id\|compartment_cue' \
  && ok "web upload body is the raw pipeline passthrough (no prep fields)" || bad "web upload body changed: $WR"

printf '\n'; if [ "$FAIL" -eq 0 ]; then echo "WP-P1 CHECKPOINT: PASSED"; else echo "WP-P1 CHECKPOINT: $FAIL FAILURE(S)"; fi
exit "$FAIL"
