#!/usr/bin/env bash
# =============================================================================
# Kuloko Phase 0 — cumulative smoke test.
#
# Every work package APPENDS its exit tests to this script (above the summary
# block) and re-runs all earlier ones. A WP is not done until the whole script
# passes AND the WP0 baseline query (tests/baseline.md) still succeeds.
#
# Run: tests/smoke_phase0.sh   (mode-aware: alongside :8443 or serve :443)
# =============================================================================
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_DIR="$REPO/compose"

# Run-scoped ephemeral test accounts (zz-smoke-<id>-*), swept by wp_teardown.
SMOKE_RUN_ID="${SMOKE_RUN_ID:-$$}"
export SMOKE_RUN_ID

# Mode-aware: alongside (:8443, bake-off) vs clean/serve (:443, post-WP7).
PLACEMENT="$(sed -n 's/^PLACEMENT=//p' "$COMPOSE_DIR/.mode.state" 2>/dev/null | head -1)"
PLACEMENT="${PLACEMENT:-clean}"
if [ "$PLACEMENT" = "alongside" ]; then
  GPORT=8443
  COMPOSE_FILES=(-f "$COMPOSE_DIR/docker-compose.yml" -f "$COMPOSE_DIR/docker-compose.alongside.yml")
else
  GPORT=443
  COMPOSE_FILES=(-f "$COMPOSE_DIR/docker-compose.yml")
fi
GATE="https://query.rag.local:$GPORT"
echo "== placement: $PLACEMENT  gate: $GATE  run-id: $SMOKE_RUN_ID =="

PASS=0; FAIL=0
ok()    { echo "  PASS  $1"; PASS=$((PASS+1)); }
fail()  { echo "  FAIL  $1"; FAIL=$((FAIL+1)); }
check() { local desc="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$desc"; else fail "$desc"; fi; }
running() { test "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true"; }
healthy() { test "$(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null)" = "healthy"; }

# ── WP0: baseline stack health (Mike's 11 containers, untouched) ─────────────
echo "== WP0: baseline stack health =="
for c in kuloko-caddy kuloko-qdrant kuloko-static-files; do
  check "$c running" running "$c"
done
for c in kuloko-postgres kuloko-ollama kuloko-docling kuloko-docling-cpu \
         kuloko-sparse-embed kuloko-pre-ingest kuloko-node-red kuloko-rag-ui; do
  check "$c healthy" healthy "$c"
done

# ── WP0: baseline fixtures are suite-owned (Bucket B2) ───────────────────────
# The baseline query and the legacy-download checks depend on two documents
# an operator purge once removed (2026-07-11), stranding the whole suite.
# The suite now provisions them itself: if a fixture's vectors are missing
# from rag-docs, the pristine copy in tests/fixtures/ is dropped into
# pending/ WITHOUT a classification sidecar — the flow's legacy placement —
# and indexed before anything that depends on it runs. Normally a no-op.
rag_docs_count() { # <source-filename> -> vector count in rag-docs
  docker exec kuloko-api python -c "
import json, urllib.request
body = json.dumps({'filter': {'must': [{'key': 'source', 'match': {'value': '$1'}}]}, 'limit': 100}).encode()
req = urllib.request.Request('http://qdrant:6333/collections/rag-docs/points/scroll',
    data=body, headers={'Content-Type': 'application/json'})
print(len(json.loads(urllib.request.urlopen(req, timeout=15).read())['result']['points']))" 2>/dev/null || echo 0
}
provision_fixture() { # <filename> — ensure vectors exist in rag-docs
  local n; n=$(rag_docs_count "$1")
  if [ "$n" -gt 0 ]; then ok "baseline fixture present: $1 ($n chunks)"; return; fi
  echo "  ...provisioning missing baseline fixture: $1"
  docker cp "$REPO/tests/fixtures/$1" "kuloko-node-red:/mnt/data/shared/rag-files/pending/$1"
  for i in $(seq 1 90); do n=$(rag_docs_count "$1"); [ "$n" -gt 0 ] && break; sleep 5; done
  check "baseline fixture provisioned and indexed: $1 ($n chunks)" test "$n" -gt 0
}
echo "== WP0: baseline fixtures (suite-owned, tests/fixtures/) =="
provision_fixture "dlw_152026.pdf"
provision_fixture "Counterpart Inc Incorporation.pdf"

