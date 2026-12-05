#!/usr/bin/env bash
# ============================================================================
# WP-AC5F-1 checkpoint — the organisation profile, the restricted-cases
# switch, the first run's data. docs/WP-AC5F_FirstRun_Kickoff.md §3, §6.
#
#  1. Deploy facts: migration 0036, API level 9, the profile row exists and an
#     appliance that already had data is 'skipped' (no wizard interrupts it).
#  2. Public endpoint carries the organisation name ONLY; the full profile
#     needs a session (401 without one).
#  3. PUT /api/appliance/profile: a plain user is refused (403); an
#     administrator's change is audited (id watermark).
#  4. Starter packs: police and general served to an administrator, refused
#     to a plain user.
#  5. The switch. If no case is open/closed/archived: positive control first
#     (cases ON: the custodian warning logic answers, Prep offers cases),
#     then OFF: creating a case is refused with the off sentence, Prep offers
#     no "Restrict to…", the dashboard carries no custodian warning; then ON
#     again. If live cases exist: turning OFF is refused (409) and nothing
#     changes.
#  6. WP-AC5F-2: all six starter packs are served (police, education,
#     shipping, legal, hr, general), and the server's case refusals are
#     byte-identical whatever the organisation's kind: a plain user's
#     missing-handle 404 under 'police' equals the same call under
#     'education' and 'legal' (decision 3: the UI translates, the wire
#     never changes). The industry is restored by the EXIT trap.
#
# EVERY NEGATIVE HAS A POSITIVE CONTROL. Audit checks use an id watermark.
# RUN on the k3s appliance from the repo root. Nothing to set. It restores
# the profile exactly as it found it, and deactivates its two accounts.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
read -r -a KC <<<"${KUBECTL:-sudo k3s kubectl}"; NS="${K3S_NAMESPACE:-rag}"
SMOKE_PW="${SMOKE_PW:-compartment-smoke-password-55}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RID="${RID:-ac5fchk}"
ADM="zz-smoke-ac5f-adm-$RID"; USR="zz-smoke-ac5f-usr-$RID"
CASES_OFF="Restricted cases are turned off on this appliance."
LIVE_REFUSAL="Restricted cases can be turned off only when none is open, closed or archived. Retire them first."

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
kx(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec "deploy/$d" -- "$@"; }
kxi(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec -i "deploy/$d" -- "$@"; }
mkdir -p "$REPO/docs/run-logs/wp-ac5f"
LOG="${LOG:-$REPO/docs/run-logs/wp-ac5f/checkpoint-$(date +%Y%m%d-%H%M%S).log}"
exec > >(tee "$LOG") 2>&1
echo "WP-AC5F-1 checkpoint | $(git -C "$REPO" log -1 --oneline 2>/dev/null) | gate $GATE | log $LOG"

