#!/usr/bin/env bash
# ============================================================================
# WP-UX6 checkpoint — design baseline: tokens, primitives, honest dashboard.
#
# WHAT THIS SCRIPT OWNS, AND WHAT IT DOES NOT
# ===========================================
# The primary gate for this WP CANNOT BE SCRIPTED. Density and legibility are
# pixel judgements, and the hand-check sheet is the real gate (§6 of the
# kickoff). This script owns the parts that ARE mechanically checkable:
#
#   the ENTITLEMENT GATING  -> here, against the live API with three real
#                              principals. Absence of a section is the
#                              property, so every negative has a PAIRED
#                              POSITIVE from a principal who DOES hold the
#                              slug — otherwise "alba has no agents section"
#                              passes when the endpoint is simply broken.
#   the CORPUS SOURCE       -> here. The dashboard must read the register's
#                              guarded totals, never a raw table count.
#   the ANTI-ORACLES (zeta) -> ui/src/__tests__/deliberate-by-design.test.ts
#   the NAV TIERS (eta)     -> ui/src/__tests__/ux6-design-baseline.test.tsx
#   the PRIMITIVES (gamma)  -> same file, plus greps below for singularity
#
# RUN:  bash docs/checkpoint_wp_ux6.sh
#
# FIXTURE SETUP (once, same rid):
#   docker exec -i -e SMOKE_RUN_ID=ux6chk kuloko-api python - < tests/wpux6_setup.py
#
# A COLD FAILURE IS USUALLY A MISSING FIXTURE, NOT A REGRESSION: the
# acceptance suite's Part 1 teardown sweeps every zz-smoke-* account. Re-seed
# before running, and never run this concurrently with the suite.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UI="$REPO/ui"

RID="${RID:-ux6chk}"
PW="compartment-smoke-password-55"
ALBA="zz-smoke-ux6-alba-$RID"
CASSIE="zz-smoke-ux6-cassie-$RID"
AUDITOR="zz-smoke-ux6-audit-$RID"

FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }

login_jar() { local jar; jar="$(mktemp)"
  curl -sk -c "$jar" -o /dev/null -X POST "$GATE/api/auth/login" \
    -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
    -d "{\"username\":\"$1\",\"password\":\"$PW\"}"; echo "$jar"; }

# has_key <jar> <top-level key> -> "yes"/"no"
has_key() { curl -sk -b "$1" "$GATE/api/dashboard/summary" \
  | python3 -c 'import json,sys; print("yes" if sys.argv[1] in json.load(sys.stdin) else "no")' "$2"; }

hdr "0. Fixtures are attached (non-vacuity)"
for u in "$ALBA" "$CASSIE" "$AUDITOR"; do
  n="$(docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc \
    "SELECT count(*) FROM users WHERE username='$u' AND is_active" 2>/dev/null)"
  [ "$n" = "1" ] && ok "fixture present: $u" \
    || { bad "fixture MISSING: $u — re-seed with tests/wpux6_setup.py"; }
done
[ "$FAIL" -gt 0 ] && { printf '\n\033[31mAborting: fixtures absent.\033[0m Re-seed and re-run.\n'; exit 1; }

J_ALBA="$(login_jar "$ALBA")"; J_CASSIE="$(login_jar "$CASSIE")"; J_AUD="$(login_jar "$AUDITOR")"

hdr "1. delta — the endpoint answers at all (positive control FIRST)"
# Without this, every "section absent" assertion below could pass because the
# endpoint 404s or the login failed. This is the guard against a vacuous run.
code="$(curl -sk -o /dev/null -w '%{http_code}' -b "$J_AUD" "$GATE/api/dashboard/summary")"
[ "$code" = "200" ] && ok "GET /api/dashboard/summary -> 200 for an entitled caller" \
  || bad "GET /api/dashboard/summary -> $code (expected 200) — everything below is vacuous"
[ "$(has_key "$J_AUD" window_days)" = "yes" ] \
  && ok "the response carries window_days (the measurement window is stated)" \
  || bad "window_days missing"

hdr "2. delta — a section is ABSENT for a caller without its slug, never zero"
# Each negative is paired with the positive that proves the section exists.
for spec in "queries:audit.view:AUD:ALBA" "authz_denied:audit.view:AUD:ALBA" \
            "access:groups.manage:AUD:ALBA" "agents:agent.run:CASSIE:ALBA"; do
  key="${spec%%:*}"; rest="${spec#*:}"; slug="${rest%%:*}"; rest="${rest#*:}"
  pos="${rest%%:*}"; neg="${rest##*:}"
  eval "pj=\$J_$pos"; eval "nj=\$J_$neg"
  [ "$(has_key "$pj" "$key")" = "yes" ] \
    && ok "POSITIVE: '$key' present for the holder of $slug" \
    || bad "POSITIVE FAILED: '$key' absent for a holder of $slug — the negative below proves nothing"
  [ "$(has_key "$nj" "$key")" = "no" ] \
    && ok "NEGATIVE: '$key' absent for a caller without $slug" \
    || bad "LEAK: '$key' present for a caller without $slug"
done

