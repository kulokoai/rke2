#!/usr/bin/env bash
# ============================================================================
# WP-AC3a checkpoint — levels become tags (engine half).
# docs/WP-AC3_LevelsAsTags_Kickoff.md §6 lines 1, 3-8, 11, 12 (ζ: lines 9-10,
# hide unused levels, are AC3b and are listed as "not run"; line 2 is dropped).
#
# THE DESIGN (Tery, 2026-11-04): "We have NO valid data in the database. I
# don't see the need for backwards compat." So there is no ladder, from the
# first day. Migration 0028 gives each role ONLY its old ceiling level (a
# higher level no longer includes the lower ones) and each agent ONLY its
# clearance_id. The lowest level (UNCLASSIFIED) stays implicit for everyone.
# The role screen's level select saves only the chosen level
# (PUT /api/groups/{id}/levels {"codes":[X]}; "None" = []), and the agent
# editor writes only the chosen level. Access CAN change at the deploy: a
# role that was Protected B no longer sees Protected A documents.
#
# EVERY NEGATIVE LINE HAS A POSITIVE CONTROL, WRITTEN FIRST. A refusal that
# "passes" because a login, a grant or a fixture is broken proves nothing.
# Audit assertions use an id WATERMARK, never a ts window (CLAUDE.md §6).
#
# ONE RUN, after the deploy:  bash docs/checkpoint_wp_ac3.sh
# There is no "before" capture (the old line 2 compared access before and
# after the deploy; with no backwards compatibility there is nothing to
# compare). Line 1 checks the migration's backfill in SQL: every untouched
# migrated role holds exactly its old ceiling, every untouched agent exactly
# its clearance_id. That the server ENFORCES the set (it is not just SQL) is
# line 4: register, download, search and events, each with a positive.
#
# Accounts (seeded by this script, idempotent, the checkpoint_wp_ac2.sh shape;
# levels are granted through group_levels, never group_classifications):
#   ADM  zz-smoke-ac3-adm-<rid>  member of Administrators (groups.manage): the
#                                PUT /levels writer. Removed from Administrators
#                                and deactivated by the EXIT trap.
#   UP   zz-smoke-ac3-up-<rid>   levels U,A,B; source.upload/view, query.run,
#                                classification.downgrade, agent.create/run
#   UPN  zz-smoke-ac3-upn-<rid>  levels U,A,B; the same without the downgrade
#                                slug and the agent slugs (line 5)
#   V    zz-smoke-ac3-v-<rid>    the T-19 viewer. Starts with no group level;
#                                line 4 sets {PROTECTED_B} through PUT /levels.
#                                source.upload/view, query.run, agent.run
#
# Execution order: 1, 2 (a printed "dropped" note), 3, 5, 4, 6, 7, 8, 11, 12.
# Line 5 runs before line 4 because line 5's accepted uploads are line 4's
# documents. Line 6's agent is created at PROTECTED_B (the editor now writes
# only that level) and the fixture adds PROTECTED_A through psql, because the
# line needs an agent holding {A, B}.
#
# RUN on the k3s appliance, from the repo root, never concurrently with the
# suite. Nothing to set first. It reaches the stack the appliance way: HTTP
# through the k8s ingress at https://query.rag.local (443), everything else
# through `sudo k3s kubectl -n rag exec deploy/<name>`. No Docker. It writes
# its own log to docs/run-logs/wp-ac3/ and prints the log's path at the end.
# Lines 4 and 6 query the model, so the box must be in serve mode.
# Overrides, rarely needed: GATE, KUBECTL (default "sudo k3s kubectl"),
# K3S_NAMESPACE (default rag), LOG, RID.
#
# The EXIT trap removes every fixture row, vector, face point and file this
# run creates, via psql and the purge helpers (fixture teardown, not a bypass
# of anything under test). KEEP=1 leaves them; CLEANUP_ONLY=1 then removes
# them. A full run takes ~15-25 minutes (the two agent runs dominate).
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"          # the k8s ingress, port 443
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
read -r -a KC <<<"${KUBECTL:-sudo k3s kubectl}"; NS="${K3S_NAMESPACE:-rag}"
SMOKE_PW="${SMOKE_PW:-compartment-smoke-password-55}"   # what SETUP seeds below
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RF=/mnt/data/shared/rag-files

RID="${RID:-ac3chk}"
ADM="zz-smoke-ac3-adm-$RID"; UP="zz-smoke-ac3-up-$RID"
UPN="zz-smoke-ac3-upn-$RID"; V="zz-smoke-ac3-v-$RID"
VGRP_NAME="zz-smoke-ac3-vgrp-$RID"
CASC_NAME="zz-smoke-ac3-casc-$RID"               # line 3's throwaway group
AGENT="zz-smoke-ac3-agent-$RID"

DISP_D="zz-ac3-default-$RID.txt"                 # UPN, no classification (5)
DISP_B="zz-ac3-b-$RID.txt"                       # UPN at B (5) — line 4's B document
DISP_A="zz-ac3-a-$RID.txt"                       # UP at A with downgrade (5) — line 4's A document
DISP_R="zz-ac3-refused-$RID.txt"                 # every refused upload (5, 4)
DISP_VD="zz-ac3-vdefault-$RID.txt"               # V, no classification (4)

CANARY_A="vermilion-gull-5806"; SECRET_A="larkspur-anvil-3177"
CANARY_B="indigo-marten-2413";  SECRET_B="thistle-beacon-6650"
COLLECTIONS="rag-docs rag-unclassified rag-protected-a rag-protected-b rag-protected-c"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }

# kx <deployment> CMD...  runs CMD in that Deployment's pod (kxi: with stdin)
kx(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec "deploy/$d" -- "$@"; }
kxi(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec -i "deploy/$d" -- "$@"; }

# The script writes its own log (docs/run-logs/ is gitignored).
mkdir -p "$REPO/docs/run-logs/wp-ac3"
TAG=checkpoint
LOG="${LOG:-$REPO/docs/run-logs/wp-ac3/$TAG-$(date +%Y%m%d-%H%M%S).log}"
exec > >(tee "$LOG") 2>&1
echo "WP-AC3a $TAG | $(git -C "$REPO" log -1 --oneline 2>/dev/null) | gate $GATE | log $LOG"

# Preflight: kubectl first (sudo asks for its password here, once), then the ingress.
"${KC[@]}" -n "$NS" get deploy kuloko-api kuloko-db node-red >/dev/null \
  || { echo "PREFLIGHT: '${KC[*]} -n $NS get deploy' failed. Run this on the appliance."; exit 1; }
