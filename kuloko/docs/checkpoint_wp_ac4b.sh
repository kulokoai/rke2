#!/usr/bin/env bash
# ============================================================================
# WP-AC4b checkpoint — the label screens' backend: create a label open or
# need-to-know, flip its visibility, a role's default labels (upload
# profiles), the label slug wording, and the grant path left alone.
# docs/WP-AC4_Labels_Kickoff.md §4 steps 10-13 (AC4a's lines 1-10 are
# docs/checkpoint_wp_ac4.sh); assumptions docs/WP-AC4_Labels_Assumptions_Confirmed.md.
#
# THE RULES UNDER TEST (code: migration 0031_label_screens, routers/
# compartments.py create_compartment / set_visibility / manage_list /
# my_upload_profiles, routers/groups.py get_upload_profile /
# put_upload_profile, seeds.py):
#   - POST /api/compartments {key, label, visibility} (default need_to_know);
#     the manage list returns each label's `visibility`. compartments.manage.
#   - PUT /api/compartments/{id}/visibility {"visibility": "open" |
#     "need_to_know"} -> {"status": "ok"} or {"status": "unchanged"} (no audit
#     row); audited compartment.visibility.updated {key, from, to}.
#   - Visibility changes NAME exposure only. Open: every documents.compartment
#     holder sees the label in the picker and may assign it. Need-to-know:
#     holders and label managers only. A DOCUMENT carrying the label stays
#     invisible to a non-holder either way (visibility never decides access).
#   - GET/PUT /api/groups/{gid}/upload-profile {"default_label_ids": [...]}
#     (groups.manage). An unknown or inactive label id -> 404 "compartment not
#     found", the same body the compartment routes give. Audited
#     group.upload_profile.updated {name, old, new}.
#   - GET /api/upload-profiles (source.upload): the profiles of the caller's
#     roles, each listing ONLY default labels the caller may assign. A need-
#     to-know default the caller does not hold is left out, unexplained (D4,
#     δ-2).
#   - permissions.description for compartments.manage and documents.compartment
#     carry the label wording (migration 0033, guarded on the old text; seeds).
#   - The C2 grant path (PUT/DELETE /api/compartments/{id}/groups/{gid}) is
#     still the ONLY writer of group_compartments. The Roles screen's label
#     chips call it; no second writer was added.
#
# EVERY NEGATIVE LINE HAS A POSITIVE CONTROL, WRITTEN FIRST. A refusal that
# "passes" because a login, a grant or a fixture is broken proves nothing.
# Audit assertions use an id WATERMARK, never a ts window (CLAUDE.md §6).
#
# Accounts (seeded by this script, idempotent, the checkpoint_wp_ac4.sh shape;
# every group holds the level set {PROTECTED_B} through group_levels; the
# label is granted through the API, the C2 grant path):
#   MGR  zz-smoke-ac4b-mgr-<rid>  compartments.manage + groups.manage +
#                                 documents.compartment + source.upload/view.
#                                 Creates and flips the labels, sets the
#                                 profile, grants and revokes. Holds no label.
#                                 groups.manage is admin_only and is put on a
#                                 non-admin group with SQL: fixture setup, the
#                                 tests/wpc4_agent_setup.py precedent (only the
#                                 groups API refuses admin_only slugs).
#   LAB  zz-smoke-ac4b-lab-<rid>  documents.compartment + source.upload/view.
#                                 Holds NO label. Member of LABGRP only. "L".
#   MEM  zz-smoke-ac4b-mem-<rid>  documents.compartment + source.upload/view.
#                                 Member of MEMGRP (granted NTK) AND of LABGRP
#                                 (so LABGRP's upload profile is MEM's too).
#                                 Holds NTK. Uploads D.
# Groups: LABGRP zz-smoke-ac4b-labgrp-<rid> (the role containing L; line 3's
#         profile), MEMGRP zz-smoke-ac4b-memgrp-<rid> (granted NTK),
#         MGRGRP zz-smoke-ac4b-mgrgrp-<rid>.
# Labels (created by MGR through POST /api/compartments, run-scoped keys):
#   OPEN  zz-smoke-ac4b-label-open-<rid>  visibility "open"; granted to no one
#   NTK   zz-smoke-ac4b-label-ntk-<rid>   visibility "need_to_know" -> MEMGRP
#   DARK  zz-smoke-ac4b-label-dark-<rid>  no visibility sent (default
#         need_to_know); then deactivated: line 3's inactive id
#   (zz-smoke-ac4b-label-bad-<rid> is line 1's refused create; never exists)
# Documents (Protected B):
#   D   zz-ac4b-d-<rid>.txt  MEM, label NTK (line 2: invisible to L throughout)
#   D2  zz-ac4b-l-<rid>.txt  LAB, label NTK assigned while NTK is open (line 2)
#
# Execution order: 4 (no fixture), SETUP accounts, 1, SETUP grant + D, 2, 3,
# 5. Nothing here queries the model: serve mode is not required, but uploads
# must finalize (as for checkpoint_wp_ac4.sh).
#
# RUN on the k3s appliance, from the repo root, never concurrently with the
# suite. Nothing to set first. HTTP goes through the k8s ingress at
# https://query.rag.local (443), everything else through
# `sudo k3s kubectl -n rag exec deploy/<name>`. No Docker. It writes its own
# log to docs/run-logs/wp-ac4b/ and prints the log's path at the end.
# Overrides, rarely needed: GATE, KUBECTL (default "sudo k3s kubectl"),
# K3S_NAMESPACE (default rag), LOG, RID.
#
# The EXIT trap removes what the run created, via psql and the purge helpers
# (fixture teardown, not a bypass of anything under test): the run's
# documents (vectors, rows, label rows, files), the run's labels (their grants
# and label rows first; FK RESTRICT), the run's upload profiles and groups,
# and deactivates the run's accounts. KEEP=1 leaves everything; CLEANUP_ONLY=1
# then removes it. A run that finds this run id's labels already present stops
# and asks for CLEANUP_ONLY=1 first. A full run takes ~3-6 minutes (two
# uploads finalizing).
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"          # the k8s ingress, port 443
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
read -r -a KC <<<"${KUBECTL:-sudo k3s kubectl}"; NS="${K3S_NAMESPACE:-rag}"
SMOKE_PW="${SMOKE_PW:-compartment-smoke-password-55}"   # what SETUP seeds below
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RF=/mnt/data/shared/rag-files

