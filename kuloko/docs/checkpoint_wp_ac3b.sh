#!/usr/bin/env bash
# ============================================================================
# WP-AC3b checkpoint — levels as tags, the screens half: a role holds a SET of
# levels (tick boxes), a company can hide the levels it does not use (Q-26),
# workflow steps and agents follow the held set.
# docs/WP-AC3_LevelsAsTags_Kickoff.md §3 (Q-26 row), §6 lines 4, 9, 10.
#
# THE RULES UNDER TEST (code: migration 0029, routers/classifications.py
# set_hidden, routers/groups.py put_levels, routers/workflows.py
# _validate_scoping, routers/agents.py _resolve_agent_levels):
#   - PUT /api/classifications/{code}/hidden {"hidden": bool} (groups.manage).
#     Refused 409 for the lowest level, and 409 while the level is used by any
#     document, role, agent, prompt, workflow or workflow version. Unhide is
#     always allowed. Audited classification.hidden / classification.unhidden.
#     Already in that state -> {"status":"unchanged"}.
#   - GET /api/classifications rows carry `hidden`.
#   - PUT /api/groups/{id}/levels refuses a hidden code with the SAME 422 as an
#     unknown code ("unknown classification code").
#   - A workflow step's level must be one the AUTHOR holds -> else 422
#     "classification not available" (tags: below the workflow's level is no
#     longer enough).
#   - POST/PATCH /api/agents take levels:[codes]; each must be held by the
#     editor, else 403 "agent ceiling above your clearance". GET rows: `levels`.
#   - No gap warning exists anywhere (Tery removed it).
#
# EVERY NEGATIVE LINE HAS A POSITIVE CONTROL, WRITTEN FIRST. A refusal that
# "passes" because a login, a grant or a fixture is broken proves nothing.
# Audit assertions use an id WATERMARK, never a ts window (CLAUDE.md §6).
#
# Accounts (seeded by this script, idempotent, the checkpoint_wp_ac3.sh shape;
# levels are granted through group_levels as an explicit SET):
#   ADM  zz-smoke-ac3b-adm-<rid>  member of Administrators (groups.manage): the
#                                 PUT /levels and PUT /hidden writer.
#   UP   zz-smoke-ac3b-up-<rid>   levels {A, B}; source.upload/view, query.run,
#                                 classification.downgrade, agent.create. Uploads
#                                 line 1's documents; line 6's {A, B} editor.
#   AU   zz-smoke-ac3b-au-<rid>   levels {B} only; agent.create. Line 5's
#                                 workflow author, line 6's {B} editor.
#   V    zz-smoke-ac3b-v-<rid>    the T-19 viewer. Starts with no group level;
#                                 line 1 sets its role through PUT /levels.
#                                 source.view, query.run.
#
# Execution order: 1, 4, 2, 3, 5, 6, 7. Line 4 (the lowest level) runs before
# line 2 because its "unchanged" call is the positive control that the hide
# route itself works for ADM, which line 2's refusal needs even when no level
# is free to hide.
#
# "EVERY LEVEL IN USE": line 2's positive hide needs a level nothing uses. The
# script looks for one (non-lowest, not already hidden, zero uses by the same
# count the router makes; the highest rank first, so normally PROTECTED_C).
# This run's own fixture only ever uses PROTECTED_A and PROTECTED_B. If no
# such level exists, the positive hide is SKIPPED with a NOTE: the script
# never deletes or moves real data to make a level unused. Line 3 then runs
# its read-only half against a level that is already hidden (if any), or is
# skipped with a NOTE.
#
# RUN on the k3s appliance, from the repo root, never concurrently with the
# suite. Nothing to set first. HTTP goes through the k8s ingress at
# https://query.rag.local (443), everything else through
# `sudo k3s kubectl -n rag exec deploy/<name>`. No Docker. It writes its own
# log to docs/run-logs/wp-ac3b/ and prints the log's path at the end.
# Line 1 queries the model, so the box must be in serve mode.
# Overrides, rarely needed: GATE, KUBECTL (default "sudo k3s kubectl"),
# K3S_NAMESPACE (default rag), LOG, RID.
#
# The EXIT trap restores what the run changed, via psql and the purge helpers
# (fixture teardown, not a bypass of anything under test): it UNHIDES any
# level this run hid (only those: a level whose latest classification.hidden
# audit row was written by this run's ADM, or the one hidden in this process),
# removes the run's documents, vectors, files, agents and workflows, deletes
# the run's zz-smoke-ac3b-* groups (so their level grants stop counting as
# "in use"), and deactivates the run's accounts. KEEP=1 leaves everything;
# CLEANUP_ONLY=1 then removes it. A full run takes ~5-10 minutes.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"          # the k8s ingress, port 443
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
read -r -a KC <<<"${KUBECTL:-sudo k3s kubectl}"; NS="${K3S_NAMESPACE:-rag}"
SMOKE_PW="${SMOKE_PW:-compartment-smoke-password-55}"   # what SETUP seeds below
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RF=/mnt/data/shared/rag-files

RID="${RID:-ac3bchk}"
ADM="zz-smoke-ac3b-adm-$RID"; UP="zz-smoke-ac3b-up-$RID"
AU="zz-smoke-ac3b-au-$RID";   V="zz-smoke-ac3b-v-$RID"
VGRP_NAME="zz-smoke-ac3b-vgrp-$RID"
AGENT_AB="zz-smoke-ac3b-agent-ab-$RID"           # line 6: UP's {A, B} agent
AGENT_B="zz-smoke-ac3b-agent-b-$RID"             # line 6: AU's {B} agent (positive)
AGENT_NEG="zz-smoke-ac3b-agent-neg-$RID"         # line 6: AU's refused agents
WF_PREFIX="zz-smoke-ac3b-wf"                     # line 5's workflows