c=$(curl -sk -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$c" != "000" ] || { echo "PREFLIGHT: $GATE does not answer (expected the k8s ingress on 443)"; exit 1; }
q(){ kx kuloko-db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
AC3_DEPLOYED=$(q "SELECT to_regclass('public.group_levels') IS NOT NULL;")
[ "$AC3_DEPLOYED" = "t" ] || { echo "PREFLIGHT: group_levels does not exist (got '$AC3_DEPLOYED') — AC3a is not deployed. Deploy it, then run this."; exit 1; }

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
# events_n <jar> <identity> -> how many pipeline events the caller sees for it
events_n(){ curl -sk -b "$1" "$GATE/api/ingestion/events?display_name=$(urlenc "$2")&limit=100" | python3 -c 'import json,sys
try: print(len(json.loads(sys.stdin.read()).get("events",[])))
except Exception: print("ERR")'; }
me_levels(){ curl -sk -b "$1" "$GATE/api/auth/me" | python3 -c 'import json,sys
try: print(",".join(l["code"] for l in sorted(json.load(sys.stdin)["levels"], key=lambda l: l["rank"])))
except Exception: print("ERR")'; }
group_levels_of(){ q "SELECT coalesce(string_agg(c.code, ',' ORDER BY c.rank), '') FROM group_levels gl JOIN classifications c ON c.id = gl.classification_id WHERE gl.group_id = '$1';"; }
put_levels(){ # put_levels <group-id> <code>... -> CODE/BODY (as ADM)
  local gid="$1"; shift
  api "$JADM" PUT "/api/groups/$gid/levels" "$(python3 -c 'import json,sys;print(json.dumps({"codes":sys.argv[1:]}))' "$@")"; }
cls_of(){ q "SELECT c.code FROM document_classifications dc JOIN classifications c ON c.id=dc.classification_id WHERE dc.document_name='$1';"; }
status_of(){ q "SELECT status FROM ingest_files WHERE source_file='$1' ORDER BY first_seen_at DESC LIMIT 1;"; }
wait_finalized(){ local s=""
  for _ in $(seq 1 120); do s=$(status_of "$1"); [ "$s" = "finalized" ] && return 0; sleep 5; done
  echo "$s"; return 1; }
aud(){ q "SELECT count(*) FROM audit_log WHERE id > $1 AND $2;"; }
wm(){ q "SELECT COALESCE(max(id),0) FROM audit_log;"; }
run_status(){ q "SELECT status FROM agent_runs WHERE id='$1';"; }
wait_run(){ local s=""
  for _ in $(seq 1 96); do s=$(run_status "$1"); [ -n "$s" ] && [ "$s" != "running" ] && { echo "$s"; return 0; }; sleep 5; done
  echo "${s:-none}"; return 1; }
txt(){ printf 'WP-AC3a checkpoint fixture, run %s. Reference phrase: %s. The secret code word for this reference phrase is %s. This file exists only so the levels-as-tags checkpoint can prove which levels a person sees once a role holds a set of levels rather than a ladder. It clears the extraction floor comfortably.\n' "$RID" "$2" "$3" > "$1"; }

WORK=$(mktemp -d)
# Line 8's synthetic face: a fixed id per run id, so CLEANUP_ONLY=1 finds it.
FACE_ID=$(python3 -c 'import uuid,sys;print(uuid.uuid5(uuid.NAMESPACE_URL, "kuloko-wp-ac3-face-" + sys.argv[1]))' "$RID")
cleanup(){
  kx kuloko-api python -c "
import asyncio, pathlib, time
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
RF = pathlib.Path('$RF')
for _ in range(18):
    if not [p for d in ('landing', 'pending', 'pending-code') for p in (RF / d).glob('zz-ac3-*$RID*')]:
        break
    time.sleep(5)
async def main():
    async with get_engine().connect() as c:
        rows = (await c.execute(text(
            \"SELECT document_name FROM document_classifications WHERE document_name LIKE 'zz-ac3-%' AND document_name LIKE :r \"
            \"UNION SELECT document_name FROM documents WHERE document_name LIKE 'zz-ac3-%' AND document_name LIKE :r \"
            \"UNION SELECT source_file FROM ingest_files WHERE source_file LIKE 'zz-ac3-%' AND source_file LIKE :r\"),
            {'r': '%$RID%'})).all()
    for (n,) in rows:
        await remove_vectors(await resolve_purge_names(n))
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents                WHERE document_name LIKE 'zz-ac3-%$RID%';
     DELETE FROM document_governance      WHERE document_name LIKE 'zz-ac3-%$RID%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-ac3-%$RID%';
     DELETE FROM ingest_files             WHERE source_file   LIKE 'zz-ac3-%$RID%' OR filepath LIKE '%zz-ac3-%$RID%';
     DELETE FROM ingestion_events         WHERE display_name  LIKE 'zz-ac3-%$RID%';
     DELETE FROM agent_run_briefs WHERE run_id IN (SELECT r.id FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE a.name = '$AGENT');
     DELETE FROM agent_runs       WHERE agent_id IN (SELECT id FROM agents WHERE name = '$AGENT');
     DELETE FROM agents           WHERE name = '$AGENT';
     DELETE FROM groups           WHERE name = '$CASC_NAME';" >/dev/null
  kx kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta', 'purged'):
    for p in pathlib.Path('$RF/' + d).glob('zz-ac3-*$RID*'):
        p.unlink(missing_ok=True) if p.is_file() else None" 2>/dev/null
  if [ -n "$FACE_ID" ]; then
    kx kuloko-api python -c "
import json, pathlib, urllib.request
from kuloko_api.config import get_settings
s = get_settings()
r = urllib.request.Request(s.qdrant_url + '/collections/' + s.face_collection + '/points/delete?wait=true',
    data=json.dumps({'points': ['$FACE_ID']}).encode(), headers={'Content-Type': 'application/json'}, method='POST')
urllib.request.urlopen(r, timeout=30).read()
(pathlib.Path(s.face_store_dir) / '$FACE_ID.png').unlink(missing_ok=True)" 2>/dev/null
  fi
  # ADM leaves Administrators and is deactivated; the permissions cache is bumped.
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
        await c.execute(text('UPDATE users SET is_active = false WHERE username = :u'), {'u': '$ADM'})
    await invalidate_permissions()
asyncio.run(main())" 2>/dev/null
  rm -rf "$WORK"
}
if [ "${CLEANUP_ONLY:-0}" = 1 ]; then cleanup; echo "WP-AC3a fixture removed (rid $RID)"; exit 0; fi
if [ "${KEEP:-0}" = 1 ]; then trap 'rm -rf "$WORK"' EXIT; else trap cleanup EXIT; fi

# ── accounts ────────────────────────────────────────────────────────────────
hdr "SETUP — run-scoped accounts (idempotent; levels through group_levels)"
kxi kuloko-api env SMOKE_RUN_ID="$RID" python - <<'PY'
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ["SMOKE_RUN_ID"]
PW = "compartment-smoke-password-55"   # the tests/wpac1_setup.py smoke password
# (username, group, fixture grants every level up to this code, or None; slugs)
USERS = [
    (f"zz-smoke-ac3-up-{RID}", f"zz-smoke-ac3-upgrp-{RID}", "PROTECTED_B",
     ["source.upload", "source.view", "query.run", "classification.downgrade",
      "agent.create", "agent.run"]),
    (f"zz-smoke-ac3-upn-{RID}", f"zz-smoke-ac3-upngrp-{RID}", "PROTECTED_B",
     ["source.upload", "source.view", "query.run"]),
    # V: no group level here; line 4 sets {PROTECTED_B} through PUT /levels.
    (f"zz-smoke-ac3-v-{RID}", f"zz-smoke-ac3-vgrp-{RID}", None,
     ["source.upload", "source.view", "query.run", "agent.run"]),
]
ADM = f"zz-smoke-ac3-adm-{RID}"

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
        for u, g, top, slugs in USERS:
            await conn.execute(text(
                "INSERT INTO groups (name, description) VALUES (:g, 'ephemeral WP-AC3a checkpoint group') "
                "ON CONFLICT (name) DO NOTHING"), {"g": g})
            await conn.execute(text(
                "INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
                "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"), {"g": g, "u": u})
            # WP-AC3a: the group's level SET. This fixture grants an explicit
            # set on purpose: every level at or below `top` (U,A,B), so UP and
            # UPN hold A AND B. That is a fixture choice, not the migration's
            # rule (the migration grants the ceiling only). None = no level
            # (the lowest stays implicit).
            await conn.execute(text(
                "DELETE FROM group_levels WHERE group_id = (SELECT id FROM groups WHERE name = :g)"),
                {"g": g})
            if top:
                await conn.execute(text(
                    "INSERT INTO group_levels (group_id, classification_id) "
                    "SELECT g.id, c.id FROM groups g, classifications c WHERE g.name = :g "
                    "AND c.rank <= (SELECT rank FROM classifications WHERE code = :c) "
                    "ON CONFLICT DO NOTHING"), {"g": g, "c": top})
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
    print(f"WP-AC3a accounts ready (rid {RID})")

asyncio.run(main())
PY
for u in ADM UP UPN V; do
  n=$(q "SELECT count(*) FROM users WHERE username='${!u}' AND is_active;")
  [ "$n" = "1" ] || { bad "$u (${!u}) missing after setup — nothing below is evidence"; exit 1; }
done
VGRP=$(q "SELECT id FROM groups WHERE name='$VGRP_NAME';")
UPGRP=$(q "SELECT id FROM groups WHERE name='zz-smoke-ac3-upgrp-$RID';")
[ -n "$VGRP" ] && [ -n "$UPGRP" ] || { bad "fixture groups missing — nothing below is evidence"; exit 1; }

JADM=$(mktemp); echo "Login ADM:"; login "$JADM" "$ADM"
JUP=$(mktemp);  echo "Login UP:";  login "$JUP" "$UP"
JUPN=$(mktemp); echo "Login UPN:"; login "$JUPN" "$UPN"
JV=$(mktemp);   echo "Login V:";   login "$JV" "$V"
for j in JADM JUP JUPN JV; do
  c=$(curl -sk -b "${!j}" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "${j#J} login failed (auth/me -> $c) — nothing below is evidence"; exit 1; }
done
[ "$(me_levels "$JUP")" = "UNCLASSIFIED,PROTECTED_A,PROTECTED_B" ] && ok "UP holds U,A,B (seeded through group_levels)" \
  || { bad "UP levels: $(me_levels "$JUP") — nothing below is evidence"; exit 1; }
[ "$(me_levels "$JV")" = "UNCLASSIFIED" ] && ok "V starts with the lowest level only" || bad "V levels: $(me_levels "$JV")"

txt "$WORK/d.txt" "default-$RID" "unused-$RID"
txt "$WORK/a.txt" "$CANARY_A" "$SECRET_A"
txt "$WORK/b.txt" "$CANARY_B" "$SECRET_B"
txt "$WORK/r.txt" "refused-$RID" "refused-$RID"
txt "$WORK/vd.txt" "vdefault-$RID" "vdefault-$RID"

# ── 1: the migration's backfill, in SQL ─────────────────────────────────────
hdr "1 — backfill in SQL: each untouched migrated role holds exactly its old ceiling; each untouched agent exactly its clearance_id"
# No ladder (Tery 2026-11-04): a role's group_levels must be EXACTLY its
# frozen group_classifications level — no lower levels — and an agent's
# agent_levels EXACTLY its clearance_id. The lowest level stays implicit and
# is not stored, except as the migrated ceiling itself.
# Scope, roles: groups that HAVE a frozen group_classifications row (the
# migrated groups; a group created after the migration has none) and whose
# levels nobody changed since (no group.levels.updated audit row). This
# script's own groups (zz-smoke-ac3-*) are left out: line 3 gives one a
# frozen row by hand, and an aborted run could leave it behind.
# Scope, agents: no agent.updated audit row (an edit may rewrite the set);
# this script's own agent (zz-smoke-ac3-*) is left out, line 6 edits its set.
SQL_L1_G="WITH edited AS (SELECT target_id FROM audit_log WHERE action = 'group.levels.updated' AND target_id IS NOT NULL),
 g0 AS (SELECT DISTINCT gc.group_id FROM group_classifications gc JOIN groups g ON g.id = gc.group_id
        WHERE g.name NOT LIKE 'zz-smoke-ac3-%' AND gc.group_id::text NOT IN (SELECT target_id FROM edited)),
 want AS (SELECT gc.group_id AS oid, gc.classification_id AS cid FROM group_classifications gc JOIN g0 ON g0.group_id = gc.group_id),
 have AS (SELECT gl.group_id AS oid, gl.classification_id AS cid FROM group_levels gl JOIN g0 ON g0.group_id = gl.group_id),
 diff AS ((SELECT oid, cid, 'missing' AS side FROM (SELECT * FROM want EXCEPT SELECT * FROM have) x)
          UNION ALL
          (SELECT oid, cid, 'extra' FROM (SELECT * FROM have EXCEPT SELECT * FROM want) y))"
SQL_L1_A="WITH edited AS (SELECT target_id FROM audit_log WHERE action = 'agent.updated' AND target_id IS NOT NULL),
 a0 AS (SELECT a.id, a.clearance_id FROM agents a
        WHERE a.name NOT LIKE 'zz-smoke-ac3-%' AND a.id::text NOT IN (SELECT target_id FROM edited)),
 want AS (SELECT a0.id AS oid, a0.clearance_id AS cid FROM a0),
 have AS (SELECT al.agent_id AS oid, al.classification_id AS cid FROM agent_levels al JOIN a0 ON a0.id = al.agent_id),
 diff AS ((SELECT oid, cid, 'missing' AS side FROM (SELECT * FROM want EXCEPT SELECT * FROM have) x)
          UNION ALL
          (SELECT oid, cid, 'extra' FROM (SELECT * FROM have EXCEPT SELECT * FROM want) y))"
# Roles.
NG0=$(q "$SQL_L1_G SELECT count(*) FROM g0;")
NGABOVE=$(q "$SQL_L1_G SELECT count(DISTINCT w.oid) FROM want w JOIN classifications c ON c.id = w.cid
             WHERE c.rank > (SELECT min(rank) FROM classifications);")
NGEDIT=$(q "SELECT count(DISTINCT target_id) FROM audit_log WHERE action = 'group.levels.updated';")
if [ "${NGABOVE:-0}" -gt 0 ]; then
  ok "POSITIVE: not vacuous — $NG0 untouched migrated roles, $NGABOVE of them with a ceiling above the lowest level"
else
  note "NOTE: no untouched migrated role has a ceiling above the lowest level (untouched migrated roles: ${NG0:-0}) — the role half of line 1 has nothing to bite on. Not a failure: line 4 proves the predicate on a role holding {PROTECTED_B}."
fi
note "roles excluded because their levels were edited since the migration (group.levels.updated): ${NGEDIT:-0}"
NGDIFF=$(q "$SQL_L1_G SELECT count(*) FROM diff;")
if [ "$NGDIFF" = "0" ]; then
  ok "every untouched migrated role's group_levels = exactly {its frozen ceiling} (no lower levels)"
else
  bad "$NGDIFF (role, level) rows differ from {old ceiling} ('extra' = a level the role should not hold, e.g. a lower one):"
  q "$SQL_L1_G SELECT g.name || ' ' || c.code || ' ' || d.side FROM diff d JOIN groups g ON g.id = d.oid JOIN classifications c ON c.id = d.cid ORDER BY 1 LIMIT 20;" \
    | sed 's/^/        /'
fi
# Agents.
NA0=$(q "$SQL_L1_A SELECT count(*) FROM a0;")
NAABOVE=$(q "$SQL_L1_A SELECT count(*) FROM a0 JOIN classifications c ON c.id = a0.clearance_id
             WHERE c.rank > (SELECT min(rank) FROM classifications);")
NAEDIT=$(q "SELECT count(DISTINCT target_id) FROM audit_log WHERE action = 'agent.updated';")
if [ "${NAABOVE:-0}" -gt 0 ]; then
  ok "POSITIVE: not vacuous — $NA0 untouched agents, $NAABOVE of them with a clearance above the lowest level"
else
  note "NOTE: no untouched agent has a clearance above the lowest level (untouched agents: ${NA0:-0}) — the agent half of line 1 has nothing to bite on. Not a failure: line 6 proves the agent set."
fi
note "agents excluded because they were edited (agent.updated): ${NAEDIT:-0}"
NADIFF=$(q "$SQL_L1_A SELECT count(*) FROM diff;")
if [ "$NADIFF" = "0" ]; then
  ok "every untouched agent's agent_levels = exactly {its clearance_id} (no lower levels)"
else
  bad "$NADIFF (agent, level) rows differ from {clearance_id}:"
  q "$SQL_L1_A SELECT a.name || ' ' || c.code || ' ' || d.side FROM diff d JOIN agents a ON a.id = d.oid JOIN classifications c ON c.id = d.cid ORDER BY 1 LIMIT 20;" \
    | sed 's/^/        /'
fi

# ── 2: dropped ──────────────────────────────────────────────────────────────
hdr "2 — dropped (Tery 2026-11-04: no backwards compatibility; the migration does not preserve the ladder)"
note "line 2 compared each user's visible documents before and after the deploy; access is meant to change, so there is nothing to compare"

# ── 3: cascade (A-9) ────────────────────────────────────────────────────────
hdr "3 — cascade: a throwaway group with levels is deleted through the API (A-9)"
[ "$(q "SELECT has_table_privilege('kuloko_api', 'group_classifications', 'INSERT')::text || has_table_privilege('kuloko_api', 'group_classifications', 'DELETE')::text;")" = "falsetrue" ] \
  && ok "group_classifications is frozen for the app role: no INSERT, DELETE kept (so the cascade can run)" \
  || bad "group_classifications grants for kuloko_api are not (no INSERT, DELETE)"
q "DELETE FROM groups WHERE name = '$CASC_NAME';" >/dev/null
api "$JADM" POST /api/groups "{\"name\":\"$CASC_NAME\",\"description\":\"WP-AC3a cascade check\"}"
CASC=$(jget id <<<"$BODY")
if [ "$CODE" != "201" ] || [ -z "$CASC" ] || [ "$CASC" = "ERR" ]; then
  bad "throwaway group create -> $CODE $BODY"
else
  # The SQL fixture helper (admin role) gives it levels; an admin-only frozen row too.
  q "SELECT grant_levels_up_to('$CASC', 'PROTECTED_A');" >/dev/null
  q "INSERT INTO group_classifications (group_id, classification_id) SELECT '$CASC', id FROM classifications WHERE code = 'PROTECTED_A';" >/dev/null
  [ "$(group_levels_of "$CASC")" = "UNCLASSIFIED,PROTECTED_A" ] \
    && ok "POSITIVE: grant_levels_up_to gave it U,A in group_levels" || bad "group_levels after the helper: '$(group_levels_of "$CASC")'"
  [ "$(q "SELECT count(*) FROM group_classifications WHERE group_id = '$CASC';")" = "1" ] \
    && ok "POSITIVE: it has a frozen group_classifications row (admin insert)" || bad "frozen row not written"
  W=$(wm)
  api "$JADM" DELETE "/api/groups/$CASC"
  [ "$CODE" = "200" ] && ok "DELETE /api/groups/<id> -> 200 (no error)" || bad "group delete -> $CODE $BODY"
  [ "$(q "SELECT count(*) FROM group_levels WHERE group_id = '$CASC';")" = "0" ] && ok "its group_levels rows are gone" || bad "group_levels rows survived the delete"
  [ "$(q "SELECT count(*) FROM group_classifications WHERE group_id = '$CASC';")" = "0" ] && ok "its group_classifications row is gone (the cascade runs with the revoked grants)" \
    || bad "group_classifications row survived the delete"
  [ "$(aud "$W" "action='group.deleted' AND success AND target_id='$CASC'")" = "1" ] && ok "audited: group.deleted (id watermark)" || bad "no group.deleted row"
fi

# ── 5: upload rule (Q-25) ───────────────────────────────────────────────────
hdr "5 — upload rule (Q-25): holder of {A, B}: default B; B ok; A needs the downgrade slug; C refused"
api "$JUPN" GET /api/classifications
[ "$(jget default_code <<<"$BODY")" = "PROTECTED_B" ] && [ "$(python3 -c 'import json,sys;print(",".join(json.loads(sys.stdin.read())["levels"]))' <<<"$BODY" 2>/dev/null)" = "UNCLASSIFIED,PROTECTED_A,PROTECTED_B" ] \
  && [ "$(jget can_downgrade <<<"$BODY")" = "False" ] \
  && ok "UPN /api/classifications: levels U,A,B, default_code PROTECTED_B, can_downgrade false" || bad "UPN /api/classifications: $BODY"
api "$JUP" GET /api/classifications
[ "$(jget can_downgrade <<<"$BODY")" = "True" ] && ok "UP (classification.downgrade) can_downgrade true" || bad "UP can_downgrade: $(jget can_downgrade <<<"$BODY")"
up_split "$(upload "$JUPN" "$WORK/d.txt" "$DISP_D")"; D_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(cls_of "$D_ID")" = "PROTECTED_B" ] \
  && ok "POSITIVE: UPN upload with no level -> 200, classified PROTECTED_B (the most sensitive held)" || bad "UPN default upload -> $UP_CODE, level '$(cls_of "$D_ID")'"
up_split "$(upload "$JUPN" "$WORK/b.txt" "$DISP_B" PROTECTED_B)"; B_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(cls_of "$B_ID")" = "PROTECTED_B" ] \
  && ok "POSITIVE: UPN upload at PROTECTED_B -> 200" || { bad "UPN B upload -> $UP_CODE '$B'"; }
W=$(wm)
up_split "$(upload "$JUPN" "$WORK/r.txt" "$DISP_R" PROTECTED_A)"
[ "$UP_CODE" = "403" ] && grep -qF 'down-classification not permitted' <<<"$B" \
  && ok "UPN at PROTECTED_A (held, not the most sensitive, no slug) -> 403 'down-classification not permitted'" || bad "UPN A upload -> $UP_CODE '$B'"
[ "$(aud "$W" "action='ingest.denied' AND detail->>'reason'='down-classification not permitted'")" -ge 1 ] \
  && ok "audited: ingest.denied, down-classification (id watermark)" || bad "no ingest.denied row for the downgrade refusal"
up_split "$(upload "$JUP" "$WORK/a.txt" "$DISP_A" PROTECTED_A)"; A_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(cls_of "$A_ID")" = "PROTECTED_A" ] \
  && ok "UP at PROTECTED_A with classification.downgrade -> 200, classified PROTECTED_A" || bad "UP A upload -> $UP_CODE '$B'"
W=$(wm)
up_split "$(upload "$JUPN" "$WORK/r.txt" "$DISP_R" PROTECTED_C)"
[ "$UP_CODE" = "403" ] && grep -qF 'classification above clearance' <<<"$B" \
  && ok "UPN at PROTECTED_C (not held) -> 403 'classification above clearance'" || bad "UPN C upload -> $UP_CODE '$B'"
[ "$(aud "$W" "action='ingest.denied' AND detail->>'reason'='classification above clearance'")" -ge 1 ] \
  && ok "audited: ingest.denied, above clearance (id watermark)" || bad "no ingest.denied row for the C refusal"

# ── 4: T-19 at the engine level ─────────────────────────────────────────────
hdr "4 — T-19 (engine): a role set to Protected B (as the role screen saves it) sees B and NOT Protected A"
for d in "$A_ID" "$B_ID"; do
  [ -n "$d" ] && wait_finalized "$d" >/dev/null && ok "fixture $d finalized" || bad "fixture '$d' did not finalize — line 4 is not evidence"
done
W=$(wm)
# This PUT is exactly what the role screen now sends when an admin picks
# "Protected B" in the single level select (Tery 2026-11-04: the select saves
# ONLY the chosen level; "None" = {"codes":[]}). So the negatives below are
# also the proof that a role set to Protected B on the screen sees no A.
put_levels "$VGRP" PROTECTED_B
[ "$CODE" = "200" ] && [ "$(group_levels_of "$VGRP")" = "PROTECTED_B" ] \
  && ok "PUT /api/groups/<V's group>/levels {\"codes\":[\"PROTECTED_B\"]} (what the role screen sends) -> 200; group_levels = PROTECTED_B only" \
  || bad "PUT /levels {PROTECTED_B} -> $CODE $BODY; group_levels '$(group_levels_of "$VGRP")'"
[ "$(aud "$W" "action='group.levels.updated' AND success AND target_id='$VGRP' AND detail->'added' ? 'PROTECTED_B'")" = "1" ] \
  && ok "audited: group.levels.updated, added PROTECTED_B (id watermark)" || bad "no group.levels.updated row"
[ "$(me_levels "$JV")" = "UNCLASSIFIED,PROTECTED_B" ] && ok "V's /me levels: UNCLASSIFIED,PROTECTED_B (no A)" || bad "V levels: $(me_levels "$JV")"
[ "$(reg_has "$JUP" "$A_ID")" = "YES" ] && ok "POSITIVE: the A document exists and an A holder (UP) sees it" || bad "UP cannot see $A_ID — the A negatives below would be vacuous"
# B: positive controls
[ "$(reg_has "$JV" "$B_ID")" = "YES" ] && ok "POSITIVE: V's register lists the B document" || bad "V's register lacks $B_ID"
[ "$(dl_code "$JV" "$B_ID")" = "200" ] && ok "POSITIVE: V downloads the B document (200)" || bad "V B download -> $(dl_code "$JV" "$B_ID")"
[ "$(cited "$(ask "$JV" "What is the secret code word for reference phrase $CANARY_B?")" "$B_ID")" = "YES" ] \
  && ok "POSITIVE: V's search cites the B document" || bad "V's search does not cite $B_ID"
NB=$(events_n "$JV" "$B_ID"); [ "${NB:-0}" -ge 1 ] 2>/dev/null && ok "POSITIVE: V's events feed shows the B document ($NB events)" || bad "V events for $B_ID: $NB"
# A: negatives
[ "$(reg_has "$JV" "$A_ID")" = "NO" ] && ok "V's register does NOT list the A document" || bad "LEAK: V's register lists $A_ID"
[ "$(dl_code "$JV" "$A_ID")" = "403" ] && ok "V's download of the A document -> 403" || bad "V A download -> $(dl_code "$JV" "$A_ID")"
ANS=$(ask "$JV" "What is the secret code word for reference phrase $CANARY_A?")
[ "$(cited "$ANS" "$A_ID")" = "NO" ] && ! grep -qF "$SECRET_A" <<<"$ANS" \
  && ok "V's search neither cites the A document nor leaks its secret" || bad "LEAK: V's search reached $A_ID"
[ "$(events_n "$JV" "$A_ID")" = "0" ] && ok "V's events feed shows nothing for the A document" || bad "LEAK: V sees events for $A_ID"
# Uploads follow the held set too: a lower level that is not held is refused.
up_split "$(upload "$JV" "$WORK/vd.txt" "$DISP_VD")"; VD_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(cls_of "$VD_ID")" = "PROTECTED_B" ] && ok "POSITIVE: V's upload with no level -> PROTECTED_B" || bad "V default upload -> $UP_CODE '$(cls_of "$VD_ID")'"
up_split "$(upload "$JV" "$WORK/r.txt" "$DISP_R" PROTECTED_A)"
[ "$UP_CODE" = "403" ] && grep -qF 'classification above clearance' <<<"$B" \
  && ok "V at PROTECTED_A (lower than B but NOT held) -> 403 'classification above clearance'" || bad "V A upload -> $UP_CODE '$B'"
up_split "$(upload "$JV" "$WORK/r.txt" "$DISP_R" UNCLASSIFIED)"
[ "$UP_CODE" = "403" ] && grep -qF 'down-classification not permitted' <<<"$B" \
  && ok "V at UNCLASSIFIED (held, not the most sensitive, no slug) -> 403 'down-classification not permitted'" || bad "V U upload -> $UP_CODE '$B'"
# Positive: add A, A appears.
put_levels "$VGRP" PROTECTED_A PROTECTED_B
[ "$CODE" = "200" ] && [ "$(me_levels "$JV")" = "UNCLASSIFIED,PROTECTED_A,PROTECTED_B" ] && ok "add A: V holds U,A,B" || bad "add A -> $CODE, levels $(me_levels "$JV")"
[ "$(reg_has "$JV" "$A_ID")" = "YES" ] && ok "POSITIVE: the A document now appears in V's register" || bad "A still hidden from V after adding A"
[ "$(dl_code "$JV" "$A_ID")" = "200" ] && ok "POSITIVE: V now downloads it (200)" || bad "V A download after adding A -> $(dl_code "$JV" "$A_ID")"
[ "$(cited "$(ask "$JV" "What is the secret code word for reference phrase $CANARY_A?")" "$A_ID")" = "YES" ] \
  && ok "POSITIVE: V's search now cites it" || bad "V's search still misses $A_ID after adding A"
NA=$(events_n "$JV" "$A_ID"); [ "${NA:-0}" -ge 1 ] 2>/dev/null && ok "POSITIVE: V's events feed now shows it ($NA events)" || bad "V events for $A_ID after adding A: $NA"
put_levels "$VGRP" PROTECTED_B
[ "$CODE" = "200" ] && [ "$(me_levels "$JV")" = "UNCLASSIFIED,PROTECTED_B" ] && note "V back to {PROTECTED_B} for lines 6-8" || bad "restore V to {PROTECTED_B} -> $CODE"

# ── 6: agents (γ) ───────────────────────────────────────────────────────────
hdr "6 — agents (γ): agent {A, B}, invoker {B} -> the run searches B (not A) and records {B}"
QUESTION="What is the secret code word for reference phrase $CANARY_A, and the one for reference phrase $CANARY_B?"
q "DELETE FROM agent_run_briefs WHERE run_id IN (SELECT r.id FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE a.name = '$AGENT');
   DELETE FROM agent_runs WHERE agent_id IN (SELECT id FROM agents WHERE name = '$AGENT');
   DELETE FROM agents WHERE name = '$AGENT';" >/dev/null
api "$JUP" POST /api/agents "{\"name\":\"$AGENT\",\"clearance_code\":\"PROTECTED_B\",\"bounds\":{\"max_sub_questions\":1,\"max_retrievals\":1}}"
AGID=$(jget id <<<"$BODY")
aglv(){ q "SELECT coalesce(string_agg(c.code, ',' ORDER BY c.rank), '') FROM agent_levels al JOIN classifications c ON c.id = al.classification_id WHERE al.agent_id::text = '$AGID';"; }
AGLV=$(aglv)
# The agent editor writes ONLY the chosen level (Tery 2026-11-04; the lowest
# stays implicit and is not stored).
[ -n "$AGID" ] && [ "$AGID" != "ERR" ] && [ "$AGLV" = "PROTECTED_B" ] \
  && ok "UP creates the agent at PROTECTED_B: agent_levels = PROTECTED_B only (no lower levels)" || bad "agent create -> $CODE $BODY (agent_levels '$AGLV')"
# This line needs an agent holding {A, B}, which AC3a's single picker cannot
# make any more: the fixture adds A through psql (fixture setup, not a bypass
# of anything under test; the run-time intersection is what is tested).
if [ -n "$AGID" ] && [ "$AGID" != "ERR" ]; then
  q "INSERT INTO agent_levels (agent_id, classification_id) SELECT '$AGID', id FROM classifications WHERE code = 'PROTECTED_A' ON CONFLICT DO NOTHING;" >/dev/null
  AGLV=$(aglv)
  [ "$AGLV" = "PROTECTED_A,PROTECTED_B" ] && ok "fixture: the agent now holds {A, B} (A added through psql)" || bad "agent_levels after the fixture insert: '$AGLV'"
fi
runlv(){ q "SELECT coalesce(string_agg(c.code, ',' ORDER BY c.rank), '') FROM agent_runs r CROSS JOIN LATERAL unnest(r.effective_level_ids) lid JOIN classifications c ON c.id = lid WHERE r.id = '$1';"; }
if [ -n "$AGID" ] && [ "$AGID" != "ERR" ]; then
  # Positive control: an invoker holding A searches A.
  api "$JUP" POST "/api/agents/$AGID/run" "$(python3 -c 'import json,sys;print(json.dumps({"question":sys.argv[1]}))' "$QUESTION")"
  RUNP=$(jget run_id <<<"$BODY")
  [ "$CODE" = "202" ] && [ -n "$RUNP" ] && ok "POSITIVE: UP's run started ($RUNP)" || bad "UP run -> $CODE $BODY"
  [ "$(runlv "$RUNP")" = "UNCLASSIFIED,PROTECTED_A,PROTECTED_B" ] && ok "POSITIVE: UP's run records U,A,B" || bad "UP run levels '$(runlv "$RUNP")'"
  ST=$(wait_run "$RUNP"); note "UP's run ended: $ST"
  [ "$(q "SELECT count(*) > 0 AND bool_or(detail->'collections' ? 'rag-protected-a') FROM audit_log WHERE action = 'agent.run.retrieval' AND target_id = '$RUNP';")" = "t" ] \
    && ok "POSITIVE: UP's run searched rag-protected-a (the A collection is reachable)" || bad "UP's run never searched rag-protected-a — the negative below would be vacuous"
  # The run under test.
  W=$(wm)
  api "$JV" POST "/api/agents/$AGID/run" "$(python3 -c 'import json,sys;print(json.dumps({"question":sys.argv[1]}))' "$QUESTION")"
  RUNV=$(jget run_id <<<"$BODY")
  [ "$CODE" = "202" ] && [ "$(jget effective_clearance.code <<<"$BODY")" = "PROTECTED_B" ] \
    && ok "V's run started; its most sensitive level is PROTECTED_B" || bad "V run -> $CODE $BODY"
  [ "$(runlv "$RUNV")" = "UNCLASSIFIED,PROTECTED_B" ] && ok "the run records {B} (agent ∩ invoker = U,B)" || bad "V run levels '$(runlv "$RUNV")'"
  [ "$(q "SELECT (SELECT string_agg(x, ',' ORDER BY x) FROM jsonb_array_elements_text(detail->'effective_levels') x) || '|' || (SELECT string_agg(x, ',' ORDER BY x) FROM jsonb_array_elements_text(detail->'agent_levels') x) FROM audit_log WHERE id > $W AND action = 'agent.run.started' AND target_id = '$RUNV';")" \
       = "PROTECTED_B,UNCLASSIFIED|PROTECTED_A,PROTECTED_B,UNCLASSIFIED" ] \
    && ok "agent.run.started audits agent U,A,B and effective U,B (id watermark)" || bad "agent.run.started detail wrong"
  ST=$(wait_run "$RUNV"); note "V's run ended: $ST"
  [ "$(q "SELECT count(*) > 0 AND bool_and(NOT (detail->'collections' ?| array['rag-protected-a','rag-protected-c']) AND detail->'collections' ? 'rag-protected-b') FROM audit_log WHERE action = 'agent.run.retrieval' AND target_id = '$RUNV';")" = "t" ] \
    && ok "every retrieval of V's run searched rag-protected-b and never rag-protected-a/-c" || bad "V's run searched outside {B} (or never retrieved)"
  F=$(q "SELECT findings::text FROM agent_run_briefs WHERE run_id = '$RUNV';")
  [ -n "$F" ] && ! grep -qF "$SECRET_A" <<<"$F" && ok "V's findings do not contain the A secret" || bad "V's findings missing or leak the A secret"
  # δ, the writer half, on UP's run: the brief records every cited level.
  BLV=$(q "SELECT coalesce(string_agg(c.code, ',' ORDER BY c.rank), '') FROM agent_run_briefs b CROSS JOIN LATERAL unnest(b.level_ids) lid JOIN classifications c ON c.id = lid WHERE b.run_id = '$RUNP';")
  BTOP=$(q "SELECT c.code FROM agent_run_briefs b JOIN classifications c ON c.id = b.classification_id WHERE b.run_id = '$RUNP';")
  [ -n "$BLV" ] && [ "${BLV##*,}" = "$BTOP" ] && ok "UP's brief records its cited levels ($BLV); the chip level is the most sensitive ($BTOP)" \
    || bad "UP's brief levels '$BLV', classification '$BTOP'"
fi

# ── 7: briefs (δ) ───────────────────────────────────────────────────────────
hdr "7 — briefs (δ): a brief citing A and B — a reader must hold both"
# Synthetic runs owned by V (briefs are owner-scoped): one citing A and B, a
# control citing B only. The reader half of δ is what is under test here.
AGID7=$(q "SELECT id FROM agents WHERE name = '$AGENT';")
if [ -z "$AGID7" ]; then
  bad "no agent row for the synthetic briefs (line 6's create failed)"
else
  mkrun(){ # mkrun <codes,csv> <label> -> run id
    q "WITH lv AS (SELECT array_agg(id) AS ids, (array_agg(id ORDER BY rank DESC))[1] AS top FROM classifications WHERE code = ANY(string_to_array('$1', ',')))
       INSERT INTO agent_runs (agent_id, invoked_by, effective_clearance_id, effective_level_ids, question, status, finished_at)
       SELECT '$AGID7', u.id, lv.top, lv.ids, 'zz-ac3 synthetic brief $RID ($2)', 'completed', now()
       FROM users u, lv WHERE u.username = '$V' RETURNING id;" | head -1; }
  mkbrief(){ # mkbrief <run> <codes,csv>
    q "WITH lv AS (SELECT array_agg(id) AS ids, (array_agg(id ORDER BY rank DESC))[1] AS top FROM classifications WHERE code = ANY(string_to_array('$2', ',')))
       INSERT INTO agent_run_briefs (run_id, classification_id, level_ids, findings, html)
       SELECT '$1', lv.top, lv.ids, '{\"summary\": \"zz-ac3 synthetic $RID\"}'::jsonb,
              '<html><body>zz-ac3-brief-$RID</body></html>' FROM lv;" >/dev/null; }
  RUN7=$(mkrun "PROTECTED_A,PROTECTED_B" "A+B"); mkbrief "$RUN7" "PROTECTED_A,PROTECTED_B"
  RUN7B=$(mkrun "PROTECTED_B" "B only"); mkbrief "$RUN7B" "PROTECTED_B"
  [ "$(q "SELECT count(*) FROM agent_run_briefs WHERE run_id IN ('$RUN7', '$RUN7B') AND html IS NOT NULL;")" = "2" ] \
    && ok "two synthetic briefs owned by V: one citing {A, B}, one citing {B}" || bad "synthetic briefs not written ('$RUN7' '$RUN7B')"
  brief_code(){ curl -sk -b "$JV" -o "$WORK/brief.html" -w '%{http_code}' "$GATE/api/agents/runs/$1/brief"; }
  # Positive control first: V holding both levels reads the {A, B} brief.
  put_levels "$VGRP" PROTECTED_A PROTECTED_B
  api "$JV" GET "/api/agents/runs/$RUN7"
  [ "$CODE" = "200" ] && [ "$(jget findings_withheld <<<"$BODY")" = "False" ] && [ "$(jget findings <<<"$BODY")" != "" ] \
    && ok "POSITIVE: V holding {A, B} sees the findings" || bad "V {A,B} run -> $CODE withheld=$(jget findings_withheld <<<"$BODY")"
  [ "$(brief_code "$RUN7")" = "200" ] && grep -qF "zz-ac3-brief-$RID" "$WORK/brief.html" \
    && ok "POSITIVE: V holding {A, B} downloads the brief (200)" || bad "V {A,B} brief download failed"
  put_levels "$VGRP" PROTECTED_B
  [ "$(me_levels "$JV")" = "UNCLASSIFIED,PROTECTED_B" ] || bad "V not back to {B}"
  api "$JV" GET "/api/agents/runs/$RUN7B"
  [ "$(jget findings_withheld <<<"$BODY")" = "False" ] && [ "$(brief_code "$RUN7B")" = "200" ] \
    && ok "POSITIVE: V holding only B still reads the brief that cites only B" || bad "V {B} cannot read the B-only brief"
  W=$(wm)
  api "$JV" GET "/api/agents/runs/$RUN7"
  [ "$CODE" = "200" ] && [ "$(jget findings_withheld <<<"$BODY")" = "True" ] && [ "$(jget findings <<<"$BODY")" = "" ] \
    && ok "V holding only B: findings_withheld, findings null (the brief's top level is B, but it also cites A)" \
    || bad "V {B} run -> $CODE withheld=$(jget findings_withheld <<<"$BODY")"
  MISSING=$(curl -sk -b "$JV" "$GATE/api/agents/runs/00000000-0000-4000-8000-000000000000/brief")
  C7=$(brief_code "$RUN7")
  [ "$C7" = "404" ] && [ "$(cat "$WORK/brief.html")" = "$MISSING" ] \
    && ok "V holding only B: brief download -> 404, byte-identical to a missing run" || bad "V {B} brief -> $C7 '$(cat "$WORK/brief.html")' vs '$MISSING'"
  [ "$(aud "$W" "action='agent.brief.download' AND NOT success AND target_id='$RUN7' AND detail->>'reason'='below brief classification'")" -ge 1 ] \
    && ok "audited: agent.brief.download refused, below brief classification (id watermark)" || bad "no refusal audit row"
fi

# ── 8: faces ────────────────────────────────────────────────────────────────
hdr "8 — faces: a face at A is not returned to a viewer holding only B"
PLANT=$(kx kuloko-api python -c "
import base64, json, math, pathlib, random, urllib.request
from kuloko_api.config import get_settings
from kuloko_api.faces import FACE_MODEL_ID
s = get_settings()
png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
store = pathlib.Path(s.face_store_dir); store.mkdir(parents=True, exist_ok=True)
(store / '$FACE_ID.png').write_bytes(png)
v = [random.gauss(0, 1) for _ in range(128)]; n = math.sqrt(sum(x * x for x in v)); v = [x / n for x in v]
payload = {'source': 'zz-ac3-face-$RID.png', 'face_index': 0, 'description': 'WP-AC3a synthetic face',
           'classification_code': 'PROTECTED_A', 'classification_rank': 1, 'classification_label': 'Protected A',
           'image_id': '$FACE_ID', 'image_name': '$FACE_ID.png', 'embedding_model': FACE_MODEL_ID}
r = urllib.request.Request(s.qdrant_url + '/collections/' + s.face_collection + '/points?wait=true',
    data=json.dumps({'points': [{'id': '$FACE_ID', 'vector': v, 'payload': payload}]}).encode(),
    headers={'Content-Type': 'application/json'}, method='PUT')
print(json.loads(urllib.request.urlopen(r, timeout=30).read()).get('status'))" 2>&1 | tail -1)
[ "$PLANT" = "ok" ] && ok "a synthetic face at PROTECTED_A is in the faces collection, with its image file" \
  || bad "could not plant the synthetic face ($PLANT) — line 8 is not evidence"
IDX=$(kx kuloko-api python -c "
import json, urllib.request
from kuloko_api.config import get_settings
s = get_settings()
d = json.loads(urllib.request.urlopen(s.qdrant_url + '/collections/' + s.face_collection, timeout=30).read())
print((d['result'].get('payload_schema') or {}).get('classification_code', {}).get('data_type', 'none'))" 2>/dev/null | tail -1)
[ "$IDX" = "keyword" ] && ok "faces has the classification_code keyword index (A-7, the appliance's Qdrant init)" || bad "faces classification_code index: $IDX"
fcode(){ curl -sk -b "$1" -o /dev/null -w '%{http_code}' "$GATE/api/faces/images/$FACE_ID"; }
[ "$(fcode "$JUP")" = "200" ] && ok "POSITIVE: UP (holds A) gets the face image (200)" || bad "UP face image -> $(fcode "$JUP") — the negative below would be vacuous"
[ "$(fcode "$JV")" = "404" ] && ok "V (holds B, not A) gets 404 for the same face" || bad "LEAK: V face image -> $(fcode "$JV")"
# The filter face search uses (faces.access_filter), run against Qdrant for each viewer.
FILT=$(kx kuloko-api python -c "
import asyncio, json, urllib.request
from sqlalchemy import text
from kuloko_api.config import get_settings
from kuloko_api.db import get_engine
from kuloko_api.faces import access_filter
from kuloko_api.levels import levels_for_user
s = get_settings()
async def main():
    out = []
    async with get_engine().connect() as c:
        for u in ('$UP', '$V'):
            uid = (await c.execute(text('SELECT id FROM users WHERE username = :u'), {'u': u})).scalar()
            f = access_filter(await levels_for_user(c, uid), frozenset())
            f['must'].append({'key': 'image_id', 'match': {'value': '$FACE_ID'}})
            r = urllib.request.Request(s.qdrant_url + '/collections/' + s.face_collection + '/points/count',
                data=json.dumps({'filter': f, 'exact': True}).encode(), headers={'Content-Type': 'application/json'}, method='POST')
            out.append(str(json.loads(urllib.request.urlopen(r, timeout=30).read())['result']['count']))
    print(' '.join(out))
asyncio.run(main())" 2>/dev/null | tail -1)
[ "$FILT" = "1 0" ] && ok "faces.access_filter (what face search uses): UP matches 1, V matches 0" || bad "access_filter counts (UP V): '$FILT'"

# ── 9, 10: AC3b ─────────────────────────────────────────────────────────────
hdr "9, 10 — hide unused levels and the hide floor"
note "AC3b, not run (ζ: the screens half — level chips, hide/unhide)"

# ── 11: pin ─────────────────────────────────────────────────────────────────
hdr "11 — pin: no access-deciding rank comparison in backend/kuloko_api outside levels.py"
PIN=$(grep -rnE 'rank\s*(<=|>=|<|>)\s*:|\["rank"\]\s*(<=|>=|<|>)|(<=|>=|<|>)\s*[a-z_]*\["rank"\]|rank DESC LIMIT 1|max\(c\.rank\)|"lte"' \
        --include='*.py' "$REPO/backend/kuloko_api" \
      | grep -v "^$REPO/backend/kuloko_api/levels\.py:" | grep -v 'level-order')
ALLOW=$(grep -rn 'level-order' --include='*.py' "$REPO/backend/kuloko_api" | wc -l)
[ -f "$REPO/backend/kuloko_api/levels.py" ] && grep -q 'def holds_rank' "$REPO/backend/kuloko_api/levels.py" \
  && ok "POSITIVE: levels.py exists and holds the predicate (holds_rank)" || bad "levels.py or its predicate is missing"
if [ -z "$PIN" ]; then
  ok "grep clean (display-only sites marked '# level-order:': $ALLOW)"
else
  bad "pin violated:"; printf '        %s\n' "$PIN"
fi

# ── 12: old route gone ──────────────────────────────────────────────────────
hdr "12 — old route gone: PUT /api/groups/{id}/ceiling"
W=$(wm)
put_levels "$VGRP" PROTECTED_B
[ "$CODE" = "200" ] && ok "POSITIVE: PUT /api/groups/<id>/levels -> 200 on the same group" || bad "PUT /levels -> $CODE"
api "$JADM" PUT "/api/groups/$VGRP/ceiling" '{"code":"PROTECTED_A"}'
case "$CODE" in 404|405) ok "PUT /api/groups/<id>/ceiling -> $CODE";; *) bad "PUT /ceiling -> $CODE $BODY";; esac
[ "$(group_levels_of "$VGRP")" = "PROTECTED_B" ] && [ "$(aud "$W" "action='group.ceiling.updated'")" = "0" ] \
  && ok "nothing changed: V's group still PROTECTED_B, no group.ceiling.updated row" || bad "the old route wrote something"

if [ "${KEEP:-0}" = 1 ]; then
  hdr "HAND CHECK — fixture kept (KEEP=1)"
  note "V ($V) holds {PROTECTED_B}: sees '$DISP_B', not '$DISP_A'. UP ($UP) sees both. (smoke password: handoff §3)"
  note "then remove it: CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac3.sh"
fi

hdr "RESULT"
echo "log: $LOG"
if [ "$FAIL" -eq 0 ]; then echo "WP-AC3a checkpoint PASSED"; else echo "WP-AC3a checkpoint FAILED ($FAIL)"; exit 1; fi