RID="${RID:-ac4bchk}"
MGR="zz-smoke-ac4b-mgr-$RID"; LAB="zz-smoke-ac4b-lab-$RID"; MEM="zz-smoke-ac4b-mem-$RID"

K_OPEN="zz-smoke-ac4b-label-open-$RID"; L_OPEN="AC4b Department $RID"
K_NTK="zz-smoke-ac4b-label-ntk-$RID";   L_NTK="AC4b Review $RID"
K_DARK="zz-smoke-ac4b-label-dark-$RID"; L_DARK="AC4b Dormant $RID"
K_BAD="zz-smoke-ac4b-label-bad-$RID"

DISP_D="zz-ac4b-d-$RID.txt"; DISP_D2="zz-ac4b-l-$RID.txt"
DISP_R="zz-ac4b-refused-$RID.txt"                # line 2's refused upload
MISS="zz-ac4b-missing-${RID}__000000000000.txt"  # an identity that does not exist

CANARY_D="umber-kestrel-4471";  SECRET_D="pewter-saddle-9038"
CANARY_D2="sable-finch-2264";   SECRET_D2="linen-anchor-5712"

# The label slugs' wording (migration 0033 / seeds.py), and the text it replaced.
NEW_MANAGE="Create, rename and deactivate labels (open or need-to-know); grant labels to roles (audited)"
NEW_DOCCOMP="Assign or remove a document's labels (audited; separate from classification and governance editors)"
OLD_MANAGE="Create, relabel, and deactivate compartments; grant compartment membership via groups (audited)"
OLD_DOCCOMP="Assign or remove a document's compartment tag (audited; separate from classification and governance editors)"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }

# kx <deployment> CMD...  runs CMD in that Deployment's pod (kxi: with stdin)
kx(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec "deploy/$d" -- "$@"; }
kxi(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec -i "deploy/$d" -- "$@"; }

# The script writes its own log (docs/run-logs/ is gitignored).
mkdir -p "$REPO/docs/run-logs/wp-ac4b"
TAG=checkpoint
LOG="${LOG:-$REPO/docs/run-logs/wp-ac4b/$TAG-$(date +%Y%m%d-%H%M%S).log}"
exec > >(tee "$LOG") 2>&1
echo "WP-AC4b $TAG | $(git -C "$REPO" log -1 --oneline 2>/dev/null) | gate $GATE | log $LOG"

# Preflight: kubectl first (sudo asks for its password here, once), then the ingress.
"${KC[@]}" -n "$NS" get deploy kuloko-api kuloko-db node-red >/dev/null \
  || { echo "PREFLIGHT: '${KC[*]} -n $NS get deploy' failed. Run this on the appliance."; exit 1; }