# ── WP0: baseline end-to-end query (embed → Qdrant hybrid → generate) ────────
# Since WP5 the direct :8443/query door is closed BY DESIGN; the baseline
# check proves Mike's pipeline still works unchanged by calling Node-RED on
# the internal network. The same question re-runs through the authenticated
# gateway in the WP5 section below.
echo "== WP0: baseline query (tests/baseline.md, internal pipeline) =="
if docker exec kuloko-api python -c "
import json, urllib.request
req = urllib.request.Request('http://node-red:1880/query',
    data=json.dumps({'query': 'What firm signed the T2 tax engagement letter and who was it addressed to?'}).encode(),
    headers={'Content-Type': 'application/json'})
d = json.loads(urllib.request.urlopen(req, timeout=120).read())
assert d.get('answer') and 'BDO' in d['answer'], 'answer missing or ungrounded'
assert d.get('sources'), 'no sources cited'
" >/dev/null 2>&1; then
  ok "grounded cited answer from Node-RED (internal, pipeline unchanged)"
else
  fail "grounded cited answer from Node-RED (internal, pipeline unchanged)"
fi

# Sweep stale ephemeral accounts from crashed prior runs (no-op normally).
docker exec -i kuloko-api python - < "$REPO/tests/wp_teardown.py" >/dev/null 2>&1 || true

# ── WP1: control-plane data services (kuloko-db, redis, minio) ───────────────
echo "== WP1: data services =="
for c in kuloko-db kuloko-redis kuloko-minio; do
  check "$c healthy" healthy "$c"
done

# Floor, not exact: later WPs add containers; the latest WP owns the exact count.
RUNNING_COUNT=$(docker ps --filter label=com.docker.compose.project=kuloko --format '{{.Names}}' | wc -l)
check "at least 14 running containers (11 baseline + 3 data services)" test "$RUNNING_COUNT" -ge 14

# In-network round-trips. Credentials come from compose/.env (mode 600) and are
# passed via env only — never echoed to output.
set -a; . "$COMPOSE_DIR/.env"; set +a
check "pg_isready on DB kuloko" \
  docker exec kuloko-db pg_isready -U kuloko_admin -d kuloko
check "app role kuloko_api can log in (non-superuser)" \
  bash -c 'docker exec -e PGPASSWORD="$KULOKO_PG_APP_PASSWORD" kuloko-db \
    psql -U kuloko_api -d kuloko -tAc "SELECT 1" | grep -qx 1'
check "kuloko_api is NOT superuser" \
  bash -c 'docker exec kuloko-db psql -U kuloko_admin -d kuloko -tAc \
    "SELECT rolsuper FROM pg_roles WHERE rolname='\''kuloko_api'\''" | grep -qx f'
check "redis authenticated PING" \
  bash -c 'docker exec -e REDISCLI_AUTH="$KULOKO_REDIS_PASSWORD" kuloko-redis \
    redis-cli ping | grep -q PONG'
check "redis refuses unauthenticated PING" \
  bash -c 'docker exec kuloko-redis redis-cli ping 2>&1 | grep -qi noauth'
check "minio mc ls shows the 4 buckets" \
  bash -c 'docker exec -e MC_HOST_kuloko="http://${KULOKO_MINIO_ROOT_USER}:${KULOKO_MINIO_ROOT_PASSWORD}@127.0.0.1:9000" \
    kuloko-minio mc ls kuloko | grep -c "reports/\|exports/\|uploads/\|system/" | grep -qx 4'