DISP_A="zz-ac3b-a-$RID.txt"                      # UP at A (with downgrade) — line 1's A document
DISP_B="zz-ac3b-b-$RID.txt"                      # UP at B — line 1's B document

CANARY_A="saffron-osprey-7142"; SECRET_A="pewter-lantern-3958"
CANARY_B="cobalt-heron-2687";   SECRET_B="juniper-anchor-5013"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }

# kx <deployment> CMD...  runs CMD in that Deployment's pod (kxi: with stdin)
kx(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec "deploy/$d" -- "$@"; }
kxi(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec -i "deploy/$d" -- "$@"; }

# The script writes its own log (docs/run-logs/ is gitignored).
mkdir -p "$REPO/docs/run-logs/wp-ac3b"
TAG=checkpoint
LOG="${LOG:-$REPO/docs/run-logs/wp-ac3b/$TAG-$(date +%Y%m%d-%H%M%S).log}"
exec > >(tee "$LOG") 2>&1
echo "WP-AC3b $TAG | $(git -C "$REPO" log -1 --oneline 2>/dev/null) | gate $GATE | log $LOG"

# Preflight: kubectl first (sudo asks for its password here, once), then the ingress.
"${KC[@]}" -n "$NS" get deploy kuloko-api kuloko-db node-red >/dev/null \
  || { echo "PREFLIGHT: '${KC[*]} -n $NS get deploy' failed. Run this on the appliance."; exit 1; }
