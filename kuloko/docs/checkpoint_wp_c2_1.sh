#!/usr/bin/env bash
# ============================================================================
# WP-C2.1 hand-checkpoint — document-enumeration no-oracle
#
# Proves a same-clearance NON-MEMBER cannot detect a compartmented doc via any
# listing/count surface: no row, no filename, not counted. Pass condition is the
# ABSENCE of the fixture filename in the non-member's list output — read by eye.
#
# RUN:  bash checkpoint_wp_c2_1.sh   (plain prompt, not after `bash`)
#
# >>> REPO-SPECIFIC — CONFIRMED against the WP-C2.1 build (2026-07-24): <<<
#   Listing is ONE consolidated function (routers/documents.py list_documents):
#   GET /api/documents serves the register, the WPA2 governance/freshness
#   register (governance rides every row), the review queue
#   (?freshness=needs-review), filename search (?q=), and both counts
#   (total + freshness_counts). The OTHER enumeration surface is the
#   pipeline-events feed, GET /api/ingestion/events (display_name column) —
#   checked in section 3 alongside the review queue. Counts come from the
#   DOC_LIST payload ("total"); no separate count endpoint exists.
#   Accounts: tests/wpc2_compartment_setup.py (SMOKE_RUN_ID=c21chk) —
#   MEMBER_B=zz-smoke-c2mem-c21chk, NONMEMBER_B=zz-smoke-c2non-c21chk.
#   (Purge name-probe no-oracle is verified by hand alongside this script.)
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"

DOC_LIST="${DOC_LIST:-/api/documents?limit=1000}"
GOV_LIST="${GOV_LIST:-/api/ingestion/events?limit=500}"   # events feed (the 2nd real surface)
REVIEW_LIST="${REVIEW_LIST:-/api/documents?freshness=needs-review&limit=1000}"
PICKER_LIST="${PICKER_LIST:-/api/documents?q=Kestrel}"

RID="${RID:-c21chk}"
MEMBER_B="${MEMBER_B:-zz-smoke-c2mem-$RID}"; NONMEMBER_B="${NONMEMBER_B:-zz-smoke-c2non-$RID}"
COMP_DOC="${COMP_DOC:-IA_Case_Kestrel_Brief.txt}"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
get(){ curl -sk -b "$1" "$GATE$2"; }
# count case-insensitive occurrences of the fixture filename in a body
countdoc(){ grep -o -i -- "$COMP_DOC" <<<"$1" | wc -l | tr -d ' '; }

hdr "PRECHECK"
for v in MEMBER_B NONMEMBER_B; do [ -n "${!v}" ] || bad "$v not set"; done
[ "$FAIL" -eq 0 ] || { echo; echo "Set MEMBER_B and NONMEMBER_B (and confirm the *_LIST endpoints), then re-run."; exit 1; }
JM=$(mktemp); echo "Login MEMBER ($MEMBER_B):"; login "$JM" "$MEMBER_B"
JN=$(mktemp); echo "Login NON-MEMBER ($NONMEMBER_B):"; login "$JN" "$NONMEMBER_B"

hdr "1/6 — document register: member sees the filename, non-member does NOT"
LM=$(get "$JM" "$DOC_LIST"); LN=$(get "$JN" "$DOC_LIST")
[ "$(countdoc "$LM")" -ge 1 ] && ok "member's register includes ${COMP_DOC}" || bad "member's register is MISSING ${COMP_DOC} (over-block)"
[ "$(countdoc "$LN")" -eq 0 ] && ok "non-member's register has NO row/filename for ${COMP_DOC}" \
  || { bad "LEAK: ${COMP_DOC} appears in the non-member's register"; echo "$LN" | grep -i -o -- ".\{0,40\}${COMP_DOC}.\{0,20\}" | head; }

hdr "2/6 — count/total excludes the compartmented doc for the non-member (no count oracle)"
# Best-effort: if the list payload exposes a total, compare; else count rows heuristically.
TM=$(python3 -c 'import json,sys
try:
 d=json.loads(sys.stdin.read());
 print(d.get("total") if isinstance(d,dict) and "total" in d else (len(d.get("items",d)) if isinstance(d,dict) else len(d)))
except Exception: print("?")' <<<"$LM" 2>/dev/null)
TN=$(python3 -c 'import json,sys
try:
 d=json.loads(sys.stdin.read());
 print(d.get("total") if isinstance(d,dict) and "total" in d else (len(d.get("items",d)) if isinstance(d,dict) else len(d)))
except Exception: print("?")' <<<"$LN" 2>/dev/null)
note "member total=${TM}  non-member total=${TN}  (non-member must be lower by the compartmented set; never counts a doc it can't see)"
[ "$TM" != "?" ] && [ "$TN" != "?" ] && [ "$TN" -lt "$TM" ] 2>/dev/null && ok "non-member total < member total (hidden doc not counted)" \
  || note "confirm counts by eye — payload shape not auto-parsed; a non-member total that includes the hidden doc is a FAIL"

hdr "3/6 — governance register + review queue: hidden for the non-member"
for ep in "$GOV_LIST" "$REVIEW_LIST"; do
  BN=$(get "$JN" "$ep")
  if grep -qi -- "route\|404\|not found" <<<"$BN" && [ ${#BN} -lt 40 ]; then note "endpoint $ep returned nothing usable — confirm the real path"; continue; fi
  [ "$(countdoc "$BN")" -eq 0 ] && ok "non-member: ${COMP_DOC} absent from $ep" || bad "LEAK: ${COMP_DOC} present in $ep for non-member"
done

hdr "4/6 — picker / filename search does not surface it to the non-member"
BP=$(get "$JN" "$PICKER_LIST")
[ "$(countdoc "$BP")" -eq 0 ] && ok "non-member picker/search for 'Kestrel' returns no ${COMP_DOC}" \
  || bad "LEAK: picker/search surfaced ${COMP_DOC} to the non-member"
note "member picker sanity: $(get "$JM" "$PICKER_LIST" | grep -c -i -- "$COMP_DOC") hit(s) for the member (expect >=1)"

hdr "5/6 — no-oracle shape: absence, not 403/placeholder"
CODE=$(curl -sk -o /dev/null -w '%{http_code}' -b "$JN" "$GATE$DOC_LIST")
[ "$CODE" = "200" ] && ok "non-member list returns 200 with the doc simply absent (not a 403/redacted marker)" \
  || note "non-member list -> $CODE : list itself should succeed; the doc is just absent (no oracle)"

hdr "6/6 — D3 non-regression: an UNTAGGED doc is listed for BOTH"
note "Confirm an untagged Protected-B doc (e.g. an NVPRS briefing) appears in BOTH lists above."
note "Then run the full suite + retrieval eval — GREEN, C1 leak gate armed, counts unchanged except any C2.1 test additions."

rm -f "$JM" "$JN"
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then printf '  \033[32mAutomated checks PASSED.\033[0m Confirm counts (2), D3 (6), and the register at rendered pixels by eye, then commit WP-C2.1.\n'
else printf '  \033[31m%d check(s) FAILED.\033[0m Enumeration leak still open — do not commit.\n' "$FAIL"; fi
exit "$FAIL"
