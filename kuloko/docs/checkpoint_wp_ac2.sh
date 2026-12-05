#!/usr/bin/env bash
# ============================================================================
# WP-AC2 checkpoint — every upload gets its own identity; replace is explicit
# and visibility-checked (docs/WP-AC2_DocumentIdentity_Kickoff.md §6, lines
# 1-15).
#
# EVERY NEGATIVE LINE HAS A POSITIVE CONTROL, WRITTEN FIRST. A refusal that
# "passes" because a login, a grant or a fixture is broken proves nothing.
# Audit assertions use an id WATERMARK, never a ts window (CLAUDE.md §6).
#
# Accounts (seeded by this script, idempotent, the tests/wpac1_setup.py shape):
#   MGR  zz-smoke-ac2-mgr-<rid>  compartments.manage + documents.compartment +
#                                source.upload/view, ceiling PROTECTED_B —
#                                creates the compartment, grants it to MEM's group
#   MEM  zz-smoke-ac2-mem-<rid>  Protected B, IN the test compartment
#   NON  zz-smoke-ac2-non-<rid>  Protected B, the same slugs as MEM, never a member
#   LOW  zz-smoke-ac2-low-<rid>  Protected A
# MEM and NON hold source.upload(.reindex), source.view, query.run,
# documents.compartment/govern/legalhold/purge and classification.downgrade
# (the downgrade slug only so MEM can retry and replace the Unclassified
# legacy fixture of line 11 at its own level; ε).
#
# Fixture names are run-scoped: the brief's `zz-ac2-a.txt` is
# `zz-ac2-a-<rid>.txt` here, so line 1's pattern is
# ^zz-ac2-a-<rid>__[0-9a-f]{12}\.txt$. Same rule, no cross-run collisions.
#
# Line 15 (the pin) and the O-1 negative of line 14 have no button; the rest
# also have a click test in docs/WP-AC2 §8.
#
# RUN on the k3s appliance, from the repo root, never concurrently with the suite:
#   bash docs/checkpoint_wp_ac2.sh
# Nothing to set first. It reaches the stack the appliance way: HTTP through
# the k8s ingress at https://query.rag.local (443), everything else through
# `sudo k3s kubectl -n rag exec deploy/<name>`. No Docker. It writes its own
# log to docs/run-logs/wp-ac2/ and prints the log's path at the end.
# The accounts use the smoke password this script seeds (handoff §3).
# Overrides, rarely needed: GATE, KUBECTL (default "sudo k3s kubectl"),
# K3S_NAMESPACE (default rag), LOG.
#
# The EXIT trap removes every fixture row, vector and file this run creates,
# via psql and the purge helpers (fixture teardown, not a bypass of anything
# under test; the app role has no DELETE on documents/legal_holds/ingest_*).
# KEEP=1 leaves everything for the rendered-pixels hand check (MEM inside, NON
# outside); CLEANUP_ONLY=1 then removes it. A full run takes ~20-30 minutes
# (line 10's 81-page PDF dominates).
#
# WP-AC3a (A-11): SETUP grants each group every level at or below its code in
# group_levels (was a group_classifications upsert, which AC3a froze). The
# access each account gets is identical; no assertion changed.
#
# WP-AC4a (2026-11-04, brief decision 3): MECHANICAL. Uploads send `labels`
# (was `compartment`); every tag read is the label set from document_labels
# (a comma list, the one id for this single-label fixture; document_compartments
# is frozen); the Prep token sends contract v3's "label_keys":[] (was
# "compartment_key":null — an unknown key would now be silently ignored). The
# EXIT trap also deletes the run's document_labels rows. No assertion changed.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"          # the k8s ingress, port 443
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
read -r -a KC <<<"${KUBECTL:-sudo k3s kubectl}"; NS="${K3S_NAMESPACE:-rag}"
SMOKE_PW="${SMOKE_PW:-compartment-smoke-password-55}"   # what SETUP seeds below
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RF=/mnt/data/shared/rag-files

RID="${RID:-ac2chk}"
MGR="zz-smoke-ac2-mgr-$RID"; MEM="zz-smoke-ac2-mem-$RID"
NON="zz-smoke-ac2-non-$RID"; LOW="zz-smoke-ac2-low-$RID"
CMP_KEY="zz-smoke-ac2-cmp-$RID"

DISP_A="zz-ac2-a-$RID.txt"                       # MEM's B document (lines 1,2,6,7,9,12)
DISP_T="zz-ac2-t-$RID.txt"                       # MEM's compartmented document (3,4,5,8)
DISP_N="zz-ac2-n-$RID.txt"                       # a name nobody has used (NON's baseline)
DISP_P="zz-ac2-p-$RID.txt"                       # NON's own Prep submission (8, positive)
DISP_S="zz-ac2-split-$RID.pdf"                   # the split PDF (10)
DISP_H="zz-ac2-Smith_interview-$RID.docx"        # variant (h) (13)
DISP_HX="zz-ac2-hnew-$RID.docx"                  # NON's never-seen docx baseline (13)
DISP_O="zz-ac2-o1-$RID.txt"                      # O-1 (14)
LEG="zz-ac2-legacy-$RID.txt"                     # the legacy document (11)
MISS="zz-ac2-missing__000000000000.txt"          # a well-formed identity that does not exist

CANARY_A="cobalt-wren-4417";   CANARY_A2="russet-kite-0385"
CANARY_LOW="umber-finch-2290"; CANARY_T="slate-heron-6631"; CANARY_T2="amber-ibis-7053"
CANARY_H="garnet-stoat-3318";  CANARY_HN="ochre-vole-9902";  CANARY_LEG="pewter-moth-5524"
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
mkdir -p "$REPO/docs/run-logs/wp-ac2"
LOG="${LOG:-$REPO/docs/run-logs/wp-ac2/checkpoint-$(date +%Y%m%d-%H%M%S).log}"
exec > >(tee "$LOG") 2>&1
echo "WP-AC2 checkpoint | $(git -C "$REPO" log -1 --oneline 2>/dev/null) | gate $GATE | log $LOG"

# Preflight: kubectl first (sudo asks for its password here, once), then the ingress.
"${KC[@]}" -n "$NS" get deploy kuloko-api kuloko-db node-red pre-ingest >/dev/null \
  || { echo "PREFLIGHT: '${KC[*]} -n $NS get deploy' failed. Run this on the appliance."; exit 1; }