# No new LAN exposure: only Caddy publishes host ports; 5432/6379/9000 closed.
PUBLISHERS=$(docker ps --format '{{.Names}}\t{{.Ports}}' | grep -- '->' | grep -cv '^kuloko-caddy' || true)
check "only caddy publishes host ports" test "$PUBLISHERS" -eq 0
check "no pg/redis/minio listeners on host" \
  bash -c '! ss -ltn | grep -E ":(5432|6379|9000) "'

# ── WP2: kuloko-api skeleton + schema ────────────────────────────────────────
echo "== WP2: kuloko-api skeleton + schema =="
check "kuloko-api healthy" healthy kuloko-api

RUNNING_COUNT=$(docker ps --filter label=com.docker.compose.project=kuloko --format '{{.Names}}' | wc -l)
check "16 running containers (14 + kuloko-api + reranker)" test "$RUNNING_COUNT" -eq 16

check "/healthz green (postgres+redis) from inside the network" \
  bash -c "docker exec kuloko-api python -c \"
import urllib.request, json, sys
d = json.load(urllib.request.urlopen('http://127.0.0.1:8000/healthz'))
sys.exit(0 if d['status']=='ok' and d['postgres'] and d['redis'] else 1)\""

# RELEASING.md §2: readable with no session, and nothing but the two fields.
check "/api/version answers without a session: exactly {version, api_level}" \
  bash -c "docker exec kuloko-api python -c \"
import urllib.request, json, sys
from kuloko_api import __version__
from kuloko_api.build_info import API_LEVEL
d = json.load(urllib.request.urlopen('http://127.0.0.1:8000/api/version'))
sys.exit(0 if d == {'version': __version__, 'api_level': API_LEVEL} else 1)\""

check "alembic upgrade head idempotent (re-run is a clean no-op)" \
  docker compose -p kuloko "${COMPOSE_FILES[@]}" run --rm kuloko-api-migrate

q() { docker exec kuloko-db psql -U kuloko_admin -d kuloko -tAc "$1"; }
export -f q
# Expected slug count comes from kuloko_api.seeds — the declared single source
# of truth — so later phases that legitimately add slugs (e.g. WP1a-1's
# classification.downgrade, mandated by phase1-decisions.md D3) don't need a
# magic-number edit here.
NSLUGS=$(docker exec kuloko-api python -c "from kuloko_api.seeds import PERMISSIONS; print(len(PERMISSIONS))")
export NSLUGS
check "permission slugs seeded match kuloko_api.seeds ($NSLUGS)" \
  bash -c '[ "$(q "SELECT count(*) FROM permissions")" = "$NSLUGS" ]'
# Same single-source-of-truth rule for the admin_only subset (WP1a-4 added
# models.manage; count now derives from seeds like the total above).
NADMIN=$(docker exec kuloko-api python -c "from kuloko_api.seeds import PERMISSIONS; print(sum(1 for _s,_d,a in PERMISSIONS if a))")
export NADMIN
check "admin-only slugs match kuloko_api.seeds ($NADMIN)" \
  bash -c '[ "$(q "SELECT count(*) FROM permissions WHERE admin_only")" = "$NADMIN" ]'
check "system groups All Users + Administrators" \
  bash -c '[ "$(q "SELECT count(*) FROM groups WHERE is_system")" = 2 ]'
# WP-AC5a: changed on purpose — Administrators holds every slug EXCEPT
# cases.custodian (AC0 Q-5, separation of duties); old: = $NSLUGS.
check "Administrators granted every slug but cases.custodian" \
  bash -c '[ "$(q "SELECT count(*) FROM group_permissions gp JOIN groups g ON g.id=gp.group_id WHERE g.name='\''Administrators'\'' AND gp.permission_slug <> '\''cases.custodian'\''")" = "$((NSLUGS - 1))" ] && [ "$(q "SELECT count(*) FROM group_permissions gp JOIN groups g ON g.id=gp.group_id WHERE g.name='\''Administrators'\'' AND gp.permission_slug = '\''cases.custodian'\''")" = 0 ]'