hdr "3. delta — Alba receives NOTHING but the window"
keys="$(curl -sk -b "$J_ALBA" "$GATE/api/dashboard/summary" \
  | python3 -c 'import json,sys; print(",".join(sorted(json.load(sys.stdin))))')"
[ "$keys" = "window_days" ] \
  && ok "Alba's payload is exactly {window_days} (got: $keys)" \
  || bad "Alba's payload carries more than the window: $keys"

hdr "4. The corpus comes from the REGISTER's guarded totals"
reg="$(curl -sk -b "$J_AUD" "$GATE/api/documents?limit=1")"
echo "$reg" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert "vector_total" in d' 2>/dev/null \
  && ok "register exposes vector_total (added additively by this WP)" \
  || bad "register has no vector_total — the chunks tile has no honest source"
echo "$reg" | python3 -c '
import json, sys
d = json.load(sys.stdin)
t, v, c = d["total"], d["vector_total"], d["clearance"]["code"]
assert isinstance(t, int) and isinstance(v, int)
print("    register reports total=%d vector_total=%d at %s" % (t, v, c))
' && ok "register totals are integers computed at request time" \
  || bad "register totals malformed"
note "these are the CALLER'S counts, not the corpus: the guards run before them"

# The dashboard endpoint must never learn to count documents itself.
if grep -qEi 'FROM[[:space:]]+(ingest_files|ingest_file_chunks|document_classifications)' \
     "$REPO/backend/kuloko_api/routers/dashboard.py"; then
  bad "dashboard.py counts documents directly — that is a count oracle"
else
  ok "dashboard.py never queries ingest_files / chunks / classifications"
fi

hdr "5. beta — the focus ring exists and is APPLIED (UX2 severity-4)"
TOK="$UI/src/styles/kuloko-tokens.css"
grep -q -- '--k-focus-ring:' "$TOK" && ok "focus-ring token is defined" || bad "no focus-ring token"
grep -q 'focus-visible' "$TOK" && ok ":focus-visible rule is present" || bad "token defined but never applied"
grep -q 'forced-colors: active' "$TOK" \
  && ok "forced-colors fallback present (box-shadow is dropped there)" \
  || bad "no forced-colors fallback — the ring vanishes in High Contrast"
n="$(grep -c 'focus' "$UI/src/app/globals.css")"
note "globals.css still has $n focus rules of its own (was 0; the token file is the source)"

hdr "6. gamma — the primitives are SINGULAR"
for p in KCard KFormRow KConfirmDialog StandingBanner; do
  n="$(grep -rl "export function $p\b" "$UI/src/components" | wc -l)"
  [ "$n" = "1" ] && ok "exactly one $p" || bad "$n definitions of $p (expected 1)"
done
if grep -q 'window.confirm' "$UI/src/components/dashboard/ApplianceDashboard.tsx" 2>/dev/null; then
  bad "the reference screen uses window.confirm"
else
  ok "the reference screen adds no window.confirm"
fi

hdr "7. No new dependencies, and no external references"
if git -C "$REPO" diff --quiet HEAD -- ui/package.json ui/pnpm-lock.yaml; then
  ok "ui/package.json and lockfile are unchanged"
else
  bad "dependency manifest changed — the appliance is air-gap-capable"
fi
if grep -rEq 'https?://|@import[[:space:]]+url\(' \
     "$TOK" "$UI/src/styles/kuloko-primitives.css"; then
  bad "an external URL appears in the baseline stylesheets"
else
  ok "no CDN, hosted font or external @import in the baseline"
fi

hdr "8. zeta + eta + gamma — the vitest suites"
( cd "$UI" && npx vitest run src/__tests__/deliberate-by-design.test.ts \
                            src/__tests__/ux6-design-baseline.test.tsx 2>&1 | tail -6 )
if ( cd "$UI" && npx vitest run src/__tests__/deliberate-by-design.test.ts \
                                src/__tests__/ux6-design-baseline.test.tsx >/dev/null 2>&1 ); then
  ok "the eight deliberate-by-design items and the UX6 baseline suites pass"
else
  bad "a UX6 suite failed — see the tail above"
fi

hdr "9. Non-regression: the checkpoints this WP must not break"
note "UX5's banner was RETOKENED in place; admin-floor-ui.test.tsx must pass unmodified"
if ( cd "$UI" && npx vitest run src/__tests__/admin-floor-ui.test.tsx >/dev/null 2>&1 ); then
  ok "WP-UX5 admin-floor UI suite passes unmodified"
else
  bad "WP-UX5 admin-floor UI suite FAILED — the banner retokening broke it"
fi

rm -f "$J_ALBA" "$J_CASSIE" "$J_AUD"

printf '\n============================================================\n'
if [ "$FAIL" -eq 0 ]; then
  printf '\033[32mWP-UX6 CHECKPOINT GREEN\033[0m — scripted portion.\n'
  printf 'The PRIMARY gate is the hand check: density and legibility are\n'
  printf 'pixel judgements no assertion here captures.\n'
else
  printf '\033[31mWP-UX6 CHECKPOINT: %d FAILURE(S)\033[0m\n' "$FAIL"
fi
printf '============================================================\n'
exit $((FAIL > 0))