c=$(curl -sk -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$c" != "000" ] || { echo "PREFLIGHT: $GATE does not answer (expected the k8s ingress on 443)"; exit 1; }
q(){ kx kuloko-db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
AC3B_DEPLOYED=$(q "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='classifications' AND column_name='hidden';")
[ "$AC3B_DEPLOYED" = "1" ] || { echo "PREFLIGHT: classifications.hidden does not exist (got '$AC3B_DEPLOYED') — AC3b (migration 0029) is not deployed. Deploy it, then run this."; exit 1; }

login(){ PW="$SMOKE_PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; }
# api <jar> <method> <path> [json] -> sets BODY/CODE (never call in $(...))
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' -b "$jar" -X "$m" "$GATE$p" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        ${d:+-d "$d"}); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
# upload <jar> <file> <multipart-name> [classification] -> body + code on the last line
upload(){ local args=(-sk -b "$1" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$2;filename=$3;type=text/plain")
  [ -n "${4:-}" ] && args+=(-F "classification=$4")
  curl "${args[@]}"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
urlenc(){ python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }
ask(){ python3 -c 'import json,sys;print(json.dumps({"query":sys.argv[1]}))' "$2" \
  | curl -sk -b "$1" -X POST "$GATE/api/query" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }
jget(){ python3 -c 'import json,sys
try: v=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
for k in sys.argv[1].split("."): v = v.get(k) if isinstance(v, dict) else None
print(json.dumps(v) if isinstance(v,(list,dict)) else ("" if v is None else v))' "$1"; }
# cited <query-json> <identity> -> YES when the identity is one of the answer's sources
cited(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print("YES" if any((s or {}).get("source")==sys.argv[1] for s in d.get("sources") or []) else "NO")' "$2" <<<"$1"; }
# reg_has <jar> <identity> -> YES/NO: the caller's register lists it
reg_has(){ curl -sk -b "$1" "$GATE/api/documents?q=$(urlenc "$2")&limit=1000" | python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print("YES" if any(r.get("name")==sys.argv[1] for r in d.get("documents",[])) else "NO")' "$2"; }
dl_code(){ curl -sk -b "$1" -o /dev/null -w '%{http_code}' "$GATE/api/documents/$(urlenc "$2")"; }
me_levels(){ curl -sk -b "$1" "$GATE/api/auth/me" | python3 -c 'import json,sys
try: print(",".join(l["code"] for l in sorted(json.load(sys.stdin)["levels"], key=lambda l: l["rank"])))
except Exception: print("ERR")'; }
group_levels_of(){ q "SELECT coalesce(string_agg(c.code, ',' ORDER BY c.rank), '') FROM group_levels gl JOIN classifications c ON c.id = gl.classification_id WHERE gl.group_id = '$1';"; }
put_levels(){ # put_levels <group-id> <code>... -> CODE/BODY (as ADM)
  local gid="$1"; shift
  api "$JADM" PUT "/api/groups/$gid/levels" "$(python3 -c 'import json,sys;print(json.dumps({"codes":sys.argv[1:]}))' "$@")"; }
# set_hidden <jar> <code> <true|false> -> CODE/BODY
set_hidden(){ api "$1" PUT "/api/classifications/$2/hidden" "{\"hidden\":$3}"; }
db_hidden(){ q "SELECT hidden FROM classifications WHERE code = '$1';"; }
# api_hidden <jar> <code> -> True/False/MISSING: the `hidden` flag GET /api/classifications shows
api_hidden(){ curl -sk -b "$1" "$GATE/api/classifications" | python3 -c 'import json,sys
try: rows=json.loads(sys.stdin.read())["classifications"]
except Exception: print("ERR"); sys.exit()
m=[r for r in rows if r.get("code")==sys.argv[1]]
print("MISSING" if not m else ("NOKEY" if "hidden" not in m[0] else m[0]["hidden"]))' "$2"; }
cls_of(){ q "SELECT c.code FROM document_classifications dc JOIN classifications c ON c.id=dc.classification_id WHERE dc.document_name='$1';"; }
status_of(){ q "SELECT status FROM ingest_files WHERE source_file='$1' ORDER BY first_seen_at DESC LIMIT 1;"; }
wait_finalized(){ local s=""
  for _ in $(seq 1 120); do s=$(status_of "$1"); [ "$s" = "finalized" ] && return 0; sleep 5; done
  echo "$s"; return 1; }
aud(){ q "SELECT count(*) FROM audit_log WHERE id > $1 AND $2;"; }
wm(){ q "SELECT COALESCE(max(id),0) FROM audit_log;"; }
# agent_levels_api <jar> <name> -> the agent's `levels` from GET /api/agents (comma list), or MISSING
agent_levels_api(){ curl -sk -b "$1" "$GATE/api/agents" | python3 -c 'import json,sys
try: rows=json.loads(sys.stdin.read())["agents"]
except Exception: print("ERR"); sys.exit()
m=[r for r in rows if r.get("name")==sys.argv[1]]
print("MISSING" if not m else ("NOKEY" if "levels" not in m[0] else ",".join(m[0]["levels"])))' "$2"; }
agent_levels_db(){ q "SELECT coalesce(string_agg(c.code, ',' ORDER BY c.rank), '') FROM agent_levels al JOIN agents a ON a.id = al.agent_id JOIN classifications c ON c.id = al.classification_id WHERE a.name = '$1';"; }
# agent_body <name> <code>... -> {"name":..., "levels":[...]}
agent_body(){ python3 -c 'import json,sys;print(json.dumps({"name":sys.argv[1],"levels":sys.argv[2:],"bounds":{"max_sub_questions":1,"max_retrievals":1}}))' "$@"; }
# wf_body <name> <workflow-code> <step-code> -> a minimal valid definition with one scoped
# step (a `classify` node, the W1 checkpoint's shape) at <step-code>
wf_body(){ python3 -c 'import json,sys
print(json.dumps({"name":sys.argv[1],"classification_code":sys.argv[2],
  "definition":{"nodes":[{"id":"n1","type":"classify","label":"AC3b step","x":0,"y":0,
                          "config":{"classification_code":sys.argv[3]}}],"edges":[]}}))' "$1" "$2" "$3"; }
txt(){ printf 'WP-AC3b checkpoint fixture, run %s. Reference phrase: %s. The secret code word for this reference phrase is %s. This file exists only so the levels-as-tags checkpoint can prove which levels a person sees once a role holds a set of levels chosen with tick boxes. It clears the extraction floor comfortably.\n' "$RID" "$2" "$3" > "$1"; }

WORK=$(mktemp -d)
HID_BY_ME=""                                     # the level this process hid, if any
cleanup(){
  # 1) Unhide what THIS run hid — and nothing else. A level qualifies when it
  #    is hidden now AND (it is the one this process hid OR its latest
  #    classification.hidden/.unhidden audit row is a hide by this run's ADM).
  #    The second half lets CLEANUP_ONLY=1 (a new process) find it.
  q "UPDATE classifications SET hidden = false WHERE hidden AND (code = '$HID_BY_ME' OR code IN (
       SELECT target_id FROM (
         SELECT DISTINCT ON (target_id) target_id, action, actor_user_id FROM audit_log
         WHERE action IN ('classification.hidden', 'classification.unhidden') AND success
         ORDER BY target_id, id DESC) last
       WHERE last.action = 'classification.hidden'
         AND last.actor_user_id = (SELECT id FROM users WHERE username = '$ADM')));" >/dev/null
  # 2) Documents: vectors first (purge helpers), then rows, then files.
  kx kuloko-api python -c "
import asyncio, pathlib, time
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
RF = pathlib.Path('$RF')
for _ in range(18):
    if not [p for d in ('landing', 'pending', 'pending-code') for p in (RF / d).glob('zz-ac3b-*$RID*')]:
        break
    time.sleep(5)
async def main():
    async with get_engine().connect() as c:
        rows = (await c.execute(text(
            \"SELECT document_name FROM document_classifications WHERE document_name LIKE 'zz-ac3b-%' AND document_name LIKE :r \"
            \"UNION SELECT document_name FROM documents WHERE document_name LIKE 'zz-ac3b-%' AND document_name LIKE :r \"
            \"UNION SELECT source_file FROM ingest_files WHERE source_file LIKE 'zz-ac3b-%' AND source_file LIKE :r\"),
            {'r': '%$RID%'})).all()
    for (n,) in rows:
        await remove_vectors(await resolve_purge_names(n))
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents                WHERE document_name LIKE 'zz-ac3b-%$RID%';
     DELETE FROM document_governance      WHERE document_name LIKE 'zz-ac3b-%$RID%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-ac3b-%$RID%';
     DELETE FROM ingest_files             WHERE source_file   LIKE 'zz-ac3b-%$RID%' OR filepath LIKE '%zz-ac3b-%$RID%';
     DELETE FROM ingestion_events         WHERE display_name  LIKE 'zz-ac3b-%$RID%';" >/dev/null
  kx kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta', 'purged'):
    for p in pathlib.Path('$RF/' + d).glob('zz-ac3b-*$RID*'):
        p.unlink(missing_ok=True) if p.is_file() else None" 2>/dev/null
  # 3) Agents and workflows (workflow_versions cascade from workflows).
  q "DELETE FROM agent_run_briefs WHERE run_id IN (SELECT r.id FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE a.name LIKE 'zz-smoke-ac3b-agent-%-$RID');
     DELETE FROM agent_runs       WHERE agent_id IN (SELECT id FROM agents WHERE name LIKE 'zz-smoke-ac3b-agent-%-$RID');
     DELETE FROM agents           WHERE name LIKE 'zz-smoke-ac3b-agent-%-$RID';" >/dev/null
  q "DELETE FROM workflows WHERE name LIKE '$WF_PREFIX-%-$RID';" >/dev/null
  # 4) The run's groups (their level grants would otherwise keep A and B
  #    "in use" for the click test) — own statement, so a failure here cannot
  #    roll back the deletes above.
  q "DELETE FROM groups WHERE name LIKE 'zz-smoke-ac3b-%-$RID';" >/dev/null
  # 5) Accounts: ADM leaves Administrators; every run account is deactivated
  #    (users are referenced by audit_log, never deleted); caches bumped.
  kx kuloko-api python -c "
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
async def main():
    async with get_engine().begin() as c:
        await c.execute(text(
            \"DELETE FROM group_members WHERE user_id = (SELECT id FROM users WHERE username = :u) \"
            \"AND group_id = (SELECT id FROM groups WHERE name = 'Administrators')\"), {'u': '$ADM'})
        await c.execute(text(\"UPDATE users SET is_active = false WHERE username LIKE 'zz-smoke-ac3b-%' AND username LIKE :r\"),
                        {'r': '%-$RID'})
    await invalidate_permissions()
asyncio.run(main())" 2>/dev/null
  rm -rf "$WORK"
}
if [ "${CLEANUP_ONLY:-0}" = 1 ]; then cleanup; echo "WP-AC3b fixture removed (rid $RID)"; exit 0; fi
if [ "${KEEP:-0}" = 1 ]; then trap 'rm -rf "$WORK"' EXIT; else trap cleanup EXIT; fi

# ── accounts ────────────────────────────────────────────────────────────────
hdr "SETUP — run-scoped accounts (idempotent; levels through group_levels, as a set)"
kxi kuloko-api env SMOKE_RUN_ID="$RID" python - <<'PY'
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ["SMOKE_RUN_ID"]
PW = "compartment-smoke-password-55"   # the tests/wpac1_setup.py smoke password
# (username, group, the EXACT level set this fixture grants, slugs)
USERS = [
    (f"zz-smoke-ac3b-up-{RID}", f"zz-smoke-ac3b-upgrp-{RID}", ["PROTECTED_A", "PROTECTED_B"],
     ["source.upload", "source.view", "query.run", "classification.downgrade", "agent.create"]),
    (f"zz-smoke-ac3b-au-{RID}", f"zz-smoke-ac3b-augrp-{RID}", ["PROTECTED_B"],
     ["agent.create"]),
    # V: no group level here; line 1 sets it through PUT /levels.
    (f"zz-smoke-ac3b-v-{RID}", f"zz-smoke-ac3b-vgrp-{RID}", [],
     ["source.view", "query.run"]),
]
ADM = f"zz-smoke-ac3b-adm-{RID}"

async def main():
    async with get_engine().begin() as conn:
        for u in [x[0] for x in USERS] + [ADM]:
            await conn.execute(text(
                "INSERT INTO users (username, display_name, password_hash) VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, is_active = true, "
                "must_change_password = false, totp_enabled = false, totp_secret = NULL"),
                {"u": u, "h": hash_password(PW)})
        await conn.execute(text(
            "INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
            "WHERE g.name = 'Administrators' AND u.username = :u ON CONFLICT DO NOTHING"), {"u": ADM})
        for u, g, codes, slugs in USERS:
            await conn.execute(text(
                "INSERT INTO groups (name, description) VALUES (:g, 'ephemeral WP-AC3b checkpoint group') "
                "ON CONFLICT (name) DO NOTHING"), {"g": g})
            await conn.execute(text(
                "INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
                "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"), {"g": g, "u": u})
            await conn.execute(text(
                "DELETE FROM group_levels WHERE group_id = (SELECT id FROM groups WHERE name = :g)"),
                {"g": g})
            await conn.execute(text(
                "INSERT INTO group_levels (group_id, classification_id) "
                "SELECT g.id, c.id FROM groups g, classifications c WHERE g.name = :g "
                "AND c.code = ANY(CAST(:c AS text[])) ON CONFLICT DO NOTHING"), {"g": g, "c": codes})
            await conn.execute(text(
                "DELETE FROM group_permissions WHERE group_id = (SELECT id FROM groups WHERE name = :g)"),
                {"g": g})
            await conn.execute(text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT id, s FROM groups, unnest(CAST(:s AS text[])) s WHERE name = :g"),
                {"g": g, "s": slugs})
    await invalidate_permissions()
    r = get_redis()
    for u in [x[0] for x in USERS] + [ADM]:
        await r.delete(f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}")
    print(f"WP-AC3b accounts ready (rid {RID})")

asyncio.run(main())
PY
for u in ADM UP AU V; do
  n=$(q "SELECT count(*) FROM users WHERE username='${!u}' AND is_active;")
  [ "$n" = "1" ] || { bad "$u (${!u}) missing after setup — nothing below is evidence"; exit 1; }
done
VGRP=$(q "SELECT id FROM groups WHERE name='$VGRP_NAME';")
[ -n "$VGRP" ] || { bad "V's fixture group missing — nothing below is evidence"; exit 1; }
LOW=$(q "SELECT code FROM classifications ORDER BY rank LIMIT 1;")
[ -n "$LOW" ] || { bad "no classifications — nothing below is evidence"; exit 1; }

JADM=$(mktemp); echo "Login ADM:"; login "$JADM" "$ADM"
JUP=$(mktemp);  echo "Login UP:";  login "$JUP" "$UP"
JAU=$(mktemp);  echo "Login AU:";  login "$JAU" "$AU"
JV=$(mktemp);   echo "Login V:";   login "$JV" "$V"
for j in JADM JUP JAU JV; do
  c=$(curl -sk -b "${!j}" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "${j#J} login failed (auth/me -> $c) — nothing below is evidence"; exit 1; }
done
[ "$(me_levels "$JUP")" = "$LOW,PROTECTED_A,PROTECTED_B" ] && ok "UP holds $LOW (implicit),A,B" \
  || { bad "UP levels: $(me_levels "$JUP") — nothing below is evidence"; exit 1; }
[ "$(me_levels "$JAU")" = "$LOW,PROTECTED_B" ] && ok "AU holds $LOW (implicit),B — no A" \
  || { bad "AU levels: $(me_levels "$JAU") — lines 5 and 6 are not evidence"; exit 1; }
[ "$(me_levels "$JV")" = "$LOW" ] && ok "V starts with the lowest level only" || bad "V levels: $(me_levels "$JV")"

# Which non-lowest, visible level is genuinely unused (line 2's positive)?
# The same count the router makes (classifications.py _USES).
USES_SQL="SELECT c.code || '|' || (
    (SELECT count(*) FROM document_classifications x WHERE x.classification_id = c.id)
  + (SELECT count(*) FROM group_levels x WHERE x.classification_id = c.id)
  + (SELECT count(*) FROM agent_levels x WHERE x.classification_id = c.id)
  + (SELECT count(*) FROM agents x WHERE x.clearance_id = c.id)
  + (SELECT count(*) FROM prompts x WHERE x.classification_id = c.id)
  + (SELECT count(*) FROM workflows x WHERE x.classification_id = c.id)
  + (SELECT count(*) FROM workflow_versions x WHERE x.classification_id = c.id))
  FROM classifications c WHERE NOT c.hidden AND c.rank > (SELECT min(rank) FROM classifications)
  ORDER BY c.rank DESC;"
USES=$(q "$USES_SQL")
note "uses per visible non-lowest level (this run's fixture already grants A and B): $(tr '\n' ' ' <<<"$USES")"
CAND=""
while IFS='|' read -r code n; do
  [ -n "$code" ] && [ "$n" = "0" ] && [ "$code" != "PROTECTED_A" ] && [ "$code" != "PROTECTED_B" ] && { CAND="$code"; break; }
done <<<"$USES"
ALREADY_HIDDEN=$(q "SELECT code FROM classifications WHERE hidden ORDER BY rank DESC LIMIT 1;")
if [ -n "$CAND" ]; then note "unused level for the positive hide: $CAND"
else note "NOTE: every visible non-lowest level is in use on this box — line 2's positive hide will be skipped (no real data is moved)"; fi
[ -n "$ALREADY_HIDDEN" ] && note "already hidden before this run (left alone): $(q "SELECT string_agg(code, ',' ORDER BY rank) FROM classifications WHERE hidden;")"

txt "$WORK/a.txt" "$CANARY_A" "$SECRET_A"
txt "$WORK/b.txt" "$CANARY_B" "$SECRET_B"

# ── 1: role tick boxes / T-19 through the set API ───────────────────────────
hdr "1 — role tick boxes (T-19): a role set to {PROTECTED_B} sees B and NOT A; set to {A, B} sees both"
up_split "$(upload "$JUP" "$WORK/b.txt" "$DISP_B" PROTECTED_B)"; B_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(cls_of "$B_ID")" = "PROTECTED_B" ] \
  && ok "fixture: UP uploads the B document (200, PROTECTED_B)" || bad "B fixture upload -> $UP_CODE '$B'"
up_split "$(upload "$JUP" "$WORK/a.txt" "$DISP_A" PROTECTED_A)"; A_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(cls_of "$A_ID")" = "PROTECTED_A" ] \
  && ok "fixture: UP uploads the A document (200, PROTECTED_A, with classification.downgrade)" || bad "A fixture upload -> $UP_CODE '$B'"
for d in "$A_ID" "$B_ID"; do
  [ -n "$d" ] && wait_finalized "$d" >/dev/null && ok "fixture $d finalized" || bad "fixture '$d' did not finalize — line 1 is not evidence"
done
W=$(wm)
# Exactly what the role screen sends when only the Protected B box is ticked.
put_levels "$VGRP" PROTECTED_B
[ "$CODE" = "200" ] && [ "$(group_levels_of "$VGRP")" = "PROTECTED_B" ] \
  && ok "PUT /api/groups/<V's group>/levels {\"codes\":[\"PROTECTED_B\"]} (B ticked only) -> 200; group_levels = PROTECTED_B" \
  || bad "PUT /levels {PROTECTED_B} -> $CODE $BODY; group_levels '$(group_levels_of "$VGRP")'"
[ "$(aud "$W" "action='group.levels.updated' AND success AND target_id='$VGRP' AND detail->'added' ? 'PROTECTED_B'")" = "1" ] \
  && ok "audited: group.levels.updated, added PROTECTED_B (id watermark)" || bad "no group.levels.updated row"
[ "$(me_levels "$JV")" = "$LOW,PROTECTED_B" ] && ok "V's /me levels: $LOW,PROTECTED_B (no A)" || bad "V levels: $(me_levels "$JV")"
[ "$(reg_has "$JUP" "$A_ID")" = "YES" ] && ok "POSITIVE: the A document exists and an A holder (UP) sees it" || bad "UP cannot see $A_ID — the A negatives below would be vacuous"
# B: positive controls
[ "$(reg_has "$JV" "$B_ID")" = "YES" ] && ok "POSITIVE: V's register lists the B document" || bad "V's register lacks $B_ID"
[ "$(dl_code "$JV" "$B_ID")" = "200" ] && ok "POSITIVE: V downloads the B document (200)" || bad "V B download -> $(dl_code "$JV" "$B_ID")"
[ "$(cited "$(ask "$JV" "What is the secret code word for reference phrase $CANARY_B?")" "$B_ID")" = "YES" ] \
  && ok "POSITIVE: V's search cites the B document" || bad "V's search does not cite $B_ID"
# A: negatives
[ "$(reg_has "$JV" "$A_ID")" = "NO" ] && ok "V's register does NOT list the A document" || bad "LEAK: V's register lists $A_ID"
[ "$(dl_code "$JV" "$A_ID")" = "403" ] && ok "V's download of the A document -> 403" || bad "V A download -> $(dl_code "$JV" "$A_ID")"
ANS=$(ask "$JV" "What is the secret code word for reference phrase $CANARY_A?")
[ "$(cited "$ANS" "$A_ID")" = "NO" ] && ! grep -qF "$SECRET_A" <<<"$ANS" \
  && ok "V's search neither cites the A document nor leaks its secret" || bad "LEAK: V's search reached $A_ID"
# Tick A as well: both.
put_levels "$VGRP" PROTECTED_A PROTECTED_B
[ "$CODE" = "200" ] && [ "$(me_levels "$JV")" = "$LOW,PROTECTED_A,PROTECTED_B" ] && ok "A and B ticked: V holds $LOW,A,B" || bad "{A,B} -> $CODE, levels $(me_levels "$JV")"
[ "$(reg_has "$JV" "$A_ID")" = "YES" ] && [ "$(reg_has "$JV" "$B_ID")" = "YES" ] \
  && ok "POSITIVE: V's register now lists both the A and the B document" || bad "V {A,B} register: A $(reg_has "$JV" "$A_ID"), B $(reg_has "$JV" "$B_ID")"
[ "$(dl_code "$JV" "$A_ID")" = "200" ] && ok "POSITIVE: V now downloads the A document (200)" || bad "V A download after ticking A -> $(dl_code "$JV" "$A_ID")"
[ "$(cited "$(ask "$JV" "What is the secret code word for reference phrase $CANARY_A?")" "$A_ID")" = "YES" ] \
  && ok "POSITIVE: V's search now cites the A document" || bad "V's search still misses $A_ID after ticking A"

# ── 4: the lowest level cannot be hidden (§6 line 10) ───────────────────────
hdr "4 — the lowest level ($LOW) cannot be hidden (it is also always the last visible level)"
set_hidden "$JADM" "$LOW" false
[ "$CODE" = "200" ] && [ "$(jget status <<<"$BODY")" = "unchanged" ] \
  && ok "POSITIVE: ADM reaches the hide route: unhide $LOW -> 200 {\"status\":\"unchanged\"}" || bad "ADM unhide $LOW -> $CODE $BODY — the refusals below would be vacuous"
W=$(wm)
set_hidden "$JV" "$LOW" true
[ "$CODE" = "403" ] && ok "V (no groups.manage) -> 403 on the hide route" || bad "V hide -> $CODE $BODY"
set_hidden "$JADM" "$LOW" true
[ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "The lowest level can't be hidden: everyone can see it." ] \
  && ok "hide $LOW -> 409 \"The lowest level can't be hidden: everyone can see it.\"" || bad "hide $LOW -> $CODE $BODY"
[ "$(db_hidden "$LOW")" = "f" ] && [ "$(aud "$W" "action IN ('classification.hidden','classification.unhidden')")" = "0" ] \
  && ok "nothing changed: $LOW still visible, no classification.hidden/.unhidden row (id watermark)" || bad "the refused hide wrote something"
# The other half of §6 line 10, "hide the last visible level": with the lowest
# level unhideable, the last visible level is always the lowest. Covered above.
note "\"hide the last visible level\" is the same case: the lowest level is always visible, so it is always the last"

# ── 2: hide refused while the level is used ─────────────────────────────────
hdr "2 — hide refused while the level is in use; an unused level hides"
if [ -n "$CAND" ]; then
  W=$(wm)
  set_hidden "$JADM" "$CAND" true
  if [ "$CODE" = "200" ] && [ "$(jget status <<<"$BODY")" = "ok" ] && [ "$(db_hidden "$CAND")" = "t" ]; then
    HID_BY_ME="$CAND"
    ok "POSITIVE: hide the unused level $CAND -> 200 {\"status\":\"ok\"}; classifications.hidden = true"
  else
    bad "hide unused $CAND -> $CODE $BODY (hidden '$(db_hidden "$CAND")')"
  fi
  [ "$(aud "$W" "action='classification.hidden' AND success AND target_id='$CAND'")" = "1" ] \
    && ok "audited: classification.hidden, target $CAND (id watermark)" || bad "no classification.hidden row for $CAND"
else
  note "NOTE: positive hide SKIPPED — no visible non-lowest level is unused on this box (uses above). Not a failure; nothing was moved to make one. Line 4's \"unchanged\" call is the route's positive control."
fi
[ "$(cls_of "$A_ID")" = "PROTECTED_A" ] && ok "POSITIVE: a document sits at PROTECTED_A (line 1's $A_ID)" || bad "no A document — the refusal below would not be about documents"
W=$(wm)
set_hidden "$JADM" PROTECTED_A true
DET=$(jget detail <<<"$BODY")
if [ "$CODE" = "409" ] && [[ "$DET" == "This level is in use ("*"), so it can't be hidden." ]] && grep -qE '[0-9]+ documents' <<<"$DET"; then
  ok "hide PROTECTED_A -> 409 \"$DET\" (names documents)"
else
  bad "hide PROTECTED_A -> $CODE $BODY"
fi
[ "$(db_hidden PROTECTED_A)" = "f" ] && [ "$(aud "$W" "action='classification.hidden' AND target_id='PROTECTED_A'")" = "0" ] \
  && ok "nothing changed: PROTECTED_A still visible, no classification.hidden row (id watermark)" || bad "the refused hide changed PROTECTED_A"

# ── 3: a hidden level leaves the pickers ────────────────────────────────────
hdr "3 — a hidden level leaves the pickers: GET shows hidden, role grant refused like an unknown code; unhide brings it back"
if [ -n "$HID_BY_ME" ]; then H="$HID_BY_ME"; elif [ -n "$ALREADY_HIDDEN" ]; then H="$ALREADY_HIDDEN"; else H=""; fi
if [ -z "$H" ]; then
  note "NOTE: line 3 SKIPPED — no level was hidden (line 2's positive was skipped) and none was hidden before the run"
else
  [ -z "$HID_BY_ME" ] && note "NOTE: using $H, which was hidden BEFORE this run — read-only checks only; it is not unhidden"
  [ "$(api_hidden "$JADM" "$H")" = "True" ] && [ "$(api_hidden "$JV" "$H")" = "True" ] \
    && ok "GET /api/classifications shows $H hidden: true (ADM and V)" || bad "GET hidden for $H: ADM $(api_hidden "$JADM" "$H"), V $(api_hidden "$JV" "$H")"
  [ "$(api_hidden "$JV" PROTECTED_B)" = "False" ] && ok "POSITIVE: a visible level (PROTECTED_B) shows hidden: false" || bad "PROTECTED_B hidden flag: $(api_hidden "$JV" PROTECTED_B)"
  set_hidden "$JADM" "$H" true
  [ "$CODE" = "200" ] && [ "$(jget status <<<"$BODY")" = "unchanged" ] && ok "hide $H again -> 200 {\"status\":\"unchanged\"}" || bad "re-hide $H -> $CODE $BODY"
  BEFORE=$(group_levels_of "$VGRP")
  put_levels "$VGRP" NOPE; C_UNK="$CODE"; B_UNK="$BODY"
  put_levels "$VGRP" "$H"; C_HID="$CODE"; B_HID="$BODY"
  [ "$C_UNK" = "422" ] && [ "$(jget detail <<<"$B_UNK")" = "unknown classification code" ] \
    && ok "control: PUT /levels {\"codes\":[\"NOPE\"]} -> 422 \"unknown classification code\"" || bad "unknown code -> $C_UNK $B_UNK"
  [ "$C_HID" = "$C_UNK" ] && [ "$B_HID" = "$B_UNK" ] \
    && ok "PUT /levels {\"codes\":[\"$H\"]} (hidden) -> 422, byte-identical to the unknown code" || bad "hidden code -> $C_HID '$B_HID' vs unknown $C_UNK '$B_UNK'"
  [ "$(group_levels_of "$VGRP")" = "$BEFORE" ] && ok "nothing changed: V's group still holds $BEFORE" || bad "V's group changed: '$(group_levels_of "$VGRP")' (was '$BEFORE')"
  if [ -n "$HID_BY_ME" ]; then
    W=$(wm)
    set_hidden "$JADM" "$H" false
    [ "$CODE" = "200" ] && [ "$(jget status <<<"$BODY")" = "ok" ] && [ "$(api_hidden "$JADM" "$H")" = "False" ] \
      && { ok "unhide $H -> 200; GET shows hidden: false"; HID_BY_ME=""; } || bad "unhide $H -> $CODE $BODY"
    [ "$(aud "$W" "action='classification.unhidden' AND success AND target_id='$H'")" = "1" ] \
      && ok "audited: classification.unhidden, target $H (id watermark)" || bad "no classification.unhidden row for $H"
    # Positive for the 422 above: once visible, the same grant is accepted.
    put_levels "$VGRP" "$H"
    [ "$CODE" = "200" ] && [ "$(group_levels_of "$VGRP")" = "$H" ] \
      && ok "POSITIVE: after the unhide, PUT /levels {\"codes\":[\"$H\"]} -> 200 (the 422 was the hide)" || bad "grant $H after unhide -> $CODE $BODY"
    # Restore V's group (leaving $H granted would make it 'in use').
    # shellcheck disable=SC2086
    put_levels "$VGRP" ${BEFORE//,/ }
    [ "$CODE" = "200" ] && [ "$(group_levels_of "$VGRP")" = "$BEFORE" ] && note "V's group restored to $BEFORE" || bad "restore V's group -> $CODE"
  fi
fi

# ── 5: workflow step level ──────────────────────────────────────────────────
hdr "5 — workflow step level: an author holding {B} cannot put a step at A, even under a B workflow"
q "DELETE FROM workflows WHERE name LIKE '$WF_PREFIX-%-$RID';" >/dev/null
api "$JAU" POST /api/workflows "$(wf_body "$WF_PREFIX-okb-$RID" PROTECTED_B PROTECTED_B)"
[ "$CODE" = "201" ] && ok "POSITIVE: AU's workflow at PROTECTED_B with a step at PROTECTED_B -> 201" || bad "B/B workflow -> $CODE $BODY"
api "$JAU" POST /api/workflows "$(wf_body "$WF_PREFIX-oklow-$RID" PROTECTED_B "$LOW")"
[ "$CODE" = "201" ] && ok "POSITIVE: a step at the lowest level ($LOW, held by everyone) -> 201" || bad "B/$LOW workflow -> $CODE $BODY"
W=$(wm)
api "$JAU" POST /api/workflows "$(wf_body "$WF_PREFIX-refa-$RID" PROTECTED_B PROTECTED_A)"
[ "$CODE" = "422" ] && [ "$(jget detail <<<"$BODY")" = "classification not available" ] \
  && ok "a step at PROTECTED_A (below the workflow's B, but NOT held) -> 422 \"classification not available\"" || bad "B/A workflow -> $CODE $BODY"
[ "$(q "SELECT count(*) FROM workflows WHERE name = '$WF_PREFIX-refa-$RID';")" = "0" ] && ok "the refused workflow wrote no row" || bad "the refused workflow left a row"
[ "$(aud "$W" "action='workflow.denied' AND NOT success AND detail->>'reason'='classification not available' AND detail->>'requested_classification'='PROTECTED_A'")" -ge 1 ] \
  && ok "audited: workflow.denied, classification not available, PROTECTED_A (id watermark)" || bad "no workflow.denied row for the A step"

# ── 6: agent level set ──────────────────────────────────────────────────────
hdr "6 — agent level set: an {A, B} editor makes an {A, B} agent; a {B} editor cannot give an agent A"
q "DELETE FROM agents WHERE name LIKE 'zz-smoke-ac3b-agent-%-$RID';" >/dev/null
api "$JUP" POST /api/agents "$(agent_body "$AGENT_AB" PROTECTED_A PROTECTED_B)"
AGID=$(jget id <<<"$BODY")
[ "$CODE" = "201" ] && ok "UP creates $AGENT_AB with levels [PROTECTED_A, PROTECTED_B] -> 201" || bad "UP agent create -> $CODE $BODY"
[ "$(agent_levels_api "$JUP" "$AGENT_AB")" = "PROTECTED_A,PROTECTED_B" ] && [ "$(agent_levels_db "$AGENT_AB")" = "PROTECTED_A,PROTECTED_B" ] \
  && ok "GET /api/agents shows levels PROTECTED_A,PROTECTED_B (agent_levels agrees)" || bad "agent levels: api '$(agent_levels_api "$JUP" "$AGENT_AB")', db '$(agent_levels_db "$AGENT_AB")'"
[ "$(q "SELECT c.code FROM agents a JOIN classifications c ON c.id = a.clearance_id WHERE a.name = '$AGENT_AB';")" = "PROTECTED_B" ] \
  && ok "its display level (clearance_id) is the most sensitive held, PROTECTED_B" || bad "clearance_id not PROTECTED_B"
if [ -n "$AGID" ] && [ "$AGID" != "ERR" ]; then
  api "$JUP" PATCH "/api/agents/$AGID" '{"levels":["PROTECTED_A"]}'
  [ "$CODE" = "200" ] && [ "$(agent_levels_api "$JUP" "$AGENT_AB")" = "PROTECTED_A" ] \
    && ok "PATCH levels [PROTECTED_A] -> 200; GET shows PROTECTED_A only (a set, not a ladder)" || bad "PATCH levels -> $CODE $BODY; api '$(agent_levels_api "$JUP" "$AGENT_AB")'"
fi
api "$JAU" POST /api/agents "$(agent_body "$AGENT_B" PROTECTED_B)"
[ "$CODE" = "201" ] && [ "$(agent_levels_api "$JAU" "$AGENT_B")" = "PROTECTED_B" ] \
  && ok "POSITIVE: AU (holds B) creates an agent with levels [PROTECTED_B] -> 201" || bad "AU B agent -> $CODE $BODY"
W=$(wm)
api "$JAU" POST /api/agents "$(agent_body "$AGENT_NEG" PROTECTED_A)"
[ "$CODE" = "403" ] && [ "$(jget detail <<<"$BODY")" = "agent ceiling above your clearance" ] \
  && ok "AU sends levels [PROTECTED_A] -> 403 \"agent ceiling above your clearance\"" || bad "AU A agent -> $CODE $BODY"
api "$JAU" POST /api/agents "$(agent_body "$AGENT_NEG" PROTECTED_A PROTECTED_B)"
[ "$CODE" = "403" ] && ok "AU sends levels [PROTECTED_A, PROTECTED_B] -> 403 (one unheld level refuses the set)" || bad "AU A+B agent -> $CODE $BODY"
[ "$(agent_levels_api "$JUP" "$AGENT_NEG")" = "MISSING" ] && [ "$(q "SELECT count(*) FROM agents WHERE name = '$AGENT_NEG';")" = "0" ] \
  && ok "the refused agent wrote no row" || bad "the refused agent left a row"
[ "$(aud "$W" "action='agent.created' AND NOT success AND target_id='$AGENT_NEG' AND detail->>'reason'='ceiling above creator clearance' AND detail->>'requested'='PROTECTED_A'")" -ge 1 ] \
  && ok "audited: agent.created refused, ceiling above creator clearance, PROTECTED_A (id watermark)" || bad "no agent.created refusal row"

# ── 7: no warning ───────────────────────────────────────────────────────────
hdr "7 — no warning: a B-only role carries no gap warning (Tery removed it)"
put_levels "$VGRP" PROTECTED_B
[ "$CODE" = "200" ] && ! grep -qiE 'intended|warn' <<<"$BODY" && ok "PUT /levels {PROTECTED_B} -> 200; the response has no warning text" || bad "PUT /levels -> $CODE $BODY"
api "$JADM" GET /api/groups
ROW=$(python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
m=[g for g in d.get("groups",[]) if g.get("id")==sys.argv[1]]
print(json.dumps({"top": sorted(d), "row": m[0] if m else None}))' "$VGRP" <<<"$BODY")
[ "$CODE" = "200" ] && [ "$(jget row.levels <<<"$ROW" | python3 -c 'import json,sys;print(",".join(l["code"] for l in json.load(sys.stdin)))' 2>/dev/null)" = "PROTECTED_B" ] \
  && ok "POSITIVE: GET /api/groups returns V's group with levels [PROTECTED_B] (the response is real)" || bad "GET /api/groups -> $CODE; V's row: $(jget row <<<"$ROW")"
[ "$(jget top <<<"$ROW")" = '["groups", "permission_catalog"]' ] \
  && ok "top-level keys are only groups, permission_catalog (no warnings field)" || bad "top-level keys: $(jget top <<<"$ROW")"
! grep -qiE 'intended|warn' <<<"$(jget row <<<"$ROW")" && ok "V's group row has no field or text resembling a warning (\"intended\"/\"warn\")" || bad "V's group row: $(jget row <<<"$ROW")"

if [ "${KEEP:-0}" = 1 ]; then
  hdr "HAND CHECK — fixture kept (KEEP=1)"
  note "V ($V) holds {PROTECTED_B}: sees '$DISP_B', not '$DISP_A'. UP ($UP) sees both. (smoke password: handoff §3)"
  [ -n "$HID_BY_ME" ] && note "$HID_BY_ME is still HIDDEN (the run did not reach the unhide); CLEANUP_ONLY unhides it"
  note "then remove it: CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac3b.sh"
fi

hdr "RESULT"
echo "log: $LOG"
if [ "$FAIL" -eq 0 ]; then echo "WP-AC3b checkpoint PASSED"; else echo "WP-AC3b checkpoint FAILED ($FAIL)"; exit 1; fi