check "4 classification stubs seeded" \
  bash -c '[ "$(q "SELECT count(*) FROM classifications")" = 4 ]'
check "audit() wrote app.start rows (live app, as kuloko_api)" \
  bash -c '[ "$(q "SELECT count(*) FROM audit_log WHERE action='\''app.start'\''")" -ge 1 ]'

# Append-only is a DB-layer guarantee, not app politeness.
check "kuloko_api DENIED UPDATE on audit_log" \
  bash -c 'docker exec -e PGPASSWORD="$KULOKO_PG_APP_PASSWORD" kuloko-db \
    psql -U kuloko_api -d kuloko -c "UPDATE audit_log SET success=false" 2>&1 | grep -q "permission denied"'
check "kuloko_api DENIED DELETE on audit_log" \
  bash -c 'docker exec -e PGPASSWORD="$KULOKO_PG_APP_PASSWORD" kuloko-db \
    psql -U kuloko_api -d kuloko -c "DELETE FROM audit_log" 2>&1 | grep -q "permission denied"'

check "OpenAPI docs disabled outside dev (/docs 404)" \
  bash -c "docker exec kuloko-api python -c \"
import urllib.request, urllib.error, sys
try:
    urllib.request.urlopen('http://127.0.0.1:8000/docs'); sys.exit(1)
except urllib.error.HTTPError as e:
    sys.exit(0 if e.code == 404 else 1)\""

# ── WP3: auth, TOTP, sessions, bootstrap ─────────────────────────────────────
echo "== WP3: auth, TOTP, sessions, bootstrap =="
# Full scripted flow (bad password/401+audit, lockout/429+audit, login/cookie,
# logout revocation, TOTP enrol+challenge, must_change_password) runs INSIDE
# the container against the real HTTP surface: tests/wp3_auth.py.
if docker exec -i -e SMOKE_RUN_ID kuloko-api python - < "$REPO/tests/wp3_auth.py" > /tmp/wp3_auth.out 2>&1; then
  ok "wp3_auth.py driver: all scripted auth checks passed"
else
  fail "wp3_auth.py driver (see /tmp/wp3_auth.out)"
  tail -30 /tmp/wp3_auth.out
fi

# Bootstrap CLI: refuses when an administrator exists (no default credentials;
# first-admin-only). Temporarily promote an ephemeral test user, expect REFUSED,
# then restore. The success path was validated against a scratch DB in WP3.
docker exec kuloko-db psql -U kuloko_admin -d kuloko -qc \
  "INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u WHERE g.name='Administrators' AND u.username='zz-smoke-auth-$SMOKE_RUN_ID' ON CONFLICT DO NOTHING"
# (bootstrap exits 2 by design here; capture first — pipefail would otherwise
# sink the pipeline even when grep matches)
BOOT_OUT=$(docker compose -p kuloko "${COMPOSE_FILES[@]}" \
     run --rm kuloko-api python -m kuloko_api.bootstrap 2>&1 || true)
if grep -q REFUSED <<<"$BOOT_OUT"; then
  ok "bootstrap CLI refuses when an administrator exists"
else
  fail "bootstrap CLI refuses when an administrator exists"
fi
docker exec kuloko-db psql -U kuloko_admin -d kuloko -qc \
  "DELETE FROM group_members WHERE user_id=(SELECT id FROM users WHERE username='zz-smoke-auth-$SMOKE_RUN_ID') AND group_id=(SELECT id FROM groups WHERE name='Administrators')"

check "TOTP secrets stored encrypted (no plaintext base32 in users table)" \
  bash -c '! q "SELECT totp_secret FROM users WHERE totp_secret IS NOT NULL" | grep -qE "^[A-Z2-7]{32}$"'

