#!/usr/bin/env bash
# =============================================================================
# Kuloko Phase 0 — ACCEPTANCE SUITE (the Phase 1 regression gate).
#
# One command, mode-aware (alongside :8443 or serve :443, read from
# compose/.mode.state):
#
#   tests/acceptance_phase0.sh
#
# Part 1 runs the full cumulative smoke suite (every WP0-WP6 exit test,
# ephemeral zz-smoke-* accounts swept at the end).
# Part 2 adds the WP7 hardening assertions: security headers, CSRF guard,
# session-cookie flags, TLS floor.
# =============================================================================
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_DIR="$REPO/compose"

export SMOKE_RUN_ID="${SMOKE_RUN_ID:-acc$$}"

PLACEMENT="$(sed -n 's/^PLACEMENT=//p' "$COMPOSE_DIR/.mode.state" 2>/dev/null | head -1)"
PLACEMENT="${PLACEMENT:-clean}"
if [ "$PLACEMENT" = "alongside" ]; then GPORT=8443; else GPORT=443; fi
GATE="https://query.rag.local:$GPORT"

echo "════════ Part 1/2: cumulative WP0-WP6 exit tests ════════"
"$REPO/tests/smoke_phase0.sh"

echo ""
echo "════════ Part 2/2: WP7 hardening ════════"
PASS=0; FAIL=0
ok()    { echo "  PASS  $1"; PASS=$((PASS+1)); }
fail()  { echo "  FAIL  $1"; FAIL=$((FAIL+1)); }
check() { local desc="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$desc"; else fail "$desc"; fi; }

HDRS=$(curl -skI "$GATE/login")
for h in "strict-transport-security" "x-content-type-options: nosniff" \
         "x-frame-options: SAMEORIGIN" "referrer-policy: no-referrer" \
         "permissions-policy"; do
  check "security header: ${h%%:*}" bash -c "grep -qi '$h' <<<'$HDRS'"
done
check "Server header suppressed" bash -c "! grep -qi '^server:' <<<'$HDRS'"

check "CSRF guard: state-changing /api call WITHOUT header → 403" \
  bash -c "[ \"\$(curl -sk -o /dev/null -w '%{http_code}' -X POST $GATE/api/auth/login -H 'Content-Type: application/json' -d '{\"username\":\"x\",\"password\":\"yyyyyyyyyyyy\"}')\" = 403 ]"
# 401 = bad credentials, 429 = the auth rate limiter — BOTH live behind the
# CSRF gate, so either proves the header passed through (429 appears when
# the suite runs many times in a day and the probe username accumulates
# lockout strikes).
check "CSRF guard: same call WITH header passes through to auth (401/429)" \
  bash -c "CODE=\$(curl -sk -o /dev/null -w '%{http_code}' -X POST $GATE/api/auth/login -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d '{\"username\":\"x\",\"password\":\"yyyyyyyyyyyy\"}'); [ \"\$CODE\" = 401 -o \"\$CODE\" = 429 ]"

# Session cookie flags: create an ephemeral account, log in, inspect Set-Cookie.
docker exec -i -e SMOKE_RUN_ID kuloko-api python - < "$REPO/tests/wp5_gateway_setup.py" >/dev/null
SETCOOKIE=$(curl -sk -D- -o /dev/null -X POST "$GATE/api/auth/login" \
  -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
  -d "{\"username\":\"zz-smoke-gate-$SMOKE_RUN_ID\",\"password\":\"gateway-smoke-password-55\"}" \
  | grep -i '^set-cookie: kuloko_session')
for attr in HttpOnly Secure "SameSite=strict"; do
  check "session cookie flag: $attr" bash -c "grep -qi '$attr' <<<'$SETCOOKIE'"
done
docker exec -i kuloko-api python - < "$REPO/tests/wp_teardown.py" >/dev/null

check "TLS floor: TLS 1.1 rejected" \
  bash -c "! curl -sk --tls-max 1.1 -o /dev/null $GATE/ 2>/dev/null"
check "TLS 1.2 accepted" \
  bash -c "curl -sk --tlsv1.2 --tls-max 1.2 -o /dev/null $GATE/login"

# Boot-path scripts must be executable — on the FILESYSTEM (systemd ExecStart
# fails with 203/EXEC otherwise) and in the GIT INDEX (a fresh clone onto
# production hardware gets the index mode; the WSL dev box masked this once).
for s in compose/boot-serve.sh compose/deploy.sh compose/mode.sh \
         compose/teardown.sh tests/smoke_phase0.sh tests/acceptance_phase0.sh; do
  check "exec bit (filesystem): $s" test -x "$REPO/$s"
  check "exec bit (git index):  $s" \
    bash -c "git -C '$REPO' ls-files -s -- '$s' | grep -q '^100755 '"
done
check "boot banner advertises no default credentials" \
  bash -c "! grep -q 'admin / (ADMIN_SEED_PASSWORD' '$COMPOSE_DIR/deploy.sh'"

echo ""
echo "== WP7 hardening: $PASS passed, $FAIL failed =="
echo ""
if [ "$FAIL" -eq 0 ]; then
  echo "ACCEPTANCE SUITE GREEN (placement: $PLACEMENT, gate: $GATE)"
else
  echo "ACCEPTANCE SUITE FAILED"
fi
[ "$FAIL" -eq 0 ]