c=$(curl -sk -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$c" != "000" ] || { echo "PREFLIGHT: $GATE does not answer (expected the k8s ingress on 443)"; exit 1; }
q(){ kx kuloko-db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
login(){ PW="$SMOKE_PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; }
# api <jar> <method> <path> [json] -> sets BODY/CODE (never call in $(...))
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' -b "$jar" -X "$m" "$GATE$p" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        ${d:+-d "$d"}); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
# upload <jar> <file> <multipart-name> <mime> [compartment-id] [replace-identity]
# -> body + code on the last line; split with up_split
upload(){ local args=(-sk -b "$1" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$2;filename=$3;type=$4")
  [ -n "${5:-}" ] && args+=(-F "labels=$5")
  [ -n "${6:-}" ] && args+=(-F "replace=$6")
  curl "${args[@]}"; }
up_split(){ UP_CODE=$(tail -n1 <<<"$1"); B=$(sed '$d' <<<"$1"); }
# idof <body> -> the stored identity (the response's `filename`)
idof(){ python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("filename") or "")
except Exception: print("")' <<<"$1"; }
# is_ident <identity> <display-name> -> YES when identity == <stem>__<12 hex><ext>
is_ident(){ python3 -c 'import os,re,sys
s,e=os.path.splitext(sys.argv[2])
print("YES" if re.fullmatch(re.escape(s)+r"__[0-9a-f]{12}"+re.escape(e), sys.argv[1]) else "NO")' "$1" "$2"; }
urlenc(){ python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }
ask(){ python3 -c 'import json,sys;print(json.dumps({"query":sys.argv[1]}))' "$2" \
  | curl -sk -b "$1" -X POST "$GATE/api/query" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }
jget(){ python3 -c 'import json,sys
try: v=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
for k in sys.argv[1].split("."): v = v.get(k) if isinstance(v, dict) else None
print(json.dumps(v) if isinstance(v,(list,dict)) else ("" if v is None else v))' "$1"; }
# src_field <query-json> <identity> <field> -> that source's field, or ABSENT
src_field(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ABSENT"); sys.exit()
s=next((s for s in d.get("sources") or [] if (s or {}).get("source")==sys.argv[1]), None)
print("ABSENT" if s is None else s.get(sys.argv[2], ""))' "$2" "$3" <<<"$1"; }
# reg_row <jar> <identity> -> "name|display_name" of the caller's register row, or ABSENT
reg_row(){ curl -sk -b "$1" "$GATE/api/documents?q=$(urlenc "$2")&limit=1000" | python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
r=next((r for r in d.get("documents",[]) if r.get("name")==sys.argv[1]), None)
print("ABSENT" if r is None else r["name"]+"|"+str(r.get("display_name")))' "$2"; }
# reg_count <jar> <q> <display-name> -> rows the caller sees with that display name
reg_count(){ curl -sk -b "$1" "$GATE/api/documents?q=$(urlenc "$2")&limit=1000" | python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print(sum(1 for r in d.get("documents",[]) if r.get("display_name")==sys.argv[1]))' "$3"; }
# qd <path> <json> -> Qdrant's reply. Qdrant is internal-only, so the POST runs
# inside kuloko-api, where the Service name `qdrant` resolves.
qd(){ kx kuloko-api python -c 'import sys, urllib.request
r = urllib.request.Request("http://qdrant:6333" + sys.argv[1], data=sys.argv[2].encode(),
                           headers={"Content-Type": "application/json"}, method="POST")
try: sys.stdout.write(urllib.request.urlopen(r, timeout=110).read().decode())
except Exception as e: sys.stdout.write(getattr(e, "read", lambda: b"")().decode())' "$1" "$2"; }
# pts <source> [needle] -> "<points> <points whose text contains needle>", all collections
pts(){ local c out total=0 hits=0
  for c in $COLLECTIONS; do
    out=$(qd "/collections/$c/points/scroll" \
      "{\"filter\":{\"must\":[{\"key\":\"source\",\"match\":{\"value\":\"$1\"}}]},\"limit\":1000,\"with_payload\":true,\"with_vector\":false}" \
      | python3 -c 'import json,sys
try: p=json.load(sys.stdin)["result"]["points"]
except Exception: p=[]
n=sys.argv[1]
print(len(p), sum(1 for x in p if n and n in ((x.get("payload") or {}).get("text") or "")))' "${2:-}")
    total=$((total + ${out% *})); hits=$((hits + ${out#* }))
  done
  echo "$total $hits"; }
# pts_any <name>... -> points (all collections) whose source is any of the names
pts_any(){ local c n total=0 body
  body=$(python3 -c 'import json,sys
print(json.dumps({"filter":{"must":[{"key":"source","match":{"any":sys.argv[1:]}}]},"exact":True}))' "$@")
  for c in $COLLECTIONS; do
    n=$(qd "/collections/$c/points/count" "$body" | python3 -c 'import json,sys
try: print(int(json.load(sys.stdin)["result"]["count"]))
except Exception: print(-1)')
    [ "$n" -lt 0 ] && { echo "ERR"; return; }
    total=$((total + n))
  done
  echo "$total"; }
status_of(){ q "SELECT status FROM ingest_files WHERE source_file='$1' ORDER BY first_seen_at DESC LIMIT 1;"; }
fin_epoch(){ local e; e=$(q "SELECT COALESCE(extract(epoch FROM finalized_at),0) FROM ingest_files WHERE source_file='$1' ORDER BY first_seen_at DESC LIMIT 1;"); echo "${e:-0}"; }
wait_finalized(){ local s=""
  for _ in $(seq 1 120); do s=$(status_of "$1"); [ "$s" = "finalized" ] && return 0; sleep 5; done
  echo "$s"; return 1; }
# wait_gen <source> <previous finalized epoch> -> 0 once a NEW generation finalized
wait_gen(){ local e
  for _ in $(seq 1 132); do
    e=$(fin_epoch "$1")
    awk "BEGIN{exit !($e > $2)}" && [ "$(status_of "$1")" = "finalized" ] && return 0
    sleep 5
  done; return 1; }
aud(){ q "SELECT count(*) FROM audit_log WHERE id > $1 AND $2;"; }
wm(){ q "SELECT COALESCE(max(id),0) FROM audit_log;"; }
# sidecar <identity> -> "<mtime_ns> <sha256>" of meta/<identity>.prep.json, or ABSENT
sidecar(){ kx kuloko-api python -c "
import hashlib, pathlib
p = pathlib.Path('$RF/meta/$1.prep.json')
print(f'{p.stat().st_mtime_ns} {hashlib.sha256(p.read_bytes()).hexdigest()}' if p.exists() else 'ABSENT')" 2>/dev/null; }
txt(){ printf 'WP-AC2 checkpoint fixture, run %s. Reference phrase: %s. %s This file exists only so the identity checkpoint can prove that a new upload never touches an existing document, that replace is explicit and visibility-checked, and that people see the file name rather than the stored identity. It clears the extraction floor comfortably.\n' "$RID" "$2" "${3:-}" > "$1"; }
mkdocx(){ python3 - "$1" "$2" <<'PY'
import sys, zipfile
path, text = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(path, "w") as z:
    z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    z.writestr("word/document.xml", '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' + text + '</w:t></w:r></w:p></w:body></w:document>')
PY
}
DOCX=application/vnd.openxmlformats-officedocument.wordprocessingml.document

WORK=$(mktemp -d)
cleanup(){
  kx kuloko-api python -c "
import asyncio, pathlib, time
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
RF = pathlib.Path('$RF')
for _ in range(18):
    if not [p for d in ('landing', 'pending', 'pending-code') for p in (RF / d).glob('zz-ac2-*$RID*')]:
        break
    time.sleep(5)
async def main():
    async with get_engine().connect() as c:
        rows = (await c.execute(text(
            \"SELECT document_name FROM document_classifications WHERE document_name LIKE 'zz-ac2-%' AND document_name LIKE :r \"
            \"UNION SELECT document_name FROM documents WHERE document_name LIKE 'zz-ac2-%' AND document_name LIKE :r \"
            \"UNION SELECT source_file FROM ingest_files WHERE source_file LIKE 'zz-ac2-%' AND source_file LIKE :r\"),
            {'r': '%$RID%'})).all()
    for (n,) in rows:
        await remove_vectors(await resolve_purge_names(n))
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents                WHERE document_name LIKE 'zz-ac2-%$RID%';
     DELETE FROM legal_holds              WHERE artifact_id   LIKE 'zz-ac2-%$RID%';
     DELETE FROM document_compartments    WHERE document_name LIKE 'zz-ac2-%$RID%';
     DELETE FROM document_labels          WHERE document_name LIKE 'zz-ac2-%$RID%';
     DELETE FROM document_governance      WHERE document_name LIKE 'zz-ac2-%$RID%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-ac2-%$RID%';
     DELETE FROM ingest_files             WHERE source_file   LIKE 'zz-ac2-%$RID%' OR filepath LIKE '%zz-ac2-%$RID%';
     DELETE FROM ingestion_events         WHERE display_name  LIKE 'zz-ac2-%$RID%';
     DELETE FROM document_labels         WHERE compartment_id IN (SELECT id FROM compartments WHERE key='${CMP_KEY}');
     DELETE FROM group_compartments       WHERE compartment_id IN (SELECT id FROM compartments WHERE key='${CMP_KEY}');
     DELETE FROM compartments             WHERE key='${CMP_KEY}';" >/dev/null
  kx kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta', 'purged'):
    for p in pathlib.Path('$RF/' + d).glob('zz-ac2-*$RID*'):
        p.unlink(missing_ok=True) if p.is_file() else None" 2>/dev/null
  # O-1: anything that escaped landing/ (there should be nothing; line 14).
  kx node-red sh -c "find /mnt/data -maxdepth 4 -name 'zz-ac2-o1-$RID*' -type f -exec rm -f {} +" 2>/dev/null
  rm -rf "$WORK"
}
if [ "${CLEANUP_ONLY:-0}" = 1 ]; then cleanup; echo "WP-AC2 fixture removed (rid $RID)"; exit 0; fi
if [ "${KEEP:-0}" = 1 ]; then trap 'rm -rf "$WORK"' EXIT; else trap cleanup EXIT; fi

# ── accounts ────────────────────────────────────────────────────────────────
hdr "SETUP — run-scoped accounts (idempotent; the tests/wpac1_setup.py shape)"
kxi kuloko-api env SMOKE_RUN_ID="$RID" python - <<'PY'
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ["SMOKE_RUN_ID"]
PW = "compartment-smoke-password-55"   # the tests/wpac1_setup.py smoke password
_PEER = ["source.upload", "source.upload.reindex", "source.view", "query.run",
         "documents.compartment", "documents.govern", "documents.legalhold",
         "documents.purge", "classification.downgrade"]
USERS = [
    (f"zz-smoke-ac2-mgr-{RID}", f"zz-smoke-ac2-mgrgrp-{RID}", "PROTECTED_B",
     ["compartments.manage", "documents.compartment", "source.upload", "source.view"]),
    (f"zz-smoke-ac2-mem-{RID}", f"zz-smoke-ac2-memgrp-{RID}", "PROTECTED_B", _PEER),
    (f"zz-smoke-ac2-non-{RID}", f"zz-smoke-ac2-nongrp-{RID}", "PROTECTED_B", _PEER),
    (f"zz-smoke-ac2-low-{RID}", f"zz-smoke-ac2-lowgrp-{RID}", "PROTECTED_A",
     ["source.upload", "source.view", "query.run"]),
]

async def main():
    async with get_engine().begin() as conn:
        for u, g, ceiling, slugs in USERS:
            await conn.execute(text(
                "INSERT INTO users (username, display_name, password_hash) VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, is_active = true, "
                "must_change_password = false, totp_enabled = false, totp_secret = NULL"),
                {"u": u, "h": hash_password(PW)})
            await conn.execute(text(
                "INSERT INTO groups (name, description) VALUES (:g, 'ephemeral WP-AC2 checkpoint group') "
                "ON CONFLICT (name) DO NOTHING"), {"g": g})
            await conn.execute(text(
                "INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
                "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"), {"g": g, "u": u})
            # WP-AC3a (A-11): levels are a SET in group_levels (group_classifications
            # is frozen, read by nothing). Every level at or below the code: the
            # migration's backfill rule, so the access is identical.
            await conn.execute(text(
                "DELETE FROM group_levels WHERE group_id = (SELECT id FROM groups WHERE name = :g)"),
                {"g": g})
            await conn.execute(text(
                "INSERT INTO group_levels (group_id, classification_id) "
                "SELECT g.id, c.id FROM groups g, classifications c WHERE g.name = :g "
                "AND c.rank <= (SELECT rank FROM classifications WHERE code = :c) "
                "ON CONFLICT DO NOTHING"),
                {"g": g, "c": ceiling})
            await conn.execute(text(
                "DELETE FROM group_permissions WHERE group_id = (SELECT id FROM groups WHERE name = :g)"),
                {"g": g})
            await conn.execute(text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT id, s FROM groups, unnest(CAST(:s AS text[])) s WHERE name = :g"),
                {"g": g, "s": slugs})
    await invalidate_permissions()
    r = get_redis()
    for u, *_ in USERS:
        await r.delete(f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}")
    print(f"WP-AC2 accounts ready (rid {RID})")

asyncio.run(main())
PY
for u in MGR MEM NON LOW; do
  n=$(q "SELECT count(*) FROM users WHERE username='${!u}';")
  [ "$n" = "1" ] || { bad "$u (${!u}) missing after setup — nothing below is evidence"; exit 1; }
done

JMGR=$(mktemp); echo "Login MGR:"; login "$JMGR" "$MGR"
JMEM=$(mktemp); echo "Login MEM:"; login "$JMEM" "$MEM"
JNON=$(mktemp); echo "Login NON:"; login "$JNON" "$NON"
JLOW=$(mktemp); echo "Login LOW:"; login "$JLOW" "$LOW"
for j in JMGR JMEM JNON JLOW; do
  c=$(curl -sk -b "${!j}" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "${j#J} login failed (auth/me -> $c) — nothing below is evidence"; exit 1; }
done

txt "$WORK/a.txt"   "$CANARY_A"
txt "$WORK/a2.txt"  "$CANARY_A" "Revision marker: $CANARY_A2."
txt "$WORK/low.txt" "$CANARY_LOW"
txt "$WORK/t.txt"   "$CANARY_T"
txt "$WORK/t2.txt"  "$CANARY_T2"
txt "$WORK/n.txt"   "outsider-baseline-$RID"
txt "$WORK/p.txt"   "prep-positive-$RID"
txt "$WORK/o1.txt"  "o1-probe-$RID"
txt "$WORK/leg.txt" "$CANARY_LEG"
txt "$WORK/leg2.txt" "$CANARY_LEG" "Replaced under its legacy name."
mkdocx "$WORK/h.docx"  "WP-AC2 variant h, run $RID. The interview reference phrase is $CANARY_H. Prose long enough to clear every extraction floor along the way to the vector store, describing nothing in particular."
mkdocx "$WORK/hn.docx" "WP-AC2 variant h outsider copy, run $RID. Its reference phrase is $CANARY_HN. Prose long enough to clear every extraction floor along the way to the vector store, describing nothing at all."

# ── 1: positive control ─────────────────────────────────────────────────────
hdr "1 — positive control: MEM's upload is stored under a minted identity"
up_split "$(upload "$JMEM" "$WORK/a.txt" "$DISP_A" text/plain)"
A_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(is_ident "$A_ID" "$DISP_A")" = "YES" ] \
  && ok "filename '$A_ID' matches ^<stem>__[0-9a-f]{12}\\.txt\$ for '$DISP_A'" \
  || { bad "upload -> $UP_CODE, filename '$A_ID' — nothing below is evidence"; exit 1; }
KEYS=$(python3 -c 'import json,sys;print(sorted(json.loads(sys.stdin.read()).keys()))' <<<"$B" 2>/dev/null)
[ "$KEYS" = "['filename', 'ok', 'size']" ] && ok "response keys still exactly {filename,ok,size} (A-15)" || bad "response keys: $KEYS"
wait_finalized "$A_ID" >/dev/null && ok "it reaches done (finalized)" || { bad "$A_ID did not finalize"; exit 1; }
[ "$(src_field "$(ask "$JMEM" "What is the reference phrase $CANARY_A about?")" "$A_ID" source)" = "$A_ID" ] \
  && ok "MEM finds it by its phrase (a source of MEM's answer)" || bad "MEM's answer does not cite $A_ID"
[ "$(reg_row "$JMEM" "$A_ID")" = "$A_ID|$DISP_A" ] && ok "register shows display name '$DISP_A' beside the identity" \
  || bad "register row: $(reg_row "$JMEM" "$A_ID")"
CLS_A=$(q "SELECT c.code FROM document_classifications dc JOIN classifications c ON c.id=dc.classification_id WHERE dc.document_name='$A_ID';")
[ "$CLS_A" = "PROTECTED_B" ] && ok "classified at MEM's ceiling (PROTECTED_B)" || bad "classification '$CLS_A'"

# ── 2: G-1 ──────────────────────────────────────────────────────────────────
hdr "2 — G-1: LOW's same-name upload is a NEW document; MEM's B document is untouched"
PTS_A=$(pts "$A_ID" "$CANARY_A")
[ "${PTS_A% *}" -gt 0 ] && [ "${PTS_A#* }" -gt 0 ] && ok "POSITIVE: MEM's document has vectors carrying its phrase ($PTS_A)" \
  || bad "MEM's document has no phrase-bearing vectors ($PTS_A) — the comparison below would be vacuous"
up_split "$(upload "$JLOW" "$WORK/low.txt" "$DISP_A" text/plain)"
LOW_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(is_ident "$LOW_ID" "$DISP_A")" = "YES" ] && [ "$LOW_ID" != "$A_ID" ] \
  && ok "LOW's '$DISP_A' -> 200, its own identity $LOW_ID" || bad "LOW upload -> $UP_CODE '$LOW_ID'"
wait_finalized "$LOW_ID" >/dev/null && ok "LOW's document finalized (any overwrite would have happened by now)" || bad "$LOW_ID did not finalize"
[ "$(q "SELECT c.code FROM document_classifications dc JOIN classifications c ON c.id=dc.classification_id WHERE dc.document_name='$A_ID';")" = "PROTECTED_B" ] \
  && ok "MEM's document: same identity, still PROTECTED_B" || bad "MEM's document level changed"
[ "$(pts "$A_ID" "$CANARY_A")" = "$PTS_A" ] && ok "MEM's document: same vector count and content ($PTS_A)" \
  || bad "MEM's vectors changed: $PTS_A -> $(pts "$A_ID" "$CANARY_A")"
[ "$(pts "$A_ID" "$CANARY_LOW" | cut -d' ' -f2)" = "0" ] && ok "none of LOW's text reached MEM's document" || bad "LOW's text is in MEM's document"
[ "$(src_field "$(ask "$JMEM" "What is the reference phrase $CANARY_A about?")" "$A_ID" source)" = "$A_ID" ] \
  && ok "MEM's document still answers its phrase" || bad "MEM's phrase no longer finds $A_ID"
[ "$(q "SELECT c.code FROM document_classifications dc JOIN classifications c ON c.id=dc.classification_id WHERE dc.document_name='$LOW_ID';")" = "PROTECTED_A" ] \
  && ok "LOW's is a new PROTECTED_A document" || bad "LOW's document level wrong"
[ "$(q "SELECT count(*) FROM documents WHERE display_name='$DISP_A' AND document_name IN ('$A_ID','$LOW_ID');")" = "2" ] \
  && ok "two documents rows, one display name" || bad "documents rows for '$DISP_A' wrong"

# ── 3: G-2 ──────────────────────────────────────────────────────────────────
hdr "3 — G-2: NON's upload of a compartmented name is just a new document"
api "$JMGR" POST /api/compartments "{\"key\":\"$CMP_KEY\",\"label\":\"AC2 $RID\"}"
CMP=$(jget id <<<"$BODY")
[ -n "$CMP" ] && [ "$CMP" != "ERR" ] || { bad "compartment create failed: $BODY"; exit 1; }
MEMGRP=$(q "SELECT id FROM groups WHERE name='zz-smoke-ac2-memgrp-${RID}';")
api "$JMGR" PUT "/api/compartments/$CMP/groups/$MEMGRP"
[ "$CODE" = "200" ] || { bad "grant to MEM's group -> $CODE"; exit 1; }
up_split "$(upload "$JMEM" "$WORK/t.txt" "$DISP_T" text/plain "$CMP")"
T_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(is_ident "$T_ID" "$DISP_T")" = "YES" ] && ok "MEM uploads + tags $T_ID into the compartment" \
  || { bad "MEM tagged upload -> $UP_CODE '$T_ID'"; exit 1; }
wait_finalized "$T_ID" >/dev/null || bad "$T_ID did not finalize"
[ "$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='$T_ID';")" = "$CMP" ] \
  && ok "POSITIVE: the tag row is written" || bad "tag row missing"
[ "$(reg_row "$JMEM" "$T_ID")" = "$T_ID|$DISP_T" ] && ok "POSITIVE: MEM (member) sees it" || bad "MEM cannot see $T_ID"
[ "$(reg_row "$JNON" "$T_ID")" = "ABSENT" ] && ok "NON (not a member) does not" || bad "LEAK: NON sees $T_ID"
PTS_T=$(pts "$T_ID" "$CANARY_T")
up_split "$(upload "$JNON" "$WORK/n.txt" "$DISP_N" text/plain)"; N_CODE="$UP_CODE"; N_B="$B"; N_ID=$(idof "$B")
up_split "$(upload "$JNON" "$WORK/n.txt" "$DISP_T" text/plain)"; S_CODE="$UP_CODE"; S_B="$B"; NT_ID=$(idof "$B")
[ "$N_CODE" = "200" ] && [ "$(is_ident "$N_ID" "$DISP_N")" = "YES" ] && ok "POSITIVE: NON's never-seen name -> 200, $N_ID" \
  || bad "NON never-seen upload -> $N_CODE '$N_ID'"
[ "$S_CODE" = "200" ] && [ "$(is_ident "$NT_ID" "$DISP_T")" = "YES" ] && [ "$NT_ID" != "$T_ID" ] \
  && ok "NON's '$DISP_T' -> 200 with a fresh identity $NT_ID (no 404)" || bad "NON same-name upload -> $S_CODE '$NT_ID'"
[ -n "$N_ID" ] && [ -n "$NT_ID" ] && [ "${N_B//$N_ID/<ID>}" = "${S_B//$NT_ID/<ID>}" ] \
  && ok "the two responses are byte-identical but for the identity (nothing says the name was taken)" \
  || bad "ORACLE: responses differ: '$N_B' vs '$S_B'"
grep -qiF 'compartment' <<<"$S_B" && bad "LEAK: 'compartment' in NON's response" || ok "no compartment substring in NON's response"
[ "$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='$T_ID';")" = "$CMP" ] && [ "$(pts "$T_ID" "$CANARY_T")" = "$PTS_T" ] \
  && ok "MEM's compartmented document untouched (tag, vectors)" || bad "MEM's $T_ID changed"
[ -z "$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='$NT_ID';")" ] \
  && ok "NON's new document inherits no tag" || bad "NON's $NT_ID inherited a tag"

# ── 4: replace, positive ────────────────────────────────────────────────────
hdr "4 — replace, positive: MEM replaces their own document by identity"
api "$JMEM" PATCH "/api/documents/$(urlenc "$T_ID")/governance" '{"department":"AC2 checkpoint"}'
[ "$CODE" = "200" ] && ok "governance set on $T_ID (fixture)" || bad "governance PATCH -> $CODE"
GEN=$(fin_epoch "$T_ID"); W=$(wm)
up_split "$(upload "$JMEM" "$WORK/t2.txt" "$DISP_T" text/plain "" "$T_ID")"
[ "$UP_CODE" = "200" ] && [ "$(idof "$B")" = "$T_ID" ] && ok "replace -> 200, the SAME identity" || bad "replace -> $UP_CODE '$(idof "$B")'"
wait_gen "$T_ID" "$GEN" && ok "a new generation finalized" || bad "replacement never finalized"
P4=$(pts "$T_ID" "$CANARY_T2"); P4OLD=$(pts "$T_ID" "$CANARY_T")
[ "${P4#* }" -gt 0 ] && ok "new content is in the document ($P4)" || bad "new content missing ($P4)"
[ "${P4OLD#* }" = "0" ] && ok "old content is gone from the document" || bad "old content still indexed ($P4OLD)"
[ "$(src_field "$(ask "$JMEM" "What is the reference phrase $CANARY_T2 about?")" "$T_ID" source)" = "$T_ID" ] \
  && ok "the new content answers" || bad "the new phrase does not find $T_ID"
[ "$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='$T_ID';")" = "$CMP" ] && ok "tag kept" || bad "tag lost"
[ "$(q "SELECT department FROM document_governance WHERE document_name='$T_ID';")" = "AC2 checkpoint" ] && ok "governance kept" || bad "governance lost"
[ "$(aud "$W" "action='ingest.upload' AND success AND target_id='$T_ID' AND detail->>'replace'='true'")" = "1" ] \
  && ok "audited: ingest.upload, replace=true (id watermark)" || bad "no replace audit row"
[ "$(q "SELECT count(*) FROM documents WHERE document_name='$T_ID';")" = "1" ] && ok "no new identity row" || bad "documents row count for $T_ID wrong"

# ── 5: replace, hidden target ───────────────────────────────────────────────
hdr "5 — replace, hidden target: NON gets the same 404 as for a missing identity"
P5=$(pts "$T_ID" "$CANARY_T2"); W=$(wm)
up_split "$(upload "$JNON" "$WORK/n.txt" "$DISP_T" text/plain "" "$MISS")"; M_CODE="$UP_CODE"; M_B="$B"
up_split "$(upload "$JNON" "$WORK/n.txt" "$DISP_T" text/plain "" "$T_ID")"
[ "$UP_CODE" = "404" ] && [ "$M_CODE" = "404" ] && [ "$B" = "$M_B" ] && grep -qF 'document not found' <<<"$B" \
  && ok "NON replace of $T_ID -> 404 'document not found', byte-identical to $MISS" \
  || bad "ORACLE: hidden=$UP_CODE '$B' missing=$M_CODE '$M_B'"
[ "$(aud "$W" "action='ingest.replace' AND NOT success AND target_id='$T_ID'")" -ge 1 ] \
  && ok "POSITIVE: the refusal reached the replace check (ingest.replace, success=false)" || bad "no ingest.replace refusal row"
[ "$(aud "$W" "action='ingest.upload' AND success AND target_id='$T_ID'")" = "0" ] && ok "no ingest.upload success row for $T_ID" \
  || bad "an ingest.upload success row exists for $T_ID"
[ "$(pts "$T_ID" "$CANARY_T2")" = "$P5" ] && [ "$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='$T_ID';")" = "$CMP" ] \
  && ok "MEM's document untouched" || bad "MEM's document changed"
[ "$(q "SELECT count(*) FROM document_classifications WHERE document_name='$MISS';")" = "0" ] && ok "nothing created for $MISS" || bad "$MISS was created"
NON_404="$B"

# ── 6: replace, above clearance ─────────────────────────────────────────────
hdr "6 — replace, above clearance: LOW gets the same uniform 404"
GEN=$(fin_epoch "$LOW_ID")
up_split "$(upload "$JLOW" "$WORK/low.txt" "$DISP_A" text/plain "" "$LOW_ID")"
[ "$UP_CODE" = "200" ] && [ "$(idof "$B")" = "$LOW_ID" ] && ok "POSITIVE: LOW replaces LOW's own document -> 200" || bad "LOW own replace -> $UP_CODE"
P6=$(pts "$A_ID" "$CANARY_A"); W=$(wm)
up_split "$(upload "$JLOW" "$WORK/low.txt" "$DISP_A" text/plain "" "$MISS")"; M_B="$B"
up_split "$(upload "$JLOW" "$WORK/low.txt" "$DISP_A" text/plain "" "$A_ID")"
[ "$UP_CODE" = "404" ] && [ "$B" = "$M_B" ] && [ "$B" = "$NON_404" ] \
  && ok "LOW replace of MEM's B $A_ID -> 404, identical to a missing identity and to line 5" \
  || bad "ORACLE: LOW replace -> $UP_CODE '$B' (missing '$M_B', line 5 '$NON_404')"
[ "$(aud "$W" "action='ingest.upload' AND success AND target_id='$A_ID'")" = "0" ] && [ "$(pts "$A_ID" "$CANARY_A")" = "$P6" ] \
  && ok "MEM's document untouched, no upload audited" || bad "MEM's $A_ID changed"
wait_gen "$LOW_ID" "$GEN" >/dev/null || note "LOW's own replacement still settling (not asserted)"

# ── 7: G-10 ─────────────────────────────────────────────────────────────────
hdr "7 — G-10: a held document cannot be replaced"
api "$JMEM" POST "/api/documents/$(urlenc "$A_ID")/hold" '{"reason":"AC2 checkpoint"}'
[ "$CODE" = "200" ] && ok "MEM (documents.legalhold) applies a hold on $A_ID" || bad "hold -> $CODE $BODY"
GEN=$(fin_epoch "$A_ID"); P7=$(pts "$A_ID" "$CANARY_A"); W=$(wm)
up_split "$(upload "$JMEM" "$WORK/a2.txt" "$DISP_A" text/plain "" "$A_ID")"
[ "$UP_CODE" = "409" ] && grep -qF 'under legal hold' <<<"$B" && ok "replace of the held document -> 409 'under legal hold'" \
  || bad "held replace -> $UP_CODE '$B'"
[ "$(pts "$A_ID" "$CANARY_A")" = "$P7" ] && [ "$(pts "$A_ID" "$CANARY_A2" | cut -d' ' -f2)" = "0" ] && [ "$(fin_epoch "$A_ID")" = "$GEN" ] \
  && ok "content unchanged (vectors, no new text, no new generation)" || bad "held document changed"
[ "$(aud "$W" "action='ingest.upload' AND success AND target_id='$A_ID'")" = "0" ] && ok "no ingest.upload success row" || bad "upload audited on a held document"
api "$JMEM" POST "/api/documents/$(urlenc "$A_ID")/hold/release" '{"reason":"AC2 checkpoint"}'
[ "$CODE" = "200" ] && ok "released" || bad "release -> $CODE"
up_split "$(upload "$JMEM" "$WORK/a2.txt" "$DISP_A" text/plain "" "$A_ID")"
[ "$UP_CODE" = "200" ] && [ "$(idof "$B")" = "$A_ID" ] && ok "POSITIVE: after release the replace succeeds (same identity)" || bad "post-release replace -> $UP_CODE"
wait_gen "$A_ID" "$GEN" && [ "$(pts "$A_ID" "$CANARY_A2" | cut -d' ' -f2)" -gt 0 ] && ok "the replacement is indexed" || bad "post-release replacement not indexed"

# ── 8: G-8 (Prep) ───────────────────────────────────────────────────────────
hdr "8 — G-8: a Prep token naming a target NON cannot see is useless to NON"
curl -sk -b "$JMEM" "$GATE/api/prep/bootstrap" -o "$WORK/boot.json"
DV=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["extraction_profile"]["docling_version"])' "$WORK/boot.json" 2>/dev/null)
PH=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["extraction_profile"]["profile_hash"])' "$WORK/boot.json" 2>/dev/null)
sha(){ python3 -c 'import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"; }
token(){ # token <jar> <file> <display> <replace|''> -> TOK_CODE, TOK_BODY
  local r='null'; [ -n "$4" ] && r="\"$4\""
  api "$1" POST /api/prep/token "{\"source_sha256\":\"$(sha "$2")\",\"filename\":\"$3\",\"classification_rank\":2,\"label_keys\":[],\"replace\":$r}"
  TOK_CODE="$CODE"; TOK_BODY="$BODY"; }
submit(){ # submit <jar> <file> <token> -> prints the response
  printf '{"token":"%s","docling_version":"%s","profile_hash":"%s","extraction_sha256":"","build_id":"0.1.0","ocr_pass":false}' \
    "$3" "$DV" "$PH" > "$WORK/man.json"
  curl -sk -b "$1" -X POST "$GATE/api/prep/submit" -H 'X-Kuloko-CSRF: 1' \
    -F "manifest=<$WORK/man.json" -F "source=@$2;type=text/plain"; }
kx kuloko-api python -c "
import json, pathlib
p = pathlib.Path('$RF/meta/$T_ID.prep.json'); p.parent.mkdir(parents=True, exist_ok=True)
p.write_text(json.dumps({'zz_ac2_sentinel': '$RID'}), encoding='utf-8')" 2>/dev/null
SIDE0=$(sidecar "$T_ID")
[ "$SIDE0" != "ABSENT" ] && [ -n "$SIDE0" ] && ok "sentinel sidecar planted for $T_ID (meta/<identity>.prep.json)" \
  || bad "could not plant the sentinel sidecar — the mtime check below would be vacuous"
token "$JMEM" "$WORK/t2.txt" "$DISP_T" "$T_ID"; MEM_TOK=$(jget token <<<"$TOK_BODY")
[ "$TOK_CODE" = "200" ] && [ -n "$MEM_TOK" ] && ok "POSITIVE: MEM (who can see $T_ID) gets a replace token" || bad "MEM replace token -> $TOK_CODE $TOK_BODY"
token "$JNON" "$WORK/p.txt" "$DISP_P" ""; NON_TOK=$(jget token <<<"$TOK_BODY")
R=$(submit "$JNON" "$WORK/p.txt" "$NON_TOK")
[ "$(jget outcome <<<"$R")" = "accepted-fallback" ] && ok "POSITIVE: NON's own new-document submit is accepted (the submit path works for NON)" \
  || bad "NON's own submit: $R"
P8=$(pts "$T_ID" "$CANARY_T2"); W=$(wm)
R=$(submit "$JNON" "$WORK/t2.txt" "$MEM_TOK")
[ "$(jget outcome <<<"$R")" = "rejected" ] && ok "NON submitting MEM's replace token -> rejected ($(jget reason <<<"$R"))" || bad "NON submit with MEM's token: $R"
SIDE1=$(sidecar "$T_ID")
[ "$SIDE1" = "$SIDE0" ] && ok "no sidecar for $T_ID removed or written (mtime + hash unchanged)" || bad "G-8: sidecar changed: '$SIDE0' -> '$SIDE1'"
[ "$(aud "$W" "action='ingest.upload' AND success AND target_id='$T_ID'")" = "0" ] && [ "$(pts "$T_ID" "$CANARY_T2")" = "$P8" ] \
  && ok "MEM's document untouched" || bad "MEM's $T_ID changed by NON's submit"
token "$JNON" "$WORK/t2.txt" "$DISP_T" "$MISS"; M_C="$TOK_CODE"; M_B="$TOK_BODY"
token "$JNON" "$WORK/t2.txt" "$DISP_T" "$T_ID"
[ "$TOK_CODE" = "404" ] && [ "$M_C" = "404" ] && [ "$TOK_BODY" = "$M_B" ] \
  && ok "NON asking for a token naming $T_ID -> 404, byte-identical to $MISS" || bad "ORACLE: token hidden=$TOK_CODE '$TOK_BODY' missing=$M_C '$M_B'"

# ── 9: retry ────────────────────────────────────────────────────────────────
hdr "9 — Retry is a replace of itself: same identity, no second register row"
ROWS0=$(reg_count "$JMEM" "zz-ac2-a-$RID" "$DISP_A"); DOCS0=$(q "SELECT count(*) FROM documents WHERE display_name='$DISP_A';")
[ "$ROWS0" = "2" ] && ok "POSITIVE: MEM sees both '$DISP_A' documents (its own B and LOW's A) before the retry" || bad "rows before retry: $ROWS0"
GEN=$(fin_epoch "$A_ID"); W=$(wm)
api "$JMEM" POST "/api/documents/$(urlenc "$A_ID")/reingest"
[ "$CODE" = "200" ] && [ "$(jget name <<<"$BODY")" = "$A_ID" ] && ok "reingest -> 200, name $A_ID" || bad "reingest -> $CODE $BODY"
wait_gen "$A_ID" "$GEN" && ok "the retry finalized as a new generation of the same document" || bad "retry never finalized"
[ "$(reg_count "$JMEM" "zz-ac2-a-$RID" "$DISP_A")" = "$ROWS0" ] && [ "$(q "SELECT count(*) FROM documents WHERE display_name='$DISP_A';")" = "$DOCS0" ] \
  && ok "no second register row, no new identity" || bad "retry created a document"
[ "$(aud "$W" "action='ingest.upload' AND success AND target_id='$A_ID' AND detail->>'replace'='true'")" -ge 1 ] \
  && ok "audited as a replace of $A_ID" || bad "retry not audited as a replace"

# ── 10: split PDF ───────────────────────────────────────────────────────────
hdr "10 — split PDF: pages are <identity-stem>-page-N.pdf; one register row; purge removes every page"
kx pre-ingest python3 -c "
import fitz, sys
d = fitz.open()
body = ('WP-AC2 split fixture, run $RID. Every page of this document must carry the '
        'minted identity stem so the register shows one row and purge removes every '
        'page. Padding keeps the born-digital fast path, well past the thin-text floor. ')
for i in range(81):
    p = d.new_page()
    p.insert_textbox(fitz.Rect(54, 54, 540, 780), f'Page {i+1} of 81. ' + body * 2, fontsize=11)
sys.stdout.buffer.write(d.tobytes())" > "$WORK/split.pdf" 2>/dev/null
[ -s "$WORK/split.pdf" ] && ok "81-page fixture built (over PDF_SPLIT_MIN_PAGES=80)" || bad "split fixture not built"
up_split "$(upload "$JMEM" "$WORK/split.pdf" "$DISP_S" application/pdf)"
S_ID=$(idof "$B"); S_STEM="${S_ID%.pdf}"
[ "$UP_CODE" = "200" ] && [ "$(is_ident "$S_ID" "$DISP_S")" = "YES" ] && ok "uploaded as $S_ID" || bad "split upload -> $UP_CODE '$S_ID'"
NP=0
for _ in $(seq 1 90); do
  NP=$(q "SELECT count(*) FROM ingest_files WHERE source_file LIKE '$S_STEM-page-%' AND status IN ('finalized','skipped_empty');")
  [ "${NP:-0}" -ge 81 ] && break; sleep 10
done
[ "${NP:-0}" -ge 81 ] && ok "all 81 pages terminal ($NP)" || bad "pages terminal: ${NP:-0}/81"
PAGES=$(q "SELECT source_file FROM ingest_files WHERE source_file LIKE '$S_STEM-page-%' ORDER BY source_file;")
python3 -c 'import re,sys
stem=sys.argv[1]; names=[l for l in sys.stdin.read().split() if l]
sys.exit(0 if names and all(re.fullmatch(re.escape(stem)+r"-page-\d+\.pdf", n) for n in names) else 1)' "$S_STEM" <<<"$PAGES" \
  && ok "every page is $S_STEM-page-N.pdf" || bad "page names: $(head -3 <<<"$PAGES")"
PAGE1=$(head -1 <<<"$PAGES")
[ "$(reg_count "$JMEM" "zz-ac2-split-$RID" "$DISP_S")" = "1" ] && [ "$(reg_row "$JMEM" "$S_ID")" = "$S_ID|$DISP_S" ] \
  && ok "the register shows ONE row, '$DISP_S'" || bad "register rows for the split PDF wrong"
# shellcheck disable=SC2086  # page names carry no whitespace
BEFORE=$(pts_any $PAGES)
[ "$BEFORE" != "ERR" ] && [ "${BEFORE:-0}" -gt 0 ] && ok "POSITIVE: the pages have vectors ($BEFORE, first page $PAGE1)" \
  || bad "no page vectors ($BEFORE) — the purge check below would be vacuous"
api "$JMEM" POST "/api/documents/$(urlenc "$S_ID")/purge" '{"confirm":true}'
[ "$CODE" = "200" ] && grep -qF '"purged"' <<<"$BODY" && ok "purge of $S_ID -> 200" || bad "purge -> $CODE $BODY"
# shellcheck disable=SC2086
LEFT=$(pts_any $PAGES)
[ "$LEFT" = "0" ] && ok "no vectors left for any page (resolve_purge_names)" || bad "page vectors after the purge: $LEFT"
[ "$(q "SELECT count(*) FROM ingest_files WHERE source_file LIKE '$S_STEM-page-%';")" = "0" ] && [ "$(q "SELECT count(*) FROM document_classifications WHERE document_name='$S_ID';")" = "0" ] \
  && ok "no page accounting rows, no mapping row" || bad "purge left rows behind"

# ── 11: legacy ──────────────────────────────────────────────────────────────
hdr "11 — legacy: a pre-AC2 document works under its old name; display name = its name"
kxi node-red sh -c 'cat > "$1"' sh "$RF/pending/$LEG" < "$WORK/leg.txt" >/dev/null 2>&1
for _ in $(seq 1 90); do [ "$(pts "$LEG" | cut -d' ' -f1)" -gt 0 ] && break; sleep 5; done
# A pre-AC2 upload always had a mapping row and never a documents row.
q "INSERT INTO document_classifications (document_name, classification_id) SELECT '$LEG', id FROM classifications WHERE code='UNCLASSIFIED' ON CONFLICT (document_name) DO NOTHING;" >/dev/null
[ "$(pts "$LEG" | cut -d' ' -f1)" -gt 0 ] && ok "POSITIVE: legacy fixture $LEG ingested under its own name (the legacy pending drop)" \
  || bad "legacy fixture not ingested — line 11 is not evidence"
[ "$(q "SELECT count(*) FROM documents WHERE document_name='$LEG';")" = "0" ] && ok "it has no documents row (legacy)" || bad "legacy fixture has a documents row"
[ "$(reg_row "$JMEM" "$LEG")" = "$LEG|$LEG" ] && ok "listed, display name = its name" || bad "register: $(reg_row "$JMEM" "$LEG")"
api "$JMEM" GET "/api/documents/$(urlenc "$LEG")/details"
[ "$CODE" = "200" ] && [ "$(jget display_name <<<"$BODY")" = "$LEG" ] && ok "opened (details), display_name = its name" || bad "details -> $CODE $(jget display_name <<<"$BODY")"
C=$(curl -sk -b "$JMEM" -D "$WORK/legh" -o /dev/null -w '%{http_code}' "$GATE/api/documents/$(urlenc "$LEG")")
[ "$C" = "200" ] && grep -qiF "filename=\"$LEG\"" "$WORK/legh" && ok "downloaded, Content-Disposition carries '$LEG'" || bad "download -> $C"
GEN=$(fin_epoch "$LEG")
api "$JMEM" POST "/api/documents/$(urlenc "$LEG")/reingest"
[ "$CODE" = "200" ] && [ "$(jget name <<<"$BODY")" = "$LEG" ] && ok "retried under its old name" || bad "legacy retry -> $CODE $BODY"
wait_gen "$LEG" "$GEN" || note "legacy retry still settling"
up_split "$(upload "$JMEM" "$WORK/leg2.txt" "$LEG" text/plain "" "$LEG")"
[ "$UP_CODE" = "200" ] && [ "$(idof "$B")" = "$LEG" ] && ok "replaced under its old name" || bad "legacy replace -> $UP_CODE '$(idof "$B")'"
[ "$(q "SELECT count(*) FROM documents WHERE document_name='$LEG';")" = "0" ] && [ "$(reg_row "$JMEM" "$LEG")" = "$LEG|$LEG" ] \
  && ok "still no documents row; still one row, display name = its name" || bad "legacy fixture renamed or duplicated"

# ── 12: display names ───────────────────────────────────────────────────────
hdr "12 — display names: register, details, events feed, query sources, download"
[ "$(reg_row "$JMEM" "$A_ID")" = "$A_ID|$DISP_A" ] && ok "register: '$DISP_A'" || bad "register: $(reg_row "$JMEM" "$A_ID")"
api "$JMEM" GET "/api/documents/$(urlenc "$A_ID")/details"
[ "$CODE" = "200" ] && [ "$(jget display_name <<<"$BODY")" = "$DISP_A" ] && ok "details: '$DISP_A'" || bad "details -> $CODE"
api "$JMEM" GET "/api/ingestion/events?display_name=$(urlenc "$A_ID")&limit=50"
EV=$(python3 -c 'import json,sys
ev=json.loads(sys.stdin.read()).get("events",[])
print("YES" if ev and all(e.get("document_display_name")==sys.argv[1] for e in ev) else "NO:%d" % len(ev))' "$DISP_A" <<<"$BODY")
[ "$EV" = "YES" ] && ok "events feed: every row's document_display_name is '$DISP_A'" || bad "events feed: $EV"
ANS=$(ask "$JMEM" "What is the reference phrase $CANARY_A about?")
[ "$(src_field "$ANS" "$A_ID" display_name)" = "$DISP_A" ] && ok "query sources: '$DISP_A' beside $A_ID" || bad "query source display_name: $(src_field "$ANS" "$A_ID" display_name)"
[ "$(src_field "$ANS" "$A_ID" source)" = "$A_ID" ] && ! grep -qF "$A_ID" <<<"$(jget answer <<<"$ANS")" \
  && ok "answer text never shows the identity (γ), though the source carries it" || bad "the answer text shows $A_ID"
C=$(curl -sk -b "$JMEM" -D "$WORK/ah" -o /dev/null -w '%{http_code}' "$GATE/api/documents/$(urlenc "$A_ID")")
[ "$C" = "200" ] && grep -qiF "filename=\"$DISP_A\"" "$WORK/ah" && ! grep -qiF "$A_ID" "$WORK/ah" \
  && ok "download: Content-Disposition carries '$DISP_A', not the identity" || bad "download -> $C $(grep -i disposition "$WORK/ah")"

# ── 13: variant (h) ─────────────────────────────────────────────────────────
hdr "13 — variant (h): NON uploads '$DISP_H' while a compartmented one exists"
up_split "$(upload "$JMEM" "$WORK/h.docx" "$DISP_H" "$DOCX" "$CMP")"
H_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(is_ident "$H_ID" "$DISP_H")" = "YES" ] && ok "MEM's compartmented $H_ID" || { bad "MEM docx -> $UP_CODE"; }
wait_finalized "$H_ID" >/dev/null || bad "$H_ID did not finalize"
PH13=$(pts "$H_ID" "$CANARY_H")
[ "${PH13#* }" -gt 0 ] && [ "$(src_field "$(ask "$JMEM" "What is the interview reference phrase $CANARY_H?")" "$H_ID" source)" = "$H_ID" ] \
  && ok "POSITIVE: MEM's search returns theirs" || bad "MEM cannot find $H_ID ($PH13)"
up_split "$(upload "$JNON" "$WORK/hn.docx" "$DISP_HX" "$DOCX")"; X_CODE="$UP_CODE"; X_B="$B"; X_ID=$(idof "$B")
up_split "$(upload "$JNON" "$WORK/hn.docx" "$DISP_H" "$DOCX")"; NH_ID=$(idof "$B")
[ "$X_CODE" = "200" ] && [ "$UP_CODE" = "200" ] && [ "$(is_ident "$NH_ID" "$DISP_H")" = "YES" ] && [ "$NH_ID" != "$H_ID" ] \
  && ok "NON's '$DISP_H' -> 200, fresh identity $NH_ID (no 404)" || bad "NON variant-h upload -> $UP_CODE '$NH_ID'"
[ -n "$X_ID" ] && [ -n "$NH_ID" ] && [ "${X_B//$X_ID/<ID>}" = "${B//$NH_ID/<ID>}" ] \
  && ok "byte-identical to NON's never-seen docx but for the identity (line 3's outcome)" || bad "ORACLE: '$X_B' vs '$B'"
[ "$(python3 -c 'import json,sys;print(sorted(json.loads(sys.stdin.read()).keys()))' <<<"$B" 2>/dev/null)" = "$(python3 -c 'import json,sys;print(sorted(json.loads(sys.stdin.read()).keys()))' <<<"$S_B" 2>/dev/null)" ] \
  && ok "same response shape as line 3" || bad "shape differs from line 3"
wait_finalized "$NH_ID" >/dev/null || note "NON's docx still settling"
[ "$(q "SELECT string_agg(compartment_id::text, ',' ORDER BY compartment_id::text) FROM document_labels WHERE document_name='$H_ID';")" = "$CMP" ] && [ "$(pts "$H_ID" "$CANARY_H")" = "$PH13" ] \
  && [ "$(pts "$H_ID" "$CANARY_HN" | cut -d' ' -f2)" = "0" ] && ok "MEM's document untouched (tag, vectors, no outsider text)" || bad "MEM's $H_ID changed"
[ "$(src_field "$(ask "$JMEM" "What is the interview reference phrase $CANARY_H?")" "$H_ID" source)" = "$H_ID" ] \
  && ok "MEM's search still returns theirs" || bad "MEM's search lost $H_ID"

# ── 14: O-1 ─────────────────────────────────────────────────────────────────
hdr "14 — O-1: a multipart name with ../ is stored under a minted identity inside landing/"
up_split "$(upload "$JMEM" "$WORK/o1.txt" "../../$DISP_O" text/plain)"
O_ID=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ "$(is_ident "$O_ID" "$DISP_O")" = "YES" ] && ok "200, stored as $O_ID (basename only, no path)" \
  || bad "O-1 upload -> $UP_CODE '$O_ID'"
[ "$(q "SELECT display_name FROM documents WHERE document_name='$O_ID';")" = "$DISP_O" ] && ok "display name is the basename '$DISP_O'" || bad "O-1 display name wrong"
wait_finalized "$O_ID" >/dev/null || note "O-1 upload still settling"
INSIDE=$(kx node-red sh -c "ls $RF/landing $RF/pending $RF/processed 2>/dev/null | grep -cxF '$O_ID' || true" 2>/dev/null)
[ "${INSIDE:-0}" -ge 1 ] && ok "POSITIVE: the file is in rag-files (landing -> pending -> processed)" || bad "O-1 file not found inside rag-files — the escape check would be vacuous"
ESC=$(kx node-red sh -c "find /mnt/data -maxdepth 4 -name 'zz-ac2-o1-$RID*' 2>/dev/null" 2>/dev/null \
      | grep -vE "^$RF/(landing|pending|pending-code|processed|failed|meta|purged)/" || true)
[ -z "$ESC" ] && ok "nothing written outside rag-files/<stage>/" || bad "O-1 ESCAPE: $ESC"

# ── 15: pin ─────────────────────────────────────────────────────────────────
hdr "15 — pin: no router derives an identity from an uploaded file name except through document_identity"
PIN=$(python3 - "$REPO/backend/kuloko_api/routers" <<'PY'
import pathlib, re, sys
r = pathlib.Path(sys.argv[1])
bad = []
# (a) every doc_name assignment in the upload/submit paths is minted, resolved,
#     or (prep's token) the validated DISPLAY name the token carries
ALLOW = re.compile(r"(await\s+(resolve_replace_target|mint_unused)\(|identity\b|_doc_name\(body\.filename\))")
for fn in ("gateway.py", "prep.py"):
    for i, line in enumerate((r / fn).read_text(encoding="utf-8").splitlines(), 1):
        code = line.split("#", 1)[0]
        m = re.match(r"\s*doc_name\s*(?::[^=]*)?=(?!=)\s*(.*)", code)
        if m and not ALLOW.match(m.group(1)):
            bad.append(f"{fn}:{i}: doc_name not from document_identity: {line.strip()}")
        # an assignment (or keyword argument) TO doc_name/identity built with Path()
        if re.search(r"(^\s*|[(,]\s*)(doc_name|identity)\s*(?::[^=]*)?=(?!=).*Path\(", code):
            bad.append(f"{fn}:{i}: identity derived with Path(): {line.strip()}")
# (b) an uploaded file's own name is read only through display_basename
for f in sorted(r.glob("*.py")):
    if f.name in ("installer.py",):      # installer packages, not documents
        continue
    for i, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
        code = line.split("#", 1)[0]
        if re.search(r"\bfile\.filename\b", code) and "display_basename(" not in code:
            bad.append(f"{f.name}:{i}: raw upload name read: {line.strip()}")
# (c) exactly one multipart forward to the flow, and it carries doc_name
fwd = [(f.name, l.strip()) for f in r.glob("*.py")
       for l in f.read_text(encoding="utf-8").splitlines() if 'files={"file": (' in l]
if len(fwd) != 1 or "(doc_name," not in fwd[0][1]:
    bad.append(f"flow multipart forward(s) not exactly one carrying doc_name: {fwd}")
# (d) positives: the paths really mint, and Prep settles the identity BEFORE any sidecar (G-8)
g = (r / "gateway.py").read_text(encoding="utf-8")
if "display_basename(file.filename)" not in g or "mint_unused(" not in g:
    bad.append("gateway.py: ingest_document no longer mints via document_identity")
p = (r / "prep.py").read_text(encoding="utf-8")
s = p.find("async def submit")
if s < 0:
    bad.append("prep.py: submit not found")
else:
    body = p[s:]
    first = lambda pat: min((m.start() for m in re.finditer(pat, body)), default=-1)
    settle = max(first(r"mint_unused\("), first(r"resolve_replace_target\("))
    touch = first(r"_(remove|write)_sidecar\(doc_name")
    if settle < 0 or touch < 0 or settle > touch:
        bad.append("prep.py submit: identity not settled before the first sidecar touch (G-8)")
print("\n".join(bad) if bad else "CLEAN")
PY
)
[ "$PIN" = "CLEAN" ] && ok "grep clean: identities come only from document_identity (mint_unused / resolve_replace_target)" \
  || { bad "pin violated:"; printf '        %s\n' "$PIN"; }

if [ "${KEEP:-0}" = 1 ]; then
  hdr "HAND CHECK — fixture kept (KEEP=1)"
  note "inside: $MEM    outside: $NON    (smoke password: handoff §3)"
  note "'$DISP_T' and '$DISP_H' exist twice: MEM sees the tagged one, NON only its own"
  note "then remove it: CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac2.sh"
fi

hdr "RESULT"
echo "log: $LOG"
if [ "$FAIL" -eq 0 ]; then echo "WP-AC2 checkpoint PASSED"; else echo "WP-AC2 checkpoint FAILED ($FAIL)"; exit 1; fi