# ── WP4: RBAC + admin CRUD ───────────────────────────────────────────────────
echo "== WP4: RBAC + admin CRUD =="
# Full scripted flow (403+authz.denied, effective-permission union + cache
# invalidation, users/groups CRUD, admin_only rule, system-group protections,
# deactivation kills live session, audit API filters): tests/wp4_rbac.py.
if docker exec -i -e SMOKE_RUN_ID kuloko-api python - < "$REPO/tests/wp4_rbac.py" > /tmp/wp4_rbac.out 2>&1; then
  ok "wp4_rbac.py driver: all scripted RBAC checks passed"
else
  fail "wp4_rbac.py driver (see /tmp/wp4_rbac.out)"
  tail -30 /tmp/wp4_rbac.out
fi

# ── WP5: gateway enforcement + side doors closed ─────────────────────────────
echo "== WP5: gateway enforcement =="
docker exec -i -e SMOKE_RUN_ID kuloko-api python - < "$REPO/tests/wp5_gateway_setup.py" >/dev/null

check "unauthenticated POST /api/query → 401" \
  bash -c "[ \"\$(curl -sk -H X-Kuloko-CSRF:1 -o /dev/null -w '%{http_code}' -X POST $GATE/api/query -H 'Content-Type: application/json' -d '{\"query\":\"x\"}')\" = 401 ]"

DENIED_BEFORE=$(q "SELECT count(*) FROM audit_log WHERE action='authz.denied' AND detail->>'required'='query.run'")
RTOK=$(curl -sk -H X-Kuloko-CSRF:1 -D- -X POST $GATE/api/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"zz-smoke-noperm-'$SMOKE_RUN_ID'","password":"gateway-smoke-password-55"}' -o /dev/null | grep -oP 'kuloko_session=\K[^;]+' || true)
check "user without query.run → 403" \
  bash -c "[ \"\$(curl -sk -H X-Kuloko-CSRF:1 -o /dev/null -w '%{http_code}' -X POST $GATE/api/query -H 'Content-Type: application/json' -H 'Cookie: kuloko_session=$RTOK' -d '{\"query\":\"x\"}')\" = 403 ]"
check "… plus an authz.denied audit row" \
  bash -c "[ \"\$(q \"SELECT count(*) FROM audit_log WHERE action='authz.denied' AND detail->>'required'='query.run'\")\" -gt $DENIED_BEFORE ]"

GTOK=$(curl -sk -H X-Kuloko-CSRF:1 -D- -X POST $GATE/api/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"zz-smoke-gate-'$SMOKE_RUN_ID'","password":"gateway-smoke-password-55"}' -o /dev/null | grep -oP 'kuloko_session=\K[^;]+' || true)
GRESP=$(curl -sk -H X-Kuloko-CSRF:1 --max-time 120 -X POST $GATE/api/query -H 'Content-Type: application/json' \
  -H "Cookie: kuloko_session=$GTOK" \
  -d '{"query":"What firm signed the T2 tax engagement letter and who was it addressed to?"}') || GRESP=""
if printf '%s' "$GRESP" | python3 -c '
import json,sys
d = json.load(sys.stdin)
assert d.get("answer") and "BDO" in d["answer"] and d.get("sources")
' >/dev/null 2>&1; then
  ok "baseline query through the gateway → grounded cited answer (matches WP0)"
else
  fail "baseline query through the gateway"
  printf '  response was: %.300s\n' "$GRESP"
fi
check "query.run audit row carries question_hash + latency_ms" \
  bash -c '[ "$(q "SELECT count(*) FROM audit_log WHERE action='\''query.run'\'' AND detail ? '\''question_hash'\'' AND detail ? '\''latency_ms'\''")" -ge 1 ]'