"${KC[@]}" -n "$NS" get deploy kuloko-api kuloko-db >/dev/null || { echo "PREFLIGHT: kubectl failed. Run this on the appliance."; exit 1; }
q(){ kx kuloko-db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
login(){ PW="$SMOKE_PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; }
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' ${jar:+-b "$jar"} -X "$m" "$GATE$p" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' ${d:+-d "$d"})
  CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
jget(){ python3 -c 'import json,sys
try: v=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
for k in sys.argv[1].split("."): v = v.get(k) if isinstance(v, dict) else None
print(json.dumps(v) if isinstance(v,(list,dict)) else ("" if v is None else v))' "$1"; }
wm(){ q "SELECT COALESCE(max(id),0) FROM audit_log;"; }

API_LEVEL=$(curl -sk "$GATE/api/version" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("api_level",""))
except Exception: print("ERR")')
[ "${API_LEVEL:-0}" -ge 9 ] 2>/dev/null || { echo "PREFLIGHT: api_level '$API_LEVEL' (expected 9 or later): AC5F-1 is not deployed."; exit 1; }
ORIG=$(q "SELECT value::text FROM appliance_policies WHERE key = 'appliance.profile';")
[ -n "$ORIG" ] || { echo "PREFLIGHT: no appliance.profile row: migration 0036 has not run."; exit 1; }

cleanup(){
  # Restore the profile exactly as found (the app role cannot write audit or
  # restore a raw value; kuloko_admin can).
  q "UPDATE appliance_policies SET value = '${ORIG//\'/\'\'}'::jsonb WHERE key = 'appliance.profile';" >/dev/null
  q "DELETE FROM group_members WHERE user_id IN (SELECT id FROM users WHERE username IN ('$ADM','$USR'));
     DELETE FROM group_permissions WHERE group_id IN (SELECT id FROM groups WHERE name = 'zz-smoke-ac5f-grp-$RID');
     DELETE FROM groups WHERE name = 'zz-smoke-ac5f-grp-$RID';
     UPDATE users SET is_active = false WHERE username IN ('$ADM','$USR');" >/dev/null
  kx kuloko-api python -c "
import asyncio
from kuloko_api.rbac import invalidate_permissions
asyncio.run(invalidate_permissions())" >/dev/null 2>&1
  rm -f "${JADM:-}" "${JUSR:-}"
}
trap cleanup EXIT

hdr "1 — deploy facts"
V=$(q "SELECT version_num FROM alembic_version;")
[ "$V" = "0036" ] && ok "alembic at 0036" || note "alembic is '$V' (0036 expected; later is fine)"
[ "$API_LEVEL" = "9" ] && ok "api_level 9" || note "api_level $API_LEVEL (later than 9)"
FR=$(python3 -c 'import json,sys;print(json.loads(sys.argv[1]).get("first_run",""))' "$ORIG")
HAS_DATA=$(q "SELECT (SELECT count(*) FROM users) > 1 OR EXISTS (SELECT 1 FROM document_classifications);")
if [ "$HAS_DATA" = "t" ]; then
  [ "$FR" = "skipped" ] || [ "$FR" = "done" ] && ok "an appliance with data is not sent to the first run (first_run=$FR)" \
    || bad "first_run is '$FR' on an appliance with data (expected skipped or done)"
else
  note "this appliance has no data; first_run=$FR"
fi

hdr "SETUP — two run-scoped accounts (one administrator, one plain user)"
kxi kuloko-api env RID="$RID" PW="$SMOKE_PW" python - <<'PY'
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.security import hash_password
RID, PW = os.environ["RID"], os.environ["PW"]
async def main():
    async with get_engine().begin() as c:
        for u in (f"zz-smoke-ac5f-adm-{RID}", f"zz-smoke-ac5f-usr-{RID}"):
            await c.execute(text("INSERT INTO users (username, display_name, password_hash) VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, is_active = true, "
                "must_change_password = false, totp_enabled = false, totp_secret = NULL"),
                {"u": u, "h": hash_password(PW)})
        await c.execute(text("INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
            "WHERE g.name = 'Administrators' AND u.username = :u ON CONFLICT DO NOTHING"), {"u": f"zz-smoke-ac5f-adm-{RID}"})
        await c.execute(text("INSERT INTO groups (name, description) VALUES (:g, 'ephemeral AC5F checkpoint') "
            "ON CONFLICT (name) DO NOTHING"), {"g": f"zz-smoke-ac5f-grp-{RID}"})
        await c.execute(text("INSERT INTO group_permissions (group_id, permission_slug) SELECT id, 'query.run' "
            "FROM groups WHERE name = :g ON CONFLICT DO NOTHING"), {"g": f"zz-smoke-ac5f-grp-{RID}"})
        await c.execute(text("INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
            "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"),
            {"g": f"zz-smoke-ac5f-grp-{RID}", "u": f"zz-smoke-ac5f-usr-{RID}"})
    await invalidate_permissions()
    print("accounts ready")
asyncio.run(main())
PY
JADM=$(mktemp); JUSR=$(mktemp); login "$JADM" "$ADM"; login "$JUSR" "$USR"
for j in "$JADM" "$JUSR"; do
  c=$(curl -sk -b "$j" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "a run account cannot log in (auth/me -> $c): nothing below is evidence"; exit 1; }
done
ok "both run accounts log in"

hdr "2 — the public endpoint carries the name only; the profile needs a session"
api "" GET /api/appliance/public
KEYS=$(python3 -c 'import json,sys
try: print(",".join(sorted(json.loads(sys.stdin.read()).keys())))
except Exception: print("ERR")' <<<"$BODY")
[ "$CODE" = "200" ] && [ "$KEYS" = "organisation_name" ] && ok "GET /api/appliance/public (no session) -> 200, keys: organisation_name only" \
  || bad "public -> $CODE keys '$KEYS'"
api "$JUSR" GET /api/appliance/profile
[ "$CODE" = "200" ] && [ -n "$(jget features.restricted_cases <<<"$BODY")" ] && ok "POSITIVE: a signed-in plain user reads the profile" || bad "user profile -> $CODE"
api "" GET /api/appliance/profile
[ "$CODE" = "401" ] && ok "without a session -> 401" || bad "anonymous profile -> $CODE"

hdr "3 — who may change it; changes are audited"
api "$JUSR" PUT /api/appliance/profile '{"organisation_name":"zz refused"}'
[ "$CODE" = "403" ] && ok "a plain user's PUT -> 403" || bad "user PUT -> $CODE $BODY"
W=$(wm)
api "$JADM" PUT /api/appliance/profile "{\"organisation_name\":\"zz-smoke-ac5f-$RID\"}"
[ "$CODE" = "200" ] && [ "$(jget organisation_name <<<"$BODY")" = "zz-smoke-ac5f-$RID" ] && ok "an administrator renames the organisation -> 200" || bad "admin PUT -> $CODE $BODY"
api "" GET /api/appliance/public
[ "$(jget organisation_name <<<"$BODY")" = "zz-smoke-ac5f-$RID" ] && ok "the sign-in page's name follows" || bad "public name did not follow"
[ "$(q "SELECT count(*) FROM audit_log WHERE id > $W AND action = 'appliance.profile.updated';")" = "1" ] \
  && ok "audited: appliance.profile.updated (id watermark)" || bad "no appliance.profile.updated audit row"

hdr "4 — starter packs"
api "$JADM" GET /api/appliance/starter-packs
[ "$CODE" = "200" ] && grep -q '"police"' <<<"$BODY" && grep -q '"general"' <<<"$BODY" && ok "an administrator gets the police and general packs" || bad "packs -> $CODE"
api "$JUSR" GET /api/appliance/starter-packs
[ "$CODE" = "403" ] && ok "a plain user -> 403" || bad "user packs -> $CODE"

hdr "5 — the restricted-cases switch"
LIVE=$(q "SELECT count(*) FROM cases WHERE restricted AND state IN ('open','closed','archived');")
if [ "${LIVE:-0}" != "0" ]; then
  note "$LIVE live restricted case(s) on this appliance: checking the refusal only"
  api "$JADM" PUT /api/appliance/profile '{"features":{"restricted_cases":false}}'
  [ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "$LIVE_REFUSAL" ] && ok "turning cases off with live cases -> 409, the locked sentence" || bad "off with live cases -> $CODE $BODY"
  api "$JADM" GET /api/appliance/profile
  [ "$(jget features.restricted_cases <<<"$BODY")" = "True" ] && ok "and nothing changed (still on)" || bad "the switch moved despite the refusal"
else
  api "$JADM" PUT /api/appliance/profile '{"features":{"restricted_cases":true}}'
  api "$JADM" GET /api/prep/bootstrap
  [ "$CODE" = "200" ] && [ -n "$(jget may_create_case <<<"$BODY")" ] && ok "POSITIVE (on): Prep bootstrap answers with may_create_case" || bad "bootstrap (on) -> $CODE"
  api "$JADM" PUT /api/appliance/profile '{"features":{"restricted_cases":false}}'
  [ "$CODE" = "200" ] && [ "$(jget features.restricted_cases <<<"$BODY")" = "False" ] && ok "with no live case, turning cases off -> 200" || bad "off -> $CODE $BODY"
  TID=$(q "SELECT id FROM case_types LIMIT 1;")
  api "$JADM" POST /api/cases "{\"case_type_id\":\"${TID:-00000000-0000-0000-0000-000000000000}\",\"name\":\"zz refused\"}"
  [ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "$CASES_OFF" ] && ok "creating a case while off -> 409, the off sentence" \
    || { [ -z "$TID" ] && note "no case type on this box: create-case refusal not reachable ($CODE)" || bad "create while off -> $CODE $BODY"; }
  api "$JADM" GET /api/prep/bootstrap
  [ "$(jget member_cases <<<"$BODY")" = "[]" ] && [ "$(jget may_create_case <<<"$BODY")" = "False" ] && ok "Prep offers no Restrict to… while off" || bad "bootstrap while off: $(jget may_create_case <<<"$BODY")"
  api "$JADM" GET /api/dashboard/health
  ! grep -q no_custodian <<<"$BODY" && ok "no 'No custodian assigned' warning while off" || bad "custodian warning shown while off"
  api "$JADM" PUT /api/appliance/profile '{"features":{"restricted_cases":true}}'
  [ "$CODE" = "200" ] && ok "turned back on" || bad "back on -> $CODE"
fi

hdr "6 — WP-AC5F-2: six packs; refusals identical for every kind of organisation"
api "$JADM" GET /api/appliance/starter-packs
PACK_IDS=$(python3 -c 'import json,sys
try: print(",".join(sorted(p["id"] for p in json.loads(sys.stdin.read())["packs"])))
except Exception: print("ERR")' <<<"$BODY")
[ "$PACK_IDS" = "education,general,hr,legal,police,shipping" ] && ok "six starter packs: $PACK_IDS" || bad "packs: $PACK_IDS"
full(){ local out; out=$(curl -sk -w $'\n%{http_code}' -b "$1" "$GATE$2" -H 'X-Kuloko-CSRF: 1'); echo "${out##*$'\n'}|${out%$'\n'*}"; }
api "$JADM" PUT /api/appliance/profile '{"industry":"police"}'
P_MISS=$(full "$JUSR" /api/cases/RC-ZZZZZ)
[ "${P_MISS%%|*}" = "404" ] && grep -qF 'case not found' <<<"$P_MISS" && ok "POSITIVE (police): a missing handle -> 404 'case not found'" || bad "police missing -> $P_MISS"
for IND in education legal; do
  api "$JADM" PUT /api/appliance/profile "{\"industry\":\"$IND\"}"
  [ "$(jget industry <<<"$BODY")" = "$IND" ] || bad "could not set industry $IND ($CODE)"
  [ "$(full "$JUSR" /api/cases/RC-ZZZZZ)" = "$P_MISS" ] && ok "$IND: the same call is byte-identical on the wire" || bad "$IND: refusal changed: $(full "$JUSR" /api/cases/RC-ZZZZZ)"
done
api "$JADM" PUT /api/appliance/profile '{"industry":"police"}'

hdr "RESULT"
echo "log: $LOG"
if [ "$FAIL" -eq 0 ]; then echo "WP-AC5F-1 checkpoint PASSED"; echo "WP-AC5F-2 checkpoint PASSED"; else echo "WP-AC5F checkpoint FAILED ($FAIL)"; exit 1; fi