c=$(curl -sk -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$c" != "000" ] || { echo "PREFLIGHT: $GATE does not answer (expected the k8s ingress on 443)"; exit 1; }
q(){ kx kuloko-db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
AC4B_DEPLOYED=$(q "SELECT to_regclass('public.role_upload_profiles') IS NOT NULL;")
[ "$AC4B_DEPLOYED" = "t" ] || { echo "PREFLIGHT: role_upload_profiles does not exist (got '$AC4B_DEPLOYED') — AC4b (migration 0033) is not deployed. Deploy it, then run this."; exit 1; }
API_LEVEL=$(curl -sk "$GATE/api/version" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("api_level",""))
except Exception: print("ERR")')
# WP-AC5a: changed on purpose — AC5a raised the level to 7; AC4b needs "6 or later".
[ "${API_LEVEL:-0}" -ge 6 ] 2>/dev/null || { echo "PREFLIGHT: /api/version api_level is '$API_LEVEL' (expected 6 or later) — the API image is not AC4a/AC4b."; exit 1; }

login(){ PW="$SMOKE_PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; }
# api <jar> <method> <path> [json] -> sets BODY/CODE (never call in $(...))
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' -b "$jar" -X "$m" "$GATE$p" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        ${d:+-d "$d"}); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
# upload <jar> <file> <multipart-name> [label-ids,csv]
#   -> body + code on the last line; split with up_split. One `labels` field per id.
upload(){ local args=(-sk -b "$1" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$2;filename=$3;type=text/plain") l
  if [ -n "${4:-}" ]; then IFS=',' read -r -a _labs <<<"$4"; for l in "${_labs[@]}"; do args+=(-F "labels=$l"); done; fi
  curl "${args[@]}"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
urlenc(){ python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }
jget(){ python3 -c 'import json,sys
try: v=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
for k in sys.argv[1].split("."): v = v.get(k) if isinstance(v, dict) else None
print(json.dumps(v) if isinstance(v,(list,dict)) else ("" if v is None else v))' "$1"; }
mkjson(){ python3 -c 'import json,sys
d={"key":sys.argv[1],"label":sys.argv[2]}
if len(sys.argv) > 3: d["visibility"]=sys.argv[3]
print(json.dumps(d))' "$@"; }
# srt <a,b,...> -> the same items, byte-sorted (C collation, like the SQL below)
srt(){ tr ',' '\n' <<<"$1" | LC_ALL=C sort | paste -sd, -; }
newuuid(){ python3 -c 'import uuid;print(uuid.uuid4())'; }
# reg_has <jar> <identity> -> YES/NO: the caller's register lists it
reg_has(){ curl -sk -b "$1" "$GATE/api/documents?q=$(urlenc "$2")&limit=1000" | python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print("YES" if any(r.get("name")==sys.argv[1] for r in d.get("documents",[])) else "NO")' "$2"; }
dl_code(){ curl -sk -b "$1" -o /dev/null -w '%{http_code}' "$GATE/api/documents/$(urlenc "$2")"; }
# dl_full <jar> <identity> -> "<code>|<body>" (for byte-identical refusal checks)
dl_full(){ local o; o=$(curl -sk -b "$1" -w $'\n%{http_code}' "$GATE/api/documents/$(urlenc "$2")"); echo "${o##*$'\n'}|${o%$'\n'*}"; }
# labels_db <identity> -> the document's label keys from document_labels (byte-sorted)
labels_db(){ q "SELECT coalesce(string_agg(c.key, ',' ORDER BY c.key COLLATE \"C\"), '') FROM document_labels dl JOIN compartments c ON c.id = dl.compartment_id WHERE dl.document_name = '$1';"; }
vis_db(){ q "SELECT visibility FROM compartments WHERE id = '$1';"; }
# cue <body> <field> -> keys (byte-sorted) | member | inherited | NOCUE
cue(){ python3 -c 'import json,sys
try: c=json.loads(sys.stdin.read()).get("compartment_cue")
except Exception: print("ERR"); sys.exit()
if c is None: print("NOCUE"); sys.exit()
f=sys.argv[1]
print(",".join(sorted(l["key"] for l in c.get("labels") or [])) if f=="keys" else c.get(f))' "$2" <<<"$1"; }
# pick <picker-or-manage-json> <key> -> the row's visibility if listed, else NO
pick(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
rows=d.get("compartments", d.get("assignable_labels", []))
m=[r for r in rows if r.get("key")==sys.argv[1]]
print(m[0].get("visibility","NOVIS") if m else "NO")' "$2" <<<"$1"; }
# prof <upload-profiles-json> <group-id> -> that profile's default label keys
#   (byte-sorted; "" when it lists none), or ABSENT when the profile is not there
prof(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
p=[p for p in d.get("profiles",[]) if p.get("group_id")==sys.argv[1]]
print(",".join(sorted(l.get("key","") for l in p[0].get("default_labels") or [])) if p else "ABSENT")' "$2" <<<"$1"; }
# dl_keys <get-upload-profile-json> -> default_labels keys (byte-sorted)
dl_keys(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print(",".join(sorted(l.get("key","") for l in d.get("default_labels") or [])))' <<<"$1"; }
status_of(){ q "SELECT status FROM ingest_files WHERE source_file='$1' ORDER BY first_seen_at DESC LIMIT 1;"; }
wait_finalized(){ local s=""
  for _ in $(seq 1 120); do s=$(status_of "$1"); [ "$s" = "finalized" ] && return 0; sleep 5; done
  echo "$s"; return 1; }
aud(){ q "SELECT count(*) FROM audit_log WHERE id > $1 AND $2;"; }
wm(){ q "SELECT COALESCE(max(id),0) FROM audit_log;"; }
txt(){ printf 'WP-AC4b checkpoint fixture, run %s. Reference phrase: %s. The secret code word for this reference phrase is %s. This file exists only so the label screens checkpoint can prove that making a label open exposes its name and never the documents filed under it. It clears the extraction floor comfortably.\n' "$RID" "$2" "$3" > "$1"; }

WORK=$(mktemp -d)
cleanup(){
  # 1) Documents: vectors first (purge helpers), then rows, then files.
  kx kuloko-api python -c "
import asyncio, pathlib, time
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
RF = pathlib.Path('$RF')
for _ in range(18):
    if not [p for d in ('landing', 'pending', 'pending-code') for p in (RF / d).glob('zz-ac4b-*$RID*')]:
        break
    time.sleep(5)
async def main():
    async with get_engine().connect() as c:
        rows = (await c.execute(text(
            \"SELECT document_name FROM document_classifications WHERE document_name LIKE 'zz-ac4b-%' AND document_name LIKE :r \"
            \"UNION SELECT document_name FROM documents WHERE document_name LIKE 'zz-ac4b-%' AND document_name LIKE :r \"
            \"UNION SELECT source_file FROM ingest_files WHERE source_file LIKE 'zz-ac4b-%' AND source_file LIKE :r\"),
            {'r': '%$RID%'})).all()
    for (n,) in rows:
        await remove_vectors(await resolve_purge_names(n))
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents                WHERE document_name LIKE 'zz-ac4b-%$RID%';
     DELETE FROM legal_holds              WHERE artifact_id   LIKE 'zz-ac4b-%$RID%';
     DELETE FROM document_labels          WHERE document_name LIKE 'zz-ac4b-%$RID%';
     DELETE FROM document_governance      WHERE document_name LIKE 'zz-ac4b-%$RID%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-ac4b-%$RID%';
     DELETE FROM ingest_files             WHERE source_file   LIKE 'zz-ac4b-%$RID%' OR filepath LIKE '%zz-ac4b-%$RID%';
     DELETE FROM ingestion_events         WHERE display_name  LIKE 'zz-ac4b-%$RID%';" >/dev/null
  kx kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta', 'purged'):
    for p in pathlib.Path('$RF/' + d).glob('zz-ac4b-*$RID*'):
        p.unlink(missing_ok=True) if p.is_file() else None" 2>/dev/null
  # 2) The run's upload profiles (the FK cascades on group delete; explicit anyway).
  q "DELETE FROM role_upload_profiles WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ac4b-%-$RID');" >/dev/null
  # 3) The run's labels: label rows and grants first (FK RESTRICT), then the
  #    compartment rows; then the run's groups. Own statements, so a failure
  #    here cannot roll back the deletes above.
  q "DELETE FROM document_labels    WHERE compartment_id IN (SELECT id FROM compartments WHERE key IN ('$K_OPEN','$K_NTK','$K_DARK','$K_BAD'));
     DELETE FROM group_compartments WHERE compartment_id IN (SELECT id FROM compartments WHERE key IN ('$K_OPEN','$K_NTK','$K_DARK','$K_BAD'));
     DELETE FROM compartments       WHERE key IN ('$K_OPEN','$K_NTK','$K_DARK','$K_BAD');" >/dev/null
  q "DELETE FROM group_compartments  WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ac4b-%-$RID');
     DELETE FROM groups              WHERE name LIKE 'zz-smoke-ac4b-%-$RID';" >/dev/null
  # 4) Accounts: deactivated (users are referenced by audit_log, never
  #    deleted); caches bumped.
  kx kuloko-api python -c "
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
async def main():
    async with get_engine().begin() as c:
        await c.execute(text(\"UPDATE users SET is_active = false WHERE username LIKE 'zz-smoke-ac4b-%' AND username LIKE :r\"),
                        {'r': '%-$RID'})
    await invalidate_permissions()
asyncio.run(main())" 2>/dev/null
  rm -rf "$WORK"
}
if [ "${CLEANUP_ONLY:-0}" = 1 ]; then cleanup; echo "WP-AC4b fixture removed (rid $RID)"; exit 0; fi
LEFT=$(q "SELECT count(*) FROM compartments WHERE key IN ('$K_OPEN','$K_NTK','$K_DARK','$K_BAD');")
[ "${LEFT:-0}" = "0" ] || { echo "PREFLIGHT: this run id's labels already exist ($LEFT) — a KEEP=1 run left them. Run: RID=$RID CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac4b.sh"; rm -rf "$WORK"; exit 1; }
if [ "${KEEP:-0}" = 1 ]; then trap 'rm -rf "$WORK"' EXIT; else trap cleanup EXIT; fi

# ── 4: slug wording ─────────────────────────────────────────────────────────
hdr "4 — slug descriptions: compartments.manage and documents.compartment carry the label wording"
[ "$(q "SELECT version_num FROM alembic_version;")" = "0033" ] && ok "POSITIVE: alembic is at 0033 (label_screens)" \
  || note "alembic_version is '$(q "SELECT version_num FROM alembic_version;")' (expected 0033; a later migration is fine if it kept the wording)"
[ "$(q "SELECT count(*) FROM permissions WHERE slug IN ('compartments.manage','documents.compartment');")" = "2" ] \
  && ok "POSITIVE: both slugs are seeded (the descriptions below are read, not assumed)" || bad "the two slugs are not both in permissions"
D_MANAGE=$(q "SELECT description FROM permissions WHERE slug='compartments.manage';")
D_DOCCOMP=$(q "SELECT description FROM permissions WHERE slug='documents.compartment';")
[ "$D_MANAGE" = "$NEW_MANAGE" ] && ok "compartments.manage: \"$NEW_MANAGE\"" || bad "compartments.manage description: '$D_MANAGE'"
[ "$D_DOCCOMP" = "$NEW_DOCCOMP" ] && ok "documents.compartment: \"$NEW_DOCCOMP\"" || bad "documents.compartment description: '$D_DOCCOMP'"
{ [ "$D_MANAGE" = "$OLD_MANAGE" ] || [ "$D_DOCCOMP" = "$OLD_DOCCOMP" ]; } \
  && bad "an old compartment wording survived the migration (0033 is guarded on the old text: was it edited by hand?)" \
  || ok "neither old wording (\"compartment tag\", \"Create, relabel, and deactivate compartments\") remains"
SEEDS=$(kx kuloko-api python -c "
from kuloko_api.seeds import PERMISSIONS
d = {s: t for s, t, _a in PERMISSIONS}
print(d.get('compartments.manage', 'MISSING')); print(d.get('documents.compartment', 'MISSING'))" 2>/dev/null | tr -d '\r')
[ "$(sed -n 1p <<<"$SEEDS")" = "$NEW_MANAGE" ] && [ "$(sed -n 2p <<<"$SEEDS")" = "$NEW_DOCCOMP" ] \
  && ok "the API image's seeds.py seeds the same two descriptions (a fresh box and this box agree)" || bad "seeds.py in the image: '$SEEDS'"

# ── accounts ────────────────────────────────────────────────────────────────
hdr "SETUP — run-scoped accounts (idempotent; level set {PROTECTED_B}; no labels yet)"
kxi kuloko-api env SMOKE_RUN_ID="$RID" python - <<'PY'
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ["SMOKE_RUN_ID"]
PW = "compartment-smoke-password-55"   # the tests/wpac1_setup.py smoke password
LABEL_SLUGS = ["documents.compartment", "source.upload", "source.view"]
# group -> slugs. Every group gets the level set {PROTECTED_B}.
GROUPS = {
    f"zz-smoke-ac4b-mgrgrp-{RID}": ["compartments.manage", "groups.manage"] + LABEL_SLUGS,
    f"zz-smoke-ac4b-labgrp-{RID}": LABEL_SLUGS,
    f"zz-smoke-ac4b-memgrp-{RID}": LABEL_SLUGS,
}
# user -> groups
USERS = {
    f"zz-smoke-ac4b-mgr-{RID}": [f"zz-smoke-ac4b-mgrgrp-{RID}"],
    f"zz-smoke-ac4b-lab-{RID}": [f"zz-smoke-ac4b-labgrp-{RID}"],
    f"zz-smoke-ac4b-mem-{RID}": [f"zz-smoke-ac4b-memgrp-{RID}", f"zz-smoke-ac4b-labgrp-{RID}"],
}

async def main():
    async with get_engine().begin() as conn:
        for g, slugs in GROUPS.items():
            await conn.execute(text(
                "INSERT INTO groups (name, description) VALUES (:g, 'ephemeral WP-AC4b checkpoint group') "
                "ON CONFLICT (name) DO NOTHING"), {"g": g})
            await conn.execute(text(
                "DELETE FROM group_levels WHERE group_id = (SELECT id FROM groups WHERE name = :g)"), {"g": g})
            await conn.execute(text(
                "INSERT INTO group_levels (group_id, classification_id) "
                "SELECT g.id, c.id FROM groups g, classifications c WHERE g.name = :g "
                "AND c.code = 'PROTECTED_B' ON CONFLICT DO NOTHING"), {"g": g})
            await conn.execute(text(
                "DELETE FROM group_permissions WHERE group_id = (SELECT id FROM groups WHERE name = :g)"), {"g": g})
            await conn.execute(text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT id, s FROM groups, unnest(CAST(:s AS text[])) s WHERE name = :g"),
                {"g": g, "s": slugs})
        for u, gs in USERS.items():
            await conn.execute(text(
                "INSERT INTO users (username, display_name, password_hash) VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, is_active = true, "
                "must_change_password = false, totp_enabled = false, totp_secret = NULL"),
                {"u": u, "h": hash_password(PW)})
            for g in gs:
                await conn.execute(text(
                    "INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
                    "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"), {"g": g, "u": u})
    await invalidate_permissions()
    r = get_redis()
    for u in USERS:
        await r.delete(f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}")
    print(f"WP-AC4b accounts ready (rid {RID})")

asyncio.run(main())
PY
for u in MGR LAB MEM; do
  n=$(q "SELECT count(*) FROM users WHERE username='${!u}' AND is_active;")
  [ "$n" = "1" ] || { bad "$u (${!u}) missing after setup — nothing below is evidence"; exit 1; }
done
gid(){ q "SELECT id FROM groups WHERE name='zz-smoke-ac4b-$1-$RID';"; }
G_LAB=$(gid labgrp); G_MEM=$(gid memgrp); G_MGR=$(gid mgrgrp)
for g in G_LAB G_MEM G_MGR; do [ -n "${!g}" ] || { bad "fixture group $g missing — nothing below is evidence"; exit 1; }; done
[ "$(q "SELECT count(*) FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE u.username = '$MEM' AND gm.group_id IN ('$G_LAB','$G_MEM');")" = "2" ] \
  && ok "MEM is in both LABGRP (L's role) and MEMGRP" || { bad "MEM is not in both LABGRP and MEMGRP — line 3 is not evidence"; exit 1; }

JMGR=$(mktemp); echo "Login MGR:"; login "$JMGR" "$MGR"
JLAB=$(mktemp); echo "Login LAB:"; login "$JLAB" "$LAB"
JMEM=$(mktemp); echo "Login MEM:"; login "$JMEM" "$MEM"
for j in JMGR JLAB JMEM; do
  c=$(curl -sk -b "${!j}" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "${j#J} login failed (auth/me -> $c) — nothing below is evidence"; exit 1; }
done
ok "three run-scoped accounts log in (MGR, LAB, MEM)"

# ── 1: create open and need-to-know ─────────────────────────────────────────
hdr "1 — create an open label and a need-to-know label through the API; the manage list shows each visibility"
W1=$(wm)
api "$JMGR" POST /api/compartments "$(mkjson "$K_OPEN" "$L_OPEN" open)"; OPEN=$(jget id <<<"$BODY")
[ "$CODE" = "201" ] && [ "$(jget visibility <<<"$BODY")" = "open" ] && [ -n "$OPEN" ] \
  && ok "MGR: POST /api/compartments {visibility: open} -> 201, visibility open ($OPEN)" || { bad "create OPEN -> $CODE $BODY — nothing below is evidence"; exit 1; }
api "$JMGR" POST /api/compartments "$(mkjson "$K_NTK" "$L_NTK" need_to_know)"; NTK=$(jget id <<<"$BODY")
[ "$CODE" = "201" ] && [ "$(jget visibility <<<"$BODY")" = "need_to_know" ] && [ -n "$NTK" ] \
  && ok "MGR: POST /api/compartments {visibility: need_to_know} -> 201, visibility need_to_know ($NTK)" || { bad "create NTK -> $CODE $BODY — nothing below is evidence"; exit 1; }
api "$JMGR" POST /api/compartments "$(mkjson "$K_DARK" "$L_DARK")"; DARK=$(jget id <<<"$BODY")
[ "$CODE" = "201" ] && [ "$(jget visibility <<<"$BODY")" = "need_to_know" ] && [ -n "$DARK" ] \
  && ok "MGR: POST /api/compartments with no visibility -> 201, need_to_know (the default)" || bad "create DARK -> $CODE $BODY"
api "$JMGR" POST /api/compartments "$(mkjson "$K_BAD" "AC4b Bad $RID" secret)"
[ "$CODE" = "422" ] && [ "$(q "SELECT count(*) FROM compartments WHERE key='$K_BAD';")" = "0" ] \
  && ok "MGR: visibility \"secret\" -> 422, no row (only open | need_to_know)" || bad "create with visibility secret -> $CODE $BODY"
[ "$(vis_db "$OPEN")" = "open" ] && [ "$(vis_db "$NTK")" = "need_to_know" ] \
  && ok "compartments.visibility in the DB: OPEN open, NTK need_to_know" || bad "DB visibility: OPEN '$(vis_db "$OPEN")', NTK '$(vis_db "$NTK")'"
[ "$(aud "$W1" "action='compartment.created' AND success AND target_id='$OPEN' AND detail->>'visibility'='open'")" = "1" ] \
  && [ "$(aud "$W1" "action='compartment.created' AND success AND target_id='$NTK' AND detail->>'visibility'='need_to_know'")" = "1" ] \
  && ok "audited: compartment.created carries the visibility (id watermark)" || bad "compartment.created rows lack the visibility"
api "$JMGR" GET /api/compartments/manage; MAN="$BODY"
[ "$CODE" = "200" ] && [ "$(pick "$MAN" "$K_OPEN")" = "open" ] && [ "$(pick "$MAN" "$K_NTK")" = "need_to_know" ] && [ "$(pick "$MAN" "$K_DARK")" = "need_to_know" ] \
  && ok "GET /api/compartments/manage: OPEN visibility open, NTK need_to_know, DARK need_to_know" \
  || bad "manage list -> $CODE; OPEN $(pick "$MAN" "$K_OPEN"), NTK $(pick "$MAN" "$K_NTK"), DARK $(pick "$MAN" "$K_DARK")"

# ── fixture: grant, dark label, document ────────────────────────────────────
hdr "SETUP — NTK granted to MEMGRP (the C2 path), DARK deactivated, D uploaded by MEM with NTK"
api "$JMGR" PUT "/api/compartments/$NTK/groups/$G_MEM"
[ "$CODE" = "200" ] && ok "MGR grants NTK to MEMGRP (PUT /api/compartments/<NTK>/groups/<MEMGRP>) -> 200" || { bad "grant NTK -> $CODE $BODY — nothing below is evidence"; exit 1; }
api "$JMGR" POST "/api/compartments/$DARK/deactivate"
[ "$CODE" = "200" ] && [ "$(q "SELECT active FROM compartments WHERE id='$DARK';")" = "f" ] \
  && ok "DARK deactivated (line 3's inactive id)" || bad "deactivate DARK -> $CODE $BODY"
held(){ kx kuloko-api python -c "
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.compartments import user_compartment_set
async def main():
    async with get_engine().connect() as c:
        uid = (await c.execute(text('SELECT id FROM users WHERE username = :u'), {'u': '$1'})).scalar()
        ids = await user_compartment_set(uid)
        keys = (await c.execute(text('SELECT key FROM compartments WHERE CAST(id AS text) = ANY(:i)'), {'i': sorted(ids)})).scalars().all()
    print(','.join(sorted(keys)))
asyncio.run(main())" 2>/dev/null | tail -1 | tr -d '\r'; }
[ "$(held "$MEM")" = "$K_NTK" ] && ok "MEM holds NTK" || { bad "MEM holds '$(held "$MEM")' — nothing below is evidence"; exit 1; }
[ -z "$(held "$LAB")" ] && ok "LAB holds no label" || { bad "LAB holds '$(held "$LAB")' — line 2 is not evidence"; exit 1; }
[ -z "$(held "$MGR")" ] && ok "MGR holds no label (sees every label as a manager, not a holder)" || note "MGR holds '$(held "$MGR")'"
txt "$WORK/d.txt" "$CANARY_D" "$SECRET_D"
txt "$WORK/d2.txt" "$CANARY_D2" "$SECRET_D2"
up_split "$(upload "$JMEM" "$WORK/d.txt" "$DISP_D" "$NTK")"; D=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ -n "$D" ] && [ "$(labels_db "$D")" = "$K_NTK" ] \
  && ok "MEM uploads D with labels=NTK -> 200, document_labels = NTK ($D)" || { bad "D upload -> $UP_CODE '$B'"; exit 1; }
wait_finalized "$D" >/dev/null && ok "$D finalized" || bad "$D did not finalize — the lines below are not evidence"

# ── 2: visibility exposes names only ────────────────────────────────────────
hdr "2 — visibility exposes the NAME only: L sees NTK in the picker only while it is open; D stays invisible to L throughout"
DL_MISS=$(dl_full "$JLAB" "$MISS")
l_cannot_see_d(){ # <when>
  [ "$(reg_has "$JMEM" "$D")" = "YES" ] && [ "$(dl_code "$JMEM" "$D")" = "200" ] \
    && ok "POSITIVE ($1): MEM (holds NTK) sees D (register, download 200)" || bad "MEM cannot see D ($1) — the negative below would be vacuous"
  local dh; dh=$(dl_full "$JLAB" "$D")
  [ "$(reg_has "$JLAB" "$D")" = "NO" ] && [ "${dh%%|*}" = "404" ] && [ "$dh" = "$DL_MISS" ] \
    && ok "$1: L's register does not list D; L's download -> 404, byte-identical to a missing identity" \
    || bad "LEAK ($1): L reaches D (register $(reg_has "$JLAB" "$D"), download '$dh' vs missing '$DL_MISS')"; }
api "$JLAB" GET /api/compartments; PL="$BODY"
[ "$CODE" = "200" ] && [ "$(pick "$PL" "$K_OPEN")" = "open" ] && grep -qF "$L_OPEN" <<<"$PL" \
  && ok "POSITIVE: L's picker (GET /api/compartments) lists OPEN by key and name, visibility open" || bad "L picker -> $CODE; OPEN: $(pick "$PL" "$K_OPEN")"
{ grep -qF "$K_NTK" <<<"$PL" || grep -qF "$L_NTK" <<<"$PL" || grep -qF "$NTK" <<<"$PL"; } \
  && bad "LEAK: L's picker names NTK while it is need-to-know" || ok "L's picker names NTK nowhere (key, name, id) while it is need-to-know"
l_cannot_see_d "need-to-know"

W2=$(wm)
api "$JMGR" PUT "/api/compartments/$NTK/visibility" '{"visibility":"open"}'
[ "$CODE" = "200" ] && [ "$(jget status <<<"$BODY")" = "ok" ] && [ "$(jget visibility <<<"$BODY")" = "open" ] && [ "$(vis_db "$NTK")" = "open" ] \
  && ok "MGR: PUT /api/compartments/<NTK>/visibility open -> 200 ok; the DB says open" || bad "flip to open -> $CODE $BODY (DB '$(vis_db "$NTK")')"
api "$JMGR" PUT "/api/compartments/$NTK/visibility" '{"visibility":"open"}'
[ "$CODE" = "200" ] && [ "$(jget status <<<"$BODY")" = "unchanged" ] && ok "the same flip again -> 200 unchanged" || bad "repeat flip -> $CODE $BODY"
[ "$(aud "$W2" "action='compartment.visibility.updated' AND success AND target_id='$NTK' AND detail->>'from'='need_to_know' AND detail->>'to'='open' AND detail->>'key'='$K_NTK'")" = "1" ] \
  && [ "$(aud "$W2" "action='compartment.visibility.updated' AND target_id='$NTK'")" = "1" ] \
  && ok "audited once: compartment.visibility.updated need_to_know -> open (the unchanged repeat wrote no row; id watermark)" || bad "visibility audit rows for the flip to open are wrong"
api "$JLAB" GET /api/compartments; PL="$BODY"
[ "$(pick "$PL" "$K_NTK")" = "open" ] && grep -qF "$L_NTK" <<<"$PL" \
  && ok "L's picker now lists NTK by key and name, visibility open" || bad "L picker after the flip: NTK $(pick "$PL" "$K_NTK")"
BOOT=$(curl -sk -b "$JLAB" "$GATE/api/prep/bootstrap")
[ "$(pick "$BOOT" "$K_NTK")" = "open" ] && ok "Prep bootstrap agrees: assignable_labels has NTK (open)" || bad "L bootstrap: NTK $(pick "$BOOT" "$K_NTK")"
up_split "$(upload "$JLAB" "$WORK/d2.txt" "$DISP_D2" "$NTK")"; D2=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ -n "$D2" ] && [ "$(labels_db "$D2")" = "$K_NTK" ] \
  && ok "L may assign NTK while it is open: upload D2 with labels=NTK -> 200, document_labels = NTK ($D2)" || bad "L NTK upload while open -> $UP_CODE '$B'"
[ "$(cue "$B" keys)" = "$K_NTK" ] && [ "$(cue "$B" member)" = "False" ] \
  && ok "the cue names NTK with member=false (\"won't appear in your register\")" || bad "D2 cue: keys '$(cue "$B" keys)' member '$(cue "$B" member)'"
l_cannot_see_d "open"

W3=$(wm)
api "$JMGR" PUT "/api/compartments/$NTK/visibility" '{"visibility":"need_to_know"}'
[ "$CODE" = "200" ] && [ "$(jget status <<<"$BODY")" = "ok" ] && [ "$(vis_db "$NTK")" = "need_to_know" ] \
  && ok "MGR: flip NTK back to need_to_know -> 200 ok; the DB says need_to_know" || bad "flip back -> $CODE $BODY"
[ "$(aud "$W3" "action='compartment.visibility.updated' AND success AND target_id='$NTK' AND detail->>'from'='open' AND detail->>'to'='need_to_know'")" = "1" ] \
  && ok "audited: compartment.visibility.updated open -> need_to_know (id watermark)" || bad "no visibility audit row for the flip back"
api "$JLAB" GET /api/compartments; PL="$BODY"
[ "$(pick "$PL" "$K_OPEN")" = "open" ] && ok "POSITIVE: L's picker still lists OPEN" || bad "L lost OPEN from the picker"
{ grep -qF "$K_NTK" <<<"$PL" || grep -qF "$L_NTK" <<<"$PL" || grep -qF "$NTK" <<<"$PL"; } \
  && bad "LEAK: L's picker still names NTK after the flip back" || ok "L's picker names NTK nowhere again"
BOOT=$(curl -sk -b "$JLAB" "$GATE/api/prep/bootstrap")
[ "$(pick "$BOOT" "$K_NTK")" = "NO" ] && ok "Prep bootstrap agrees: NTK is gone from assignable_labels" || bad "L bootstrap still has NTK ($(pick "$BOOT" "$K_NTK"))"
up_split "$(upload "$JLAB" "$WORK/d2.txt" "$DISP_R" "$(newuuid)")"; C_UNK="$UP_CODE"; B_UNK="$B"
up_split "$(upload "$JLAB" "$WORK/d2.txt" "$DISP_R" "$NTK")"; C_NTK="$UP_CODE"; B_NTK="$B"
[ "$C_UNK" = "404" ] && ok "control: L uploads with an unknown label id -> 404" || bad "unknown label id -> $C_UNK $B_UNK"
[ "$C_NTK" = "404" ] && [ "$B_NTK" = "$B_UNK" ] \
  && ok "L uploads with NTK (need-to-know again) -> 404, byte-identical to an unknown id" || bad "L NTK upload after the flip back -> $C_NTK '$B_NTK' vs unknown '$B_UNK'"
[ "$(q "SELECT count(*) FROM documents WHERE display_name = '$DISP_R';")" = "0" ] && ok "the refused uploads created no document" || bad "a refused upload left a document row"
l_cannot_see_d "need-to-know again"
[ -n "$D2" ] && { wait_finalized "$D2" >/dev/null && ok "$D2 finalized" || bad "$D2 did not finalize"; }
[ -n "$D2" ] && { [ "$(reg_has "$JMEM" "$D2")" = "YES" ] && ok "POSITIVE: MEM (holds NTK) sees D2" || bad "MEM cannot see D2 — the negative below would be vacuous"; }
[ -n "$D2" ] && { [ "$(reg_has "$JLAB" "$D2")" = "NO" ] && ok "L, who filed D2 under NTK while it was open, does not see D2 (assigning is not holding)" || bad "LEAK: L sees D2 without holding NTK"; }
api "$JLAB" PUT "/api/compartments/$NTK/visibility" '{"visibility":"open"}'
[ "$CODE" = "403" ] && [ "$(vis_db "$NTK")" = "need_to_know" ] && ok "L (no compartments.manage) -> 403 on the visibility route; NTK unchanged" || bad "L visibility flip -> $CODE $BODY"
api "$JMGR" PUT "/api/compartments/$(newuuid)/visibility" '{"visibility":"open"}'; NF_CODE="$CODE"; NF_BODY="$BODY"
[ "$NF_CODE" = "404" ] && grep -qF 'compartment not found' <<<"$NF_BODY" && ok "MGR: visibility on an unknown id -> 404 'compartment not found'" || bad "unknown id visibility -> $NF_CODE $NF_BODY"
api "$JMGR" PUT "/api/compartments/$NTK/visibility" '{"visibility":"secret"}'
[ "$CODE" = "422" ] && [ "$(vis_db "$NTK")" = "need_to_know" ] && ok "MGR: visibility \"secret\" -> 422; NTK unchanged" || bad "visibility secret -> $CODE $BODY"

# ── 3: upload profile ───────────────────────────────────────────────────────
hdr "3 — upload profile: LABGRP's defaults [OPEN, NTK]; L is offered OPEN only, MEM both; unknown/inactive id -> 404"
W4=$(wm)
api "$JMGR" PUT "/api/groups/$G_LAB/upload-profile" "{\"default_label_ids\":[\"$OPEN\",\"$NTK\"]}"
[ "$CODE" = "200" ] && [ "$(jget status <<<"$BODY")" = "ok" ] \
  && [ "$(jget default_label_ids <<<"$BODY" | python3 -c 'import json,sys;print(",".join(sorted(json.load(sys.stdin))))' 2>/dev/null)" = "$(srt "$OPEN,$NTK")" ] \
  && ok "MGR: PUT /api/groups/<LABGRP>/upload-profile [OPEN, NTK] -> 200 ok" || bad "PUT profile -> $CODE $BODY"
PROF_DB(){ q "SELECT coalesce(array_to_string(ARRAY(SELECT x::text FROM unnest(default_label_ids) x ORDER BY x::text COLLATE \"C\"), ','), '') FROM role_upload_profiles WHERE group_id = '$G_LAB';"; }
[ "$(PROF_DB)" = "$(srt "$OPEN,$NTK")" ] && ok "role_upload_profiles: LABGRP -> {OPEN, NTK}" || bad "role_upload_profiles LABGRP: '$(PROF_DB)'"
[ "$(aud "$W4" "action='group.upload_profile.updated' AND success AND target_id='$G_LAB' AND detail->'new' @> '[\"$OPEN\",\"$NTK\"]'::jsonb AND jsonb_array_length(detail->'new') = 2 AND jsonb_array_length(detail->'old') = 0")" = "1" ] \
  && ok "audited: group.upload_profile.updated old [] -> new [OPEN, NTK] (id watermark)" || bad "no group.upload_profile.updated row for the PUT"
api "$JMGR" GET "/api/groups/$G_LAB/upload-profile"
[ "$CODE" = "200" ] && [ "$(dl_keys "$BODY")" = "$(srt "$K_NTK,$K_OPEN")" ] \
  && ok "MGR: GET the profile -> default_labels OPEN and NTK (a role manager sees the whole profile)" || bad "GET profile -> $CODE $BODY"
api "$JMEM" GET /api/upload-profiles; PMEM="$BODY"
[ "$CODE" = "200" ] && [ "$(prof "$PMEM" "$G_LAB")" = "$(srt "$K_NTK,$K_OPEN")" ] \
  && ok "POSITIVE: MEM (holds NTK) GET /api/upload-profiles -> LABGRP's profile lists OPEN and NTK" || bad "MEM upload-profiles -> $CODE; LABGRP: '$(prof "$PMEM" "$G_LAB")'"
[ "$(prof "$PMEM" "$G_MEM")" = "ABSENT" ] && ok "MEMGRP has no profile row, so it is not listed" || note "MEMGRP listed: '$(prof "$PMEM" "$G_MEM")'"
api "$JLAB" GET /api/upload-profiles; PLAB="$BODY"
[ "$CODE" = "200" ] && [ "$(prof "$PLAB" "$G_LAB")" = "$K_OPEN" ] \
  && ok "L GET /api/upload-profiles -> LABGRP's profile lists OPEN only (NTK omitted: L may not assign it)" || bad "L upload-profiles -> $CODE; LABGRP: '$(prof "$PLAB" "$G_LAB")'"
{ grep -qF "$K_NTK" <<<"$PLAB" || grep -qF "$L_NTK" <<<"$PLAB" || grep -qF "$NTK" <<<"$PLAB"; } \
  && bad "LEAK: L's upload-profiles names NTK (key, name or id)" || ok "L's upload-profiles names NTK nowhere (key, name, id) and says nothing about an omission"
W5=$(wm)
api "$JMGR" PUT "/api/groups/$G_LAB/upload-profile" "{\"default_label_ids\":[\"$OPEN\",\"$(newuuid)\"]}"; U_CODE="$CODE"; U_BODY="$BODY"
[ "$U_CODE" = "404" ] && [ "$U_BODY" = "$NF_BODY" ] && grep -qF 'compartment not found' <<<"$U_BODY" \
  && ok "MGR: PUT [OPEN, unknown id] -> 404, byte-identical to the compartment routes' 'compartment not found'" || bad "PUT unknown -> $U_CODE '$U_BODY' vs '$NF_BODY'"
api "$JMGR" PUT "/api/groups/$G_LAB/upload-profile" "{\"default_label_ids\":[\"$OPEN\",\"$DARK\"]}"
[ "$CODE" = "404" ] && [ "$BODY" = "$NF_BODY" ] \
  && ok "MGR: PUT [OPEN, DARK (deactivated)] -> 404, the same body: an inactive label is not a default" || bad "PUT inactive -> $CODE '$BODY'"
[ "$(PROF_DB)" = "$(srt "$OPEN,$NTK")" ] && [ "$(aud "$W5" "action='group.upload_profile.updated'")" = "0" ] \
  && ok "nothing written: the profile is still {OPEN, NTK}, no audit row (id watermark)" || bad "a refused PUT changed the profile or audited ('$(PROF_DB)')"
api "$JLAB" GET "/api/groups/$G_LAB/upload-profile"; LG="$CODE"
api "$JLAB" PUT "/api/groups/$G_LAB/upload-profile" "{\"default_label_ids\":[\"$OPEN\"]}"; LP="$CODE"
[ "$LG" = "403" ] && [ "$LP" = "403" ] && [ "$(PROF_DB)" = "$(srt "$OPEN,$NTK")" ] \
  && ok "L (no groups.manage) -> 403 on GET and PUT of the role's profile; profile unchanged" || bad "L profile GET $LG / PUT $LP"

# ── 5: grant path unchanged ─────────────────────────────────────────────────
hdr "5 — the C2 grant path is still the only writer of group_compartments"
API_SRC="$REPO/backend/kuloko_api"
WR=$(grep -rnE '(INSERT[[:space:]]+INTO|DELETE[[:space:]]+FROM|UPDATE)[[:space:]]+group_compartments' --include='*.py' "$API_SRC" | sed "s|$API_SRC/||")
IN_C=$(grep -E '^routers/compartments\.py:' <<<"$WR" || true)
OUT_C=$(grep -vE '^routers/compartments\.py:' <<<"$WR" | sed '/^$/d' || true)
grep -qE 'INSERT[[:space:]]+INTO[[:space:]]+group_compartments' <<<"$IN_C" && grep -qE 'DELETE[[:space:]]+FROM[[:space:]]+group_compartments' <<<"$IN_C" \
  && ok "POSITIVE: routers/compartments.py holds the INSERT (grant) and the DELETE (revoke) — the grep can see the writers" \
  || bad "the grant/revoke SQL was not found in routers/compartments.py — the negative grep would be vacuous"
[ "$(grep -c . <<<"$IN_C")" = "2" ] && ok "exactly two writer statements there (grant, revoke)" || { note "writer statements in routers/compartments.py:"; sed 's/^/        /' <<<"$IN_C"; }
[ -z "$OUT_C" ] && ok "no INSERT/UPDATE/DELETE on group_compartments anywhere else in backend/kuloko_api (routers/groups.py included)" \
  || { bad "a second group_compartments writer:"; sed 's/^/        /' <<<"$OUT_C"; }
W6=$(wm)
api "$JMGR" DELETE "/api/compartments/$NTK/groups/$G_MEM"
[ "$CODE" = "200" ] && ok "MGR: DELETE /api/compartments/<NTK>/groups/<MEMGRP> -> 200 (revoke)" || bad "revoke -> $CODE $BODY"
[ "$(aud "$W6" "action='compartment.membership.revoked' AND success AND target_id='$NTK' AND detail->>'group_id'='$G_MEM'")" = "1" ] \
  && ok "audited: compartment.membership.revoked (id watermark)" || bad "no revoke audit row"
[ "$(reg_has "$JMEM" "$D")" = "NO" ] && ok "MEM no longer sees D (the revoke is live)" || bad "MEM still sees D after the revoke"
api "$JMEM" GET /api/upload-profiles
[ "$(prof "$BODY" "$G_LAB")" = "$K_OPEN" ] && ok "MEM's profile now offers OPEN only: the profile follows the grants, it grants nothing" || bad "MEM profile after revoke: '$(prof "$BODY" "$G_LAB")'"
W7=$(wm)
api "$JMGR" PUT "/api/compartments/$NTK/groups/$G_MEM"
[ "$CODE" = "200" ] && [ "$(aud "$W7" "action='compartment.membership.granted' AND success AND target_id='$NTK' AND detail->>'group_id'='$G_MEM'")" = "1" ] \
  && ok "MGR: PUT the grant back -> 200, audited compartment.membership.granted" || bad "re-grant -> $CODE $BODY"
[ "$(reg_has "$JMEM" "$D")" = "YES" ] && ok "MEM sees D again" || bad "MEM did not get D back"

if [ "${KEEP:-0}" = 1 ]; then
  hdr "HAND CHECK — fixture kept (KEEP=1)"
  note "MGR ($MGR): Labels screen lists '$L_OPEN' (open), '$L_NTK' (need-to-know), '$L_DARK' (dormant). (smoke password: handoff §3)"
  note "LAB ($LAB): upload picker offers '$L_OPEN' and not '$L_NTK'; the default labels pre-select '$L_OPEN' only."
  note "MEM ($MEM): the default labels pre-select '$L_OPEN' and '$L_NTK'."
  note "then remove it: RID=$RID CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac4b.sh"
fi

hdr "RESULT"
echo "log: $LOG"
if [ "$FAIL" -eq 0 ]; then echo "WP-AC4b checkpoint PASSED"; else echo "WP-AC4b checkpoint FAILED ($FAIL)"; exit 1; fi