# Long enough to clear the flow's thin-text floors (80-char OCR-retry trigger,
# 200-char fast-path minimum): an under-sized txt enters an OCR retry it can
# never satisfy and cycles in pending/ forever (see open-architecture OAQ-3).
printf 'Kuloko gateway smoke marker document. The gateway smoke phrase is kumquat-lighthouse-42. This document exists so the acceptance suite can prove an authenticated upload passes the gateway, is audited with its checksum, and flows into the ingestion pipeline without touching any real data source.\n' > /tmp/smoke-gateway-upload.txt
UP_SHA=$(sha256sum /tmp/smoke-gateway-upload.txt | cut -d' ' -f1)
# WP-AC2 (brief §6 "Existing gates", A-13): MECHANICAL ONLY. The upload is
# stored under a minted identity <stem>__<12 hex>.<ext>, returned as the
# response's `filename`; the response is kept and UP_ID read from it, and the
# teardown below (accounting row, purge, mapping, purged/ file) addresses the
# identity. No assertion changed.
UP_RESP=/tmp/smoke-gateway-upload.resp
check "upload through gateway → 200" \
  bash -c "curl -sk -H X-Kuloko-CSRF:1 -X POST $GATE/api/ingest/upload -H 'Cookie: kuloko_session=$GTOK' -F 'file=@/tmp/smoke-gateway-upload.txt' | tee $UP_RESP | grep -q '\"ok\":true'"
UP_ID=$(grep -o '"filename":"[^"]*"' "$UP_RESP" 2>/dev/null | head -1 | cut -d'"' -f4 || true)
UP_ID="${UP_ID:-smoke-gateway-upload.txt}"; export UP_ID
check "ingest.upload audit row has matching sha256" \
  bash -c "[ \"\$(q \"SELECT count(*) FROM audit_log WHERE action='ingest.upload' AND detail->>'sha256'='$UP_SHA'\")\" -ge 1 ]"

# Side doors: every non-app host and the old direct pipeline routes → 404.
for h in qdrant ollama docling nodered files; do
  check "side door closed: $h.rag.local:$GPORT → 404" \
    bash -c "[ \"\$(curl -sk -H X-Kuloko-CSRF:1 -o /dev/null -w '%{http_code}' https://$h.rag.local:$GPORT/)\" = 404 ]"
done
check "direct /query route removed (404)" \
  bash -c "[ \"\$(curl -sk -H X-Kuloko-CSRF:1 -o /dev/null -w '%{http_code}' -X POST $GATE/query -d '{}')\" = 404 ]"
check "direct /upload route removed (404)" \
  bash -c "[ \"\$(curl -sk -H X-Kuloko-CSRF:1 -o /dev/null -w '%{http_code}' -X POST $GATE/upload)\" = 404 ]"
check "pipeline ports unreachable from host (6333/11434/5001/8090/1880)" \
  bash -c 'for p in 6333 11434 5001 8090 1880; do timeout 2 bash -c "echo > /dev/tcp/127.0.0.1/$p" 2>/dev/null && exit 1; done; exit 0'

# ── WP6: UI login + admin screens + authenticated downloads + SQLite off ────
echo "== WP6: UI + downloads + SQLite retirement =="

check "rag-ui has NO open SQLite handles (retired)" \
  bash -c '[ "$(docker exec kuloko-rag-ui sh -c "for p in /proc/[0-9]*/fd/*; do readlink \$p 2>/dev/null; done | grep -ci sqlite")" = 0 ]'

check "login page served at :8443/login" \
  bash -c "curl -sk -H X-Kuloko-CSRF:1 $GATE/login | grep -q 'Sign in'"

GTOK6=$(curl -sk -H X-Kuloko-CSRF:1 -D- -X POST $GATE/api/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"zz-smoke-gate-'$SMOKE_RUN_ID'","password":"gateway-smoke-password-55"}' -o /dev/null | grep -oP 'kuloko_session=\K[^;]+' || true)

for page in / /documents /admin/users /admin/groups /admin/audit /profile; do
  check "page $page renders (200)" \
    bash -c "[ \"\$(curl -sk -H X-Kuloko-CSRF:1 -o /dev/null -w '%{http_code}' -H 'Cookie: kuloko_session=$GTOK6' $GATE$page)\" = 200 ]"
done
check "parked Phase-1 page (/dashboard/usage) redirects home" \
  bash -c "curl -sk -H X-Kuloko-CSRF:1 -o /dev/null -w '%{http_code}' -H 'Cookie: kuloko_session=$GTOK6' $GATE/dashboard/usage | grep -qE '30[78]'"
check "unauthenticated page hit redirects to /login" \
  bash -c "curl -sk -H X-Kuloko-CSRF:1 -D- -o /dev/null $GATE/documents | grep -qi 'location: .*/login'"

# Conversations + preferences round-trip through the gateway (Postgres-backed)
check "conversation create/append/list/delete round-trip" \
  bash -c "
    CID=\$(curl -sk -H X-Kuloko-CSRF:1 -H 'Cookie: kuloko_session=$GTOK6' -X POST $GATE/api/conversations -H 'Content-Type: application/json' -d '{\"title\":\"smoke wp6\"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)[\"id\"])') &&
    curl -sk -H X-Kuloko-CSRF:1 -H 'Cookie: kuloko_session=$GTOK6' -X POST $GATE/api/conversations/\$CID/messages -H 'Content-Type: application/json' -d '{\"role\":\"user\",\"content\":\"hi\",\"metadata\":{\"k\":1}}' -o /dev/null &&
    curl -sk -H X-Kuloko-CSRF:1 -H 'Cookie: kuloko_session=$GTOK6' \"$GATE/api/conversations?include_messages=true\" | grep -q '\"k\": *1' &&
    curl -sk -H X-Kuloko-CSRF:1 -H 'Cookie: kuloko_session=$GTOK6' -X DELETE $GATE/api/conversations/\$CID -o /dev/null"
check "preferences round-trip (prefs JSONB)" \
  bash -c "curl -sk -H X-Kuloko-CSRF:1 -H 'Cookie: kuloko_session=$GTOK6' -X PUT $GATE/api/preferences -H 'Content-Type: application/json' -d '{\"prefs\":{\"themeColor\":\"slate\"}}' -o /dev/null &&
    curl -sk -H X-Kuloko-CSRF:1 -H 'Cookie: kuloko_session=$GTOK6' $GATE/api/preferences | grep -q themeColor"

# Authenticated document download (replaces files.rag.local)
check "document download with source.view → 200 PDF" \
  bash -c "curl -sk -H X-Kuloko-CSRF:1 -H 'Cookie: kuloko_session=$GTOK6' -o /dev/null -w '%{http_code} %{content_type}' $GATE/api/documents/dlw_152026.pdf | grep -q '200 application/pdf'"
check "document download unauthenticated → 401" \
  bash -c "[ \"\$(curl -sk -H X-Kuloko-CSRF:1 -o /dev/null -w '%{http_code}' $GATE/api/documents/dlw_152026.pdf)\" = 401 ]"
check "document.download audited" \
  bash -c '[ "$(q "SELECT count(*) FROM audit_log WHERE action='\''document.download'\''")" -ge 1 ]'

# Ingestion callback relay: Node-RED → rag-ui (HMAC) → kuloko-api → Postgres
check "callback relay lands in control-plane ingestion_events" \
  bash -c "docker exec kuloko-api python -c \"
import hashlib, hmac, json, os, urllib.request
secret = os.environ['KULOKO_INGESTION_CALLBACK_SECRET']
body = json.dumps({'stage': 'indexed', 'displayName': 'smoke-relay.pdf', 'chunkCount': 3}).encode()
sig = 'sha256=' + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
req = urllib.request.Request('http://rag-ui:3000/api/ingestion/events/internal', data=body,
    headers={'Content-Type': 'application/json', 'X-Signature': sig})
assert urllib.request.urlopen(req).status == 204
\" && [ \"\$(q \"SELECT count(*) FROM ingestion_events WHERE display_name='smoke-relay.pdf'\")\" -ge 1 ]"
check "callback relay rejects bad signature (401)" \
  bash -c "docker exec kuloko-api python -c \"
import json, urllib.request, urllib.error, sys
body = json.dumps({'stage': 'indexed'}).encode()
req = urllib.request.Request('http://rag-ui:3000/api/ingestion/events/internal', data=body,
    headers={'Content-Type': 'application/json', 'X-Signature': 'sha256=' + '0'*64})
try:
    urllib.request.urlopen(req); sys.exit(1)
except urllib.error.HTTPError as e:
    sys.exit(0 if e.code == 401 else 1)
\""

# SSE query streaming through the gateway (the chat screen's exact path).
# grep -m1 exits at the first stage frame (fast); no byte-window assumption —
# since WP1a-2 the stream legitimately opens with a classification frame.
check "SSE stage frames stream through /api/query" \
  bash -c "curl -skN -H X-Kuloko-CSRF:1 --max-time 120 -X POST $GATE/api/query -H 'Content-Type: application/json' -H 'Accept: text/event-stream' -H 'Cookie: kuloko_session=$GTOK6' -d '{\"query\":\"What firm signed the T2 tax engagement letter?\"}' | grep -q -m1 '\"type\":\"stage\"'"

# ── Ingest self-teardown (Bucket B2): leave the collections as found ─────────
# smoke-gateway-upload.txt used to persist after every run, repolluting the
# corpus (it once poisoned live query answers). Wait for it to reach a
# terminal state, then purge through the audited endpoint — the same door an
# operator uses; never raw Qdrant. The gate group holds documents.purge for
# exactly this (wp5_gateway_setup.py).
UP_STATUS=""
for i in $(seq 1 60); do
  UP_STATUS=$(q "SELECT status FROM ingest_files WHERE source_file='$UP_ID' ORDER BY updated_at DESC LIMIT 1")
  case "$UP_STATUS" in finalized|skipped_empty|failed|stalled) break;; esac
  sleep 5
done
check "smoke upload reached a terminal state before teardown ($UP_STATUS)" \
  bash -c "case '$UP_STATUS' in finalized|skipped_empty) exit 0;; *) exit 1;; esac"
check "suite ingest artifact purged (audited endpoint)" \
  bash -c "curl -sk -H X-Kuloko-CSRF:1 -H 'Cookie: kuloko_session=$GTOK6' -X POST '$GATE/api/documents/$UP_ID/purge' -H 'Content-Type: application/json' -d '{\"confirm\":true}' | grep -q '\"purged\"'"
check "no smoke-upload accounting or mapping remains" \
  bash -c '[ "$(q "SELECT (SELECT count(*) FROM ingest_files WHERE source_file='"'"'$UP_ID'"'"') + (SELECT count(*) FROM document_classifications WHERE document_name='"'"'$UP_ID'"'"')")" = 0 ]'
docker exec kuloko-api sh -c "rm -rf '/mnt/data/shared/rag-files/purged/$UP_ID'-*" 2>/dev/null || true
rm -f "$UP_RESP"
# the WP7 callback-relay check fabricates an ingestion event for a document
# that never existed; remove the synthetic row (it was psql-verified, not real)
q "DELETE FROM ingestion_events WHERE display_name='smoke-relay.pdf'" >/dev/null 2>&1 || \
  docker exec kuloko-db psql -U kuloko_admin -d kuloko -c "DELETE FROM ingestion_events WHERE display_name='smoke-relay.pdf'" >/dev/null

# ── Teardown: remove this run's ephemeral accounts/groups ────────────────────
if docker exec -i kuloko-api python - < "$REPO/tests/wp_teardown.py"; then
  ok "ephemeral test accounts swept (zz-smoke-*)"
else
  fail "ephemeral test account teardown"
fi
check "no zz-smoke accounts remain" \
  bash -c '[ "$(q "SELECT count(*) FROM users WHERE username LIKE '"'"'zz-smoke-%'"'"'")" = 0 ]'

# ==== APPEND NEW WP TESTS ABOVE THIS LINE ====================================

echo
echo "== Summary: $PASS passed, $FAIL failed =="
[ "$FAIL" -eq 0 ]
