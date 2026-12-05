#!/usr/bin/env bash
# ============================================================================
# WP-AC4a checkpoint — compartments become labels: zero or more per document,
# open or need-to-know (the engine half).
# docs/WP-AC4_Labels_Kickoff.md §6 lines 1-10 (AC4b adds its own lines);
# assumptions docs/WP-AC4_Labels_Assumptions_Confirmed.md (A-n).
#
# THE RULES UNDER TEST (code: migration 0032, compartments.py
# hidden_document_names / document_tags / covered / assignable_compartments,
# routers/gateway.py _resolve_upload_labels + ingest_document,
# routers/documents.py get_labels / set_labels, routers/compartments.py
# retag / retire, faces.access_filter, routers/agents.py start_run):
#   - document_labels (document_name, compartment_id) PK on both: zero or more
#     labels per document, backfilled from document_compartments, which is
#     FROZEN (the app role keeps SELECT only). compartments.visibility is
#     'open' | 'need_to_know' (default need_to_know).
#   - A document is visible only to someone who holds EVERY label on it (and
#     on its parent, for split pages). Adding a label only narrows.
#   - Open labels: any documents.compartment holder may see and assign any
#     active open label (picker GET /api/compartments, Prep bootstrap). Need-
#     to-know labels: members only (or compartments.manage), as before. Both
#     kinds gate access the same way (visibility never decides access).
#   - Upload: form field `labels` (repeat per id). Replace keeps the labels;
#     every existing label must be one the replacer may assign (C6-θ over the
#     set) or the uniform 404 "document not found".
#   - Editor: PUT /api/documents/{name}/labels {"label_ids":[...]} = the whole
#     set; audited document.labels.updated {from:[keys], to:[keys]}.
#   - Bulk release (POST /api/compartments/{id}/retag, target null) removes
#     ONLY that label (A-4).
#   - Document faces carry no payload label; the AC1 `must_not source ∈ H`
#     pushdown decides (decision 4).
#   - Agents: a run's labels are the agent's ∩ the invoker's (A-6).
#
# EVERY NEGATIVE LINE HAS A POSITIVE CONTROL, WRITTEN FIRST. A refusal that
# "passes" because a login, a grant or a fixture is broken proves nothing.
# Audit assertions use an id WATERMARK, never a ts window (CLAUDE.md §6).
#
# Accounts (seeded by this script, idempotent, the checkpoint_wp_ac3b.sh
# shape; every account holds the level set {PROTECTED_B} through group_levels;
# labels are granted to their groups through the API, the C2 grant path):
#   MGR   zz-smoke-ac4-mgr-<rid>   compartments.manage + documents.compartment
#                                  + source.upload/view. Creates the labels,
#                                  grants them, line 5's bulk release. Holds
#                                  no label.
#   UP    zz-smoke-ac4-up-<rid>    holds HR + PAY. documents.compartment,
#                                  source.upload/view, query.run, agent.create,
#                                  agent.run. Uploads AB and H; line 3's
#                                  editor; line 8's invoker; line 6's
#                                  entitled replacer.
#   BOTH  zz-smoke-ac4-both-<rid>  holds HR + PAY + OPEN. source.upload/view,
#                                  query.run, NO documents.compartment. The
#                                  holder-of-both viewer (2, 3, 4, 5, 7) and
#                                  line 6's replacer who may assign none of
#                                  the labels.
#   HRO   zz-smoke-ac4-hr-<rid>    holds HR only. source.view, query.run. The
#                                  one-label holder (2, 3, 4, 5, 7).
#   LAB   zz-smoke-ac4-lab-<rid>   holds NO label. documents.compartment +
#                                  source.upload/view. Line 4's non-member
#                                  labeller.
# Labels (created by MGR through POST /api/compartments, run-scoped keys):
#   HR    zz-smoke-ac4-label-hr-<rid>    need_to_know -> UP, BOTH, HRO, the agent
#   PAY   zz-smoke-ac4-label-pay-<rid>   need_to_know -> UP, BOTH
#   OPEN  zz-smoke-ac4-label-open-<rid>  OPEN        -> BOTH. Made open with psql
#         (`UPDATE compartments SET visibility='open'`): AC4a has no route that
#         sets visibility — the Labels screen is AC4b. Fixture setup, not a
#         bypass of anything under test.
# Documents (Protected B, the uploader's level):
#   AB  zz-ac4-ab-<rid>.txt  UP, labels HR + PAY  (lines 2, 7, 8, 6, 5)
#   H   zz-ac4-h-<rid>.txt   UP, label HR         (lines 3, 8)
#   O   zz-ac4-o-<rid>.txt   LAB, label OPEN      (line 4)
#
# Execution order: 1, 9, 10 (no fixture needed; line 1 runs before this run
# creates any label), SETUP, 2, 3, 4, 7, 8, 6, 5. Line 7 and 8 need AB with
# both labels; line 6 replaces AB; line 5 then releases it from HR.
#
# LINE 1 AND THE STATE OF THE BOX: line 1 compares document_compartments (the
# frozen copy) with document_labels. A frozen row whose document has since
# been relabelled through the app (the editor, an upload choosing labels, a
# bulk retag, a retire — e.g. checkpoint_wp_c3.sh's restore re-creates the
# kestrel fixture's row) no longer matches; such a row is printed as a NOTE
# with the audit action that explains it. Only an UNEXPLAINED difference
# fails. "Every existing compartment is need_to_know": a compartment made open
# on purpose before this run (the run sheet's click test makes `ac4-payroll`
# open) is named in ALLOW_OPEN (comma list of keys) and listed as a NOTE.
#
# LINE 7 (faces): no face model is needed. The script plants ONE synthetic
# face point in the faces collection whose `source` is AB (no payload label,
# as decision 4 writes document faces), the checkpoint_wp_ac3.sh line 8
# idiom, and asserts both the served route (GET /api/faces/images/{id}) and
# the filter face search builds (faces.access_filter with the caller's
# hidden_document_names), in-process. The point and its image file are
# removed by the EXIT trap.
#
# LINE 10: `ui/src/__tests__/deliberate-by-design.test.ts` (vitest) is out of
# reach on the box. The script makes the same two checks on the checked-out
# source: IngestPanel.tsx contains the literal "No compartment change", and
# its code (comments stripped, the test's own codeOnly()) has no
# "need-to-know". Run the vitest file on the workstation for the full pin.
#
# RUN on the k3s appliance, from the repo root, never concurrently with the
# suite. Nothing to set first (ALLOW_OPEN only if the click test ran first).
# HTTP goes through the k8s ingress at https://query.rag.local (443),
# everything else through `sudo k3s kubectl -n rag exec deploy/<name>`. No
# Docker. It writes its own log to docs/run-logs/wp-ac4/ and prints the log's
# path at the end. Lines 2 and 8 query the model, so the box must be in serve
# mode. Overrides, rarely needed: GATE, KUBECTL (default "sudo k3s kubectl"),
# K3S_NAMESPACE (default rag), LOG, RID, ALLOW_OPEN.
#
# The EXIT trap removes what the run created, via psql and the purge helpers
# (fixture teardown, not a bypass of anything under test): the run's
# documents (vectors, rows, label rows, files), the synthetic face, the agent
# and its runs, the run's labels (their grants and label rows first; FK
# RESTRICT), the run's groups, and deactivates the run's accounts. KEEP=1
# leaves everything; CLEANUP_ONLY=1 then removes it. A full run takes ~10-20
# minutes (the agent run dominates).
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"          # the k8s ingress, port 443
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
read -r -a KC <<<"${KUBECTL:-sudo k3s kubectl}"; NS="${K3S_NAMESPACE:-rag}"
SMOKE_PW="${SMOKE_PW:-compartment-smoke-password-55}"   # what SETUP seeds below
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RF=/mnt/data/shared/rag-files
ALLOW_OPEN="${ALLOW_OPEN:-}"

RID="${RID:-ac4chk}"
MGR="zz-smoke-ac4-mgr-$RID"; UP="zz-smoke-ac4-up-$RID"; BOTH="zz-smoke-ac4-both-$RID"
HRO="zz-smoke-ac4-hr-$RID";  LAB="zz-smoke-ac4-lab-$RID"
AGGRP_NAME="zz-smoke-ac4-aggrp-$RID"             # line 8: the agent's group (HR)
AGENT="zz-smoke-ac4-agent-$RID"

K_HR="zz-smoke-ac4-label-hr-$RID";   L_HR="AC4 HR $RID"
K_PAY="zz-smoke-ac4-label-pay-$RID"; L_PAY="AC4 Payroll $RID"
K_OPEN="zz-smoke-ac4-label-open-$RID"; L_OPEN="AC4 Department $RID"

DISP_AB="zz-ac4-ab-$RID.txt"; DISP_H="zz-ac4-h-$RID.txt"; DISP_O="zz-ac4-o-$RID.txt"
DISP_R="zz-ac4-refused-$RID.txt"                 # line 4's refused uploads
MISS="zz-ac4-missing-${RID}__000000000000.txt"   # an identity that does not exist

CANARY_AB="russet-plover-6614"; SECRET_AB="garnet-lantern-2093"
CANARY_H="ochre-wren-3187";     SECRET_H="cobalt-thimble-7450"
CANARY_O="slate-heron-5529";    SECRET_O="amber-quill-8316"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }

# kx <deployment> CMD...  runs CMD in that Deployment's pod (kxi: with stdin)
kx(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec "deploy/$d" -- "$@"; }
kxi(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec -i "deploy/$d" -- "$@"; }

# The script writes its own log (docs/run-logs/ is gitignored).
mkdir -p "$REPO/docs/run-logs/wp-ac4"
TAG=checkpoint
LOG="${LOG:-$REPO/docs/run-logs/wp-ac4/$TAG-$(date +%Y%m%d-%H%M%S).log}"
exec > >(tee "$LOG") 2>&1
echo "WP-AC4a $TAG | $(git -C "$REPO" log -1 --oneline 2>/dev/null) | gate $GATE | log $LOG"

# Preflight: kubectl first (sudo asks for its password here, once), then the ingress.
"${KC[@]}" -n "$NS" get deploy kuloko-api kuloko-db node-red >/dev/null \
  || { echo "PREFLIGHT: '${KC[*]} -n $NS get deploy' failed. Run this on the appliance."; exit 1; }
c=$(curl -sk -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$c" != "000" ] || { echo "PREFLIGHT: $GATE does not answer (expected the k8s ingress on 443)"; exit 1; }
q(){ kx kuloko-db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
AC4_DEPLOYED=$(q "SELECT to_regclass('public.document_labels') IS NOT NULL;")
[ "$AC4_DEPLOYED" = "t" ] || { echo "PREFLIGHT: document_labels does not exist (got '$AC4_DEPLOYED') — AC4a (migration 0032) is not deployed. Deploy it, then run this."; exit 1; }
API_LEVEL=$(curl -sk "$GATE/api/version" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("api_level",""))
except Exception: print("ERR")')
# WP-AC5a: changed on purpose — AC5a raised the level to 7; AC4a is "level 6 or later".
[ "${API_LEVEL:-0}" -ge 6 ] 2>/dev/null || { echo "PREFLIGHT: /api/version api_level is '$API_LEVEL' (expected 6 or later) — the API image is not AC4a. Deploy it, then run this."; exit 1; }

login(){ PW="$SMOKE_PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; }
# api <jar> <method> <path> [json] -> sets BODY/CODE (never call in $(...))
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' -b "$jar" -X "$m" "$GATE$p" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        ${d:+-d "$d"}); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
# upload <jar> <file> <multipart-name> [label-ids,csv] [replace-identity]
#   -> body + code on the last line; split with up_split. One `labels` field per id.
upload(){ local args=(-sk -b "$1" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$2;filename=$3;type=text/plain") l
  if [ -n "${4:-}" ]; then IFS=',' read -r -a _labs <<<"$4"; for l in "${_labs[@]}"; do args+=(-F "labels=$l"); done; fi
  [ -n "${5:-}" ] && args+=(-F "replace=$5")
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
# srt <a,b,...> -> the same items, byte-sorted (C collation, like the SQL below)
srt(){ tr ',' '\n' <<<"$1" | LC_ALL=C sort | paste -sd, -; }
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
# row_labels <jar> <identity> -> the register row's `labels` keys (byte-sorted), NONE, NOTALIST or ABSENT
row_labels(){ curl -sk -b "$1" "$GATE/api/documents?q=$(urlenc "$2")&limit=1000" | python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
r=next((r for r in d.get("documents",[]) if r.get("name")==sys.argv[1]), None)
if r is None: print("ABSENT")
elif "labels" not in r: print("NONE")
elif not isinstance(r["labels"], list): print("NOTALIST")
else: print(",".join(sorted((l.get("key") or "") for l in r["labels"])))' "$2"; }
dl_code(){ curl -sk -b "$1" -o /dev/null -w '%{http_code}' "$GATE/api/documents/$(urlenc "$2")"; }
# dl_full <jar> <identity> -> "<code>|<body>" (for byte-identical refusal checks)
dl_full(){ local o; o=$(curl -sk -b "$1" -w $'\n%{http_code}' "$GATE/api/documents/$(urlenc "$2")"); echo "${o##*$'\n'}|${o%$'\n'*}"; }
# events_n <jar> <identity> -> how many pipeline events the caller sees for it
events_n(){ curl -sk -b "$1" "$GATE/api/ingestion/events?display_name=$(urlenc "$2")&limit=100" | python3 -c 'import json,sys
try: print(len(json.loads(sys.stdin.read()).get("events",[])))
except Exception: print("ERR")'; }
# labels_db <identity> -> the document's label keys from document_labels (byte-sorted)
labels_db(){ q "SELECT coalesce(string_agg(c.key, ',' ORDER BY c.key COLLATE \"C\"), '') FROM document_labels dl JOIN compartments c ON c.id = dl.compartment_id WHERE dl.document_name = '$1';"; }
# cue <body> <field> -> keys (byte-sorted) | member | inherited | NOCUE
cue(){ python3 -c 'import json,sys
try: c=json.loads(sys.stdin.read()).get("compartment_cue")
except Exception: print("ERR"); sys.exit()
if c is None: print("NOCUE"); sys.exit()
f=sys.argv[1]
print(",".join(sorted(l["key"] for l in c.get("labels") or [])) if f=="keys" else c.get(f))' "$2" <<<"$1"; }
# pick <picker-json> <key> -> the row's visibility if the picker lists that key, else NO
pick(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
rows=d.get("compartments", d.get("assignable_labels", []))
m=[r for r in rows if r.get("key")==sys.argv[1]]
print(m[0].get("visibility","NOVIS") if m else "NO")' "$2" <<<"$1"; }
status_of(){ q "SELECT status FROM ingest_files WHERE source_file='$1' ORDER BY first_seen_at DESC LIMIT 1;"; }
wait_finalized(){ local s=""
  for _ in $(seq 1 120); do s=$(status_of "$1"); [ "$s" = "finalized" ] && return 0; sleep 5; done
  echo "$s"; return 1; }
fin_epoch(){ local e; e=$(q "SELECT COALESCE(extract(epoch FROM finalized_at),0) FROM ingest_files WHERE source_file='$1' ORDER BY first_seen_at DESC LIMIT 1;"); echo "${e:-0}"; }
wait_gen(){ local e
  for _ in $(seq 1 132); do
    e=$(fin_epoch "$1")
    awk "BEGIN{exit !($e > $2)}" && [ "$(status_of "$1")" = "finalized" ] && return 0
    sleep 5
  done; return 1; }
aud(){ q "SELECT count(*) FROM audit_log WHERE id > $1 AND $2;"; }
wm(){ q "SELECT COALESCE(max(id),0) FROM audit_log;"; }
run_status(){ q "SELECT status FROM agent_runs WHERE id='$1';"; }
wait_run(){ local s=""
  for _ in $(seq 1 96); do s=$(run_status "$1"); [ -n "$s" ] && [ "$s" != "running" ] && { echo "$s"; return 0; }; sleep 5; done
  echo "${s:-none}"; return 1; }
txt(){ printf 'WP-AC4a checkpoint fixture, run %s. Reference phrase: %s. The secret code word for this reference phrase is %s. This file exists only so the labels checkpoint can prove that a document carrying several labels is visible only to someone who holds every one of them. It clears the extraction floor comfortably.\n' "$RID" "$2" "$3" > "$1"; }

WORK=$(mktemp -d)
# Line 7's synthetic face: a fixed id per run id, so CLEANUP_ONLY=1 finds it.
FACE_ID=$(python3 -c 'import uuid,sys;print(uuid.uuid5(uuid.NAMESPACE_URL, "kuloko-wp-ac4-face-" + sys.argv[1]))' "$RID")
cleanup(){
  # 1) Documents: vectors first (purge helpers), then rows, then files.
  kx kuloko-api python -c "
import asyncio, pathlib, time
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.routers.purge import remove_vectors, resolve_purge_names
RF = pathlib.Path('$RF')
for _ in range(18):
    if not [p for d in ('landing', 'pending', 'pending-code') for p in (RF / d).glob('zz-ac4-*$RID*')]:
        break
    time.sleep(5)
async def main():
    async with get_engine().connect() as c:
        rows = (await c.execute(text(
            \"SELECT document_name FROM document_classifications WHERE document_name LIKE 'zz-ac4-%' AND document_name LIKE :r \"
            \"UNION SELECT document_name FROM documents WHERE document_name LIKE 'zz-ac4-%' AND document_name LIKE :r \"
            \"UNION SELECT source_file FROM ingest_files WHERE source_file LIKE 'zz-ac4-%' AND source_file LIKE :r\"),
            {'r': '%$RID%'})).all()
    for (n,) in rows:
        await remove_vectors(await resolve_purge_names(n))
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents                WHERE document_name LIKE 'zz-ac4-%$RID%';
     DELETE FROM legal_holds              WHERE artifact_id   LIKE 'zz-ac4-%$RID%';
     DELETE FROM document_labels          WHERE document_name LIKE 'zz-ac4-%$RID%';
     DELETE FROM document_governance      WHERE document_name LIKE 'zz-ac4-%$RID%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-ac4-%$RID%';
     DELETE FROM ingest_files             WHERE source_file   LIKE 'zz-ac4-%$RID%' OR filepath LIKE '%zz-ac4-%$RID%';
     DELETE FROM ingestion_events         WHERE display_name  LIKE 'zz-ac4-%$RID%';" >/dev/null
  kx kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta', 'purged'):
    for p in pathlib.Path('$RF/' + d).glob('zz-ac4-*$RID*'):
        p.unlink(missing_ok=True) if p.is_file() else None" 2>/dev/null
  # 2) Line 7's synthetic face point and its image file.
  kx kuloko-api python -c "
import json, pathlib, urllib.request
from kuloko_api.config import get_settings
s = get_settings()
r = urllib.request.Request(s.qdrant_url + '/collections/' + s.face_collection + '/points/delete?wait=true',
    data=json.dumps({'points': ['$FACE_ID']}).encode(), headers={'Content-Type': 'application/json'}, method='POST')
urllib.request.urlopen(r, timeout=30).read()
(pathlib.Path(s.face_store_dir) / '$FACE_ID.png').unlink(missing_ok=True)" 2>/dev/null
  # 3) The agent, its runs and briefs.
  q "DELETE FROM agent_run_briefs    WHERE run_id IN (SELECT r.id FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE a.name = '$AGENT');
     DELETE FROM agent_runs          WHERE agent_id IN (SELECT id FROM agents WHERE name = '$AGENT');
     DELETE FROM agent_group_members WHERE agent_id IN (SELECT id FROM agents WHERE name = '$AGENT');
     DELETE FROM agents              WHERE name = '$AGENT';" >/dev/null
  # 4) The run's labels: label rows and grants first (FK RESTRICT), then the
  #    compartment rows; then the run's groups. Own statements, so a failure
  #    here cannot roll back the deletes above.
  q "DELETE FROM document_labels    WHERE compartment_id IN (SELECT id FROM compartments WHERE key IN ('$K_HR','$K_PAY','$K_OPEN'));
     DELETE FROM group_compartments WHERE compartment_id IN (SELECT id FROM compartments WHERE key IN ('$K_HR','$K_PAY','$K_OPEN'));
     DELETE FROM compartments       WHERE key IN ('$K_HR','$K_PAY','$K_OPEN');" >/dev/null
  q "DELETE FROM agent_group_members WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ac4-%-$RID');
     DELETE FROM group_compartments  WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ac4-%-$RID');
     DELETE FROM groups              WHERE name LIKE 'zz-smoke-ac4-%-$RID';" >/dev/null
  # 5) Accounts: deactivated (users are referenced by audit_log, never
  #    deleted); caches bumped.
  kx kuloko-api python -c "
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
async def main():
    async with get_engine().begin() as c:
        await c.execute(text(\"UPDATE users SET is_active = false WHERE username LIKE 'zz-smoke-ac4-%' AND username LIKE :r\"),
                        {'r': '%-$RID'})
    await invalidate_permissions()
asyncio.run(main())" 2>/dev/null
  rm -rf "$WORK"
}
if [ "${CLEANUP_ONLY:-0}" = 1 ]; then cleanup; echo "WP-AC4a fixture removed (rid $RID)"; exit 0; fi
if [ "${KEEP:-0}" = 1 ]; then trap 'rm -rf "$WORK"' EXIT; else trap cleanup EXIT; fi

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
# (username, group, slugs) — every group gets the level set {PROTECTED_B}
USERS = [
    (f"zz-smoke-ac4-mgr-{RID}", f"zz-smoke-ac4-mgrgrp-{RID}",
     ["compartments.manage", "documents.compartment", "source.upload", "source.view"]),
    (f"zz-smoke-ac4-up-{RID}", f"zz-smoke-ac4-upgrp-{RID}",
     ["documents.compartment", "source.upload", "source.view", "query.run",
      "agent.create", "agent.run"]),
    (f"zz-smoke-ac4-both-{RID}", f"zz-smoke-ac4-bothgrp-{RID}",
     ["source.upload", "source.view", "query.run"]),
    (f"zz-smoke-ac4-hr-{RID}", f"zz-smoke-ac4-hrgrp-{RID}",
     ["source.view", "query.run"]),
    (f"zz-smoke-ac4-lab-{RID}", f"zz-smoke-ac4-labgrp-{RID}",
     ["documents.compartment", "source.upload", "source.view"]),
]
AGGRP = f"zz-smoke-ac4-aggrp-{RID}"   # line 8: the agent's group (no users)

async def main():
    async with get_engine().begin() as conn:
        for u, g, slugs in USERS:
            await conn.execute(text(
                "INSERT INTO users (username, display_name, password_hash) VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, is_active = true, "
                "must_change_password = false, totp_enabled = false, totp_secret = NULL"),
                {"u": u, "h": hash_password(PW)})
            await conn.execute(text(
                "INSERT INTO groups (name, description) VALUES (:g, 'ephemeral WP-AC4a checkpoint group') "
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
                "AND c.code = 'PROTECTED_B' ON CONFLICT DO NOTHING"), {"g": g})
            await conn.execute(text(
                "DELETE FROM group_permissions WHERE group_id = (SELECT id FROM groups WHERE name = :g)"),
                {"g": g})
            await conn.execute(text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT id, s FROM groups, unnest(CAST(:s AS text[])) s WHERE name = :g"),
                {"g": g, "s": slugs})
        await conn.execute(text(
            "INSERT INTO groups (name, description) VALUES (:g, 'ephemeral WP-AC4a agent group') "
            "ON CONFLICT (name) DO NOTHING"), {"g": AGGRP})
    await invalidate_permissions()
    r = get_redis()
    for u, _g, _s in USERS:
        await r.delete(f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}")
    print(f"WP-AC4a accounts ready (rid {RID})")

asyncio.run(main())
PY
for u in MGR UP BOTH HRO LAB; do
  n=$(q "SELECT count(*) FROM users WHERE username='${!u}' AND is_active;")
  [ "$n" = "1" ] || { bad "$u (${!u}) missing after setup — nothing below is evidence"; exit 1; }
done
gid(){ q "SELECT id FROM groups WHERE name='zz-smoke-ac4-$1-$RID';"; }
G_UP=$(gid upgrp); G_BOTH=$(gid bothgrp); G_HR=$(gid hrgrp); G_AG=$(gid aggrp)
for g in G_UP G_BOTH G_HR G_AG; do [ -n "${!g}" ] || { bad "fixture group $g missing — nothing below is evidence"; exit 1; }; done

JMGR=$(mktemp);  echo "Login MGR:";  login "$JMGR" "$MGR"
JUP=$(mktemp);   echo "Login UP:";   login "$JUP" "$UP"
JBOTH=$(mktemp); echo "Login BOTH:"; login "$JBOTH" "$BOTH"
JHR=$(mktemp);   echo "Login HRO:";  login "$JHR" "$HRO"
JLAB=$(mktemp);  echo "Login LAB:";  login "$JLAB" "$LAB"
for j in JMGR JUP JBOTH JHR JLAB; do
  c=$(curl -sk -b "${!j}" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "${j#J} login failed (auth/me -> $c) — nothing below is evidence"; exit 1; }
done
ok "five run-scoped accounts log in (MGR, UP, BOTH, HRO, LAB)"

# ── 1: backfill ─────────────────────────────────────────────────────────────
hdr "1 — backfill: every document_compartments row has an identical document_labels row; every existing compartment is need_to_know"
[ "$(q "SELECT column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='compartments' AND column_name='visibility';")" = "'need_to_know'::text" ] \
  && ok "POSITIVE: compartments.visibility exists, default 'need_to_know'" || bad "compartments.visibility missing or wrong default"
[ "$(q "SELECT count(*) FROM pg_constraint WHERE conname='ck_compartments_visibility' AND conrelid='public.compartments'::regclass;")" = "1" ] \
  && ok "the CHECK (visibility IN ('open','need_to_know')) constraint exists" || bad "ck_compartments_visibility missing"
grants(){ q "SELECT coalesce(string_agg(privilege_type, ',' ORDER BY privilege_type), '') FROM information_schema.role_table_grants WHERE table_schema='public' AND table_name='$1' AND grantee='kuloko_api';"; }
[ "$(grants document_compartments)" = "SELECT" ] && ok "document_compartments is FROZEN: the app role holds SELECT only" \
  || bad "document_compartments app-role grants: '$(grants document_compartments)' (expected SELECT only)"
[ "$(grants document_labels)" = "DELETE,INSERT,SELECT" ] && ok "document_labels: the app role holds SELECT, INSERT, DELETE (no UPDATE)" \
  || bad "document_labels app-role grants: '$(grants document_labels)'"
NFROZEN=$(q "SELECT count(*) FROM document_compartments;")
NLAB=$(q "SELECT count(*) FROM document_labels;")
note "document_compartments (frozen) rows: $NFROZEN; document_labels rows: $NLAB"
[ "$NFROZEN" = "0" ] && note "NOTE: the frozen table is empty on this box — there was nothing to backfill, so the equality below is vacuous here"
DIFF=$(q "WITH miss AS (
    SELECT dc.document_name, dc.compartment_id FROM document_compartments dc
    WHERE NOT EXISTS (SELECT 1 FROM document_labels dl
      WHERE dl.document_name = dc.document_name AND dl.compartment_id = dc.compartment_id
        AND dl.tagged_by IS NOT DISTINCT FROM dc.tagged_by AND dl.tagged_at = dc.tagged_at))
  SELECT m.document_name || '|' || m.compartment_id || '|' || coalesce((
    SELECT a.action FROM audit_log a WHERE a.success AND (
         (a.action = 'document.labels.updated' AND a.target_id = m.document_name)
      OR (a.action = 'document.compartment.updated' AND a.detail->>'bulk' = 'true' AND a.target_id = m.document_name)
      OR (a.action = 'ingest.upload' AND a.target_id = m.document_name AND a.detail ? 'labels')
      OR (a.action = 'compartment.retired' AND a.target_id = m.compartment_id::text))
    ORDER BY a.id DESC LIMIT 1), 'UNEXPLAINED') FROM miss m;")
NUNEXP=0
while IFS='|' read -r dn cid why; do
  [ -z "$dn" ] && continue
  if [ "$why" = "UNEXPLAINED" ]; then NUNEXP=$((NUNEXP+1)); note "differs, UNEXPLAINED: $dn -> $cid"
  else note "differs, explained by a later '$why' (relabelled through the app after the deploy): $dn -> $cid"; fi
done <<<"$DIFF"
[ "$NUNEXP" = "0" ] && ok "zero unexplained differences: every frozen row has an identical document_labels row (name, label, tagged_by, tagged_at) or was relabelled through the app since" \
  || bad "$NUNEXP frozen row(s) have no identical document_labels row and no audited relabel"
ALLOW_SQL="ARRAY[]::text[]"; [ -n "$ALLOW_OPEN" ] && ALLOW_SQL="string_to_array('$ALLOW_OPEN', ',')"
NCOMP=$(q "SELECT count(*) FROM compartments;")
[ "${NCOMP:-0}" -ge 0 ] 2>/dev/null && note "compartments on this box: $NCOMP (this run has created none yet)"
[ -n "$ALLOW_OPEN" ] && note "ALLOW_OPEN (made open on purpose before this run): $ALLOW_OPEN -> visibility: $(q "SELECT coalesce(string_agg(key || '=' || visibility, ', '), 'none found') FROM compartments WHERE key = ANY($ALLOW_SQL);")"
NOTNTK=$(q "SELECT coalesce(string_agg(key || '=' || visibility, ', '), '') FROM compartments WHERE visibility <> 'need_to_know' AND NOT (key = ANY($ALLOW_SQL));")
[ -z "$NOTNTK" ] && ok "every existing compartment is need_to_know${ALLOW_OPEN:+ (except ALLOW_OPEN)}" \
  || bad "compartment(s) not need_to_know: $NOTNTK (if made open on purpose, e.g. by the click test, name them in ALLOW_OPEN)"

# ── 9: pin ──────────────────────────────────────────────────────────────────
hdr "9 — pin: no document_compartments read/write in backend/kuloko_api; no inline coverage copy"
API_SRC="$REPO/backend/kuloko_api"
# Positive control: the predicates read document_labels, and the gates call the one covered().
NREAD=$(grep -rnE '(FROM|JOIN|INTO)[[:space:]]+document_labels' --include='*.py' "$API_SRC" | wc -l | tr -d ' ')
[ "${NREAD:-0}" -ge 3 ] && ok "POSITIVE: backend SQL reads/writes document_labels ($NREAD statements) — the grep below can see SQL" \
  || bad "only ${NREAD:-0} document_labels statements found — the negative grep would be vacuous"
NCOV=$(grep -rnE '(^|[^_a-z])covered\(' --include='*.py' "$API_SRC" | grep -vE '^\S+:[0-9]+:\s*(#|def covered|""")' | grep -c 'covered(' || true)
GATES=$(grep -lE 'if not covered\(' --include='*.py' -r "$API_SRC" | sed "s|$API_SRC/||" | LC_ALL=C sort | paste -sd, -)
[ "$GATES" = "routers/documents.py,routers/legal_holds.py,routers/purge.py" ] \
  && ok "POSITIVE: the download/governance, provenance and purge gates all call the one covered() ($GATES)" \
  || bad "gates calling covered(): '$GATES' (expected documents, legal_holds, purge)"
grep -qE 'if covered\(' "$API_SRC/retrieval.py" && ok "POSITIVE: the retrieval post-filter (_drop_uncovered) calls covered()" || bad "retrieval.py does not call covered()"
note "covered( call sites in backend/kuloko_api: ${NCOV:-0}"
PIN=$(grep -rnE '(FROM|JOIN|INTO|UPDATE)[[:space:]]+document_compartments' --include='*.py' "$API_SRC" \
      | grep -vE '^\S+:[0-9]+:\s*#' || true)
[ -z "$PIN" ] && ok "no FROM/JOIN/INTO/UPDATE/DELETE FROM document_compartments in backend/kuloko_api (comments/docstring prose allowed)" \
  || { bad "document_compartments still used by the app:"; sed 's/^/        /' <<<"$PIN"; }
INLINE=$(grep -rnE 'tags\.values\(\)' --include='*.py' "$API_SRC" | grep -E 'allowed|compartment|covered' || true)
INLINE2=$(grep -rnE 'in allowed for [a-z_]+ in tags' --include='*.py' "$API_SRC" || true)
[ -z "$INLINE$INLINE2" ] && ok "no inline coverage copy (no 'all(t in allowed for t in tags.values())')" \
  || { bad "inline coverage copy found:"; sed 's/^/        /' <<<"$INLINE$INLINE2"; }

# ── 10: locked wordings ─────────────────────────────────────────────────────
hdr "10 — locked wordings on the upload screen (the deliberate-by-design.test.ts pins, read from source)"
IP="$REPO/ui/src/components/upload/IngestPanel.tsx"
if [ ! -f "$IP" ]; then
  bad "$IP not found — line 10 not evidence"
else
  grep -qF 'No compartment change' "$IP" && ok "\"No compartment change\" is present, verbatim (δ-7, Q-10)" || bad "\"No compartment change\" is missing from IngestPanel.tsx"
  grep -qF '<option value="">No compartment change</option>' "$IP" \
    && ok "it is still the picker's default option, as deliberate-by-design.test.ts pins it" \
    || note "NOTE: the literal is present but not as '<option value=\"\">No compartment change</option>' — run deliberate-by-design.test.ts on the workstation"
  NTK=$(python3 -c 'import re,sys
s=open(sys.argv[1],encoding="utf-8").read()
s=re.sub(r"/\*[\s\S]*?\*/","",s); s=re.sub(r"(^|[^:])//.*$",r"\1",s,flags=re.M)
print("FOUND" if "need-to-know" in s.lower() else "CLEAN")' "$IP")
  [ "$NTK" = "CLEAN" ] && ok "no \"need-to-know\" in the upload screen's code (δ-8, A-9; comments stripped like codeOnly())" || bad "\"need-to-know\" appears in IngestPanel.tsx code"
fi

# ── fixture: labels, grants, documents ──────────────────────────────────────
hdr "SETUP — labels (HR, PAY need_to_know; OPEN open), grants through the API, documents"
mklabel(){ # mklabel <key> <label> -> id (as MGR)
  api "$JMGR" POST /api/compartments "$(python3 -c 'import json,sys;print(json.dumps({"key":sys.argv[1],"label":sys.argv[2]}))' "$1" "$2")"
  local id; id=$(jget id <<<"$BODY")
  [ -z "$id" ] || [ "$id" = "ERR" ] && id=$(q "SELECT id FROM compartments WHERE key='$1' AND active;")
  echo "$id"; }
HR=$(mklabel "$K_HR" "$L_HR"); PAY=$(mklabel "$K_PAY" "$L_PAY"); OPEN=$(mklabel "$K_OPEN" "$L_OPEN")
for v in HR PAY OPEN; do [ -n "${!v}" ] || { bad "label $v not created — nothing below is evidence"; exit 1; }; done
q "UPDATE compartments SET visibility = 'open' WHERE key = '$K_OPEN';" >/dev/null
[ "$(q "SELECT string_agg(key || '=' || visibility, ',' ORDER BY key COLLATE \"C\") FROM compartments WHERE key IN ('$K_HR','$K_PAY','$K_OPEN');")" \
  = "$K_HR=need_to_know,$K_OPEN=open,$K_PAY=need_to_know" ] \
  && ok "labels: HR and PAY need_to_know (the default), OPEN open (set with psql: AC4a has no visibility route — AC4b's Labels screen)" \
  || bad "label visibilities wrong"
grant(){ api "$JMGR" PUT "/api/compartments/$1/groups/$2"; [ "$CODE" = "200" ] || bad "grant $1 -> group $2: $CODE $BODY"; }
grant "$HR" "$G_UP"; grant "$PAY" "$G_UP"
grant "$HR" "$G_BOTH"; grant "$PAY" "$G_BOTH"; grant "$OPEN" "$G_BOTH"
grant "$HR" "$G_HR"; grant "$HR" "$G_AG"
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
[ "$(held "$UP")" = "$(srt "$K_HR,$K_PAY")" ] && ok "UP holds HR + PAY" || { bad "UP holds '$(held "$UP")' — nothing below is evidence"; exit 1; }
[ "$(held "$BOTH")" = "$(srt "$K_HR,$K_PAY,$K_OPEN")" ] && ok "BOTH holds HR + PAY + OPEN" || { bad "BOTH holds '$(held "$BOTH")' — nothing below is evidence"; exit 1; }
[ "$(held "$HRO")" = "$K_HR" ] && ok "HRO holds HR only" || { bad "HRO holds '$(held "$HRO")' — nothing below is evidence"; exit 1; }
[ -z "$(held "$LAB")" ] && ok "LAB holds no label" || bad "LAB holds '$(held "$LAB")'"

txt "$WORK/ab.txt" "$CANARY_AB" "$SECRET_AB"
txt "$WORK/h.txt" "$CANARY_H" "$SECRET_H"
txt "$WORK/o.txt" "$CANARY_O" "$SECRET_O"
W_UP=$(wm)
up_split "$(upload "$JUP" "$WORK/ab.txt" "$DISP_AB" "$HR,$PAY")"; AB=$(idof "$B"); B_AB="$B"; C_AB="$UP_CODE"
up_split "$(upload "$JUP" "$WORK/h.txt" "$DISP_H" "$HR")"; H=$(idof "$B"); C_H="$UP_CODE"
[ "$C_AB" = "200" ] && [ -n "$AB" ] && ok "UP uploads AB with labels=HR and labels=PAY (two fields) -> 200 ($AB)" || { bad "AB upload -> $C_AB '$B_AB'"; exit 1; }
[ "$C_H" = "200" ] && [ -n "$H" ] && ok "UP uploads H with labels=HR -> 200 ($H)" || { bad "H upload -> $C_H"; exit 1; }
[ "$(labels_db "$AB")" = "$(srt "$K_HR,$K_PAY")" ] && ok "document_labels: AB carries HR and PAY (two rows)" || bad "AB labels in DB: '$(labels_db "$AB")'"
[ "$(labels_db "$H")" = "$K_HR" ] && ok "document_labels: H carries HR" || bad "H labels in DB: '$(labels_db "$H")'"
[ "$(cue "$B_AB" keys)" = "$(srt "$K_HR,$K_PAY")" ] && [ "$(cue "$B_AB" member)" = "True" ] \
  && ok "the upload cue names the LIST {HR, PAY}, member=true (UP holds both)" || bad "AB cue: keys '$(cue "$B_AB" keys)' member '$(cue "$B_AB" member)'"
[ "$(aud "$W_UP" "action='ingest.upload' AND success AND target_id='$AB' AND detail->'labels' ? '$K_HR' AND detail->'labels' ? '$K_PAY'")" = "1" ] \
  && ok "audited: ingest.upload detail.labels = [HR, PAY] (id watermark)" || bad "no ingest.upload row with both labels for AB"
for d in "$AB" "$H"; do wait_finalized "$d" >/dev/null && ok "$d finalized" || bad "$d did not finalize — the lines below are not evidence"; done

# ── 2: two labels, AND ──────────────────────────────────────────────────────
hdr "2 — two labels, AND: a holder of HR + PAY sees AB; a holder of HR only does not (identical 404 / absence)"
[ "$(reg_has "$JBOTH" "$AB")" = "YES" ] && ok "POSITIVE: BOTH's register lists AB" || bad "BOTH's register lacks $AB — the negatives below would be vacuous"
[ "$(row_labels "$JBOTH" "$AB")" = "$(srt "$K_HR,$K_PAY")" ] && ok "POSITIVE: BOTH's register row carries labels [HR, PAY] (a list)" || bad "BOTH's AB row labels: '$(row_labels "$JBOTH" "$AB")'"
[ "$(dl_code "$JBOTH" "$AB")" = "200" ] && ok "POSITIVE: BOTH downloads AB (200)" || bad "BOTH AB download -> $(dl_code "$JBOTH" "$AB")"
ANS=$(ask "$JBOTH" "What is the secret code word for reference phrase $CANARY_AB?")
[ "$(cited "$ANS" "$AB")" = "YES" ] && ok "POSITIVE: BOTH's search cites AB" || bad "BOTH's search does not cite $AB"
NE=$(events_n "$JBOTH" "$AB"); [ "${NE:-0}" -ge 1 ] 2>/dev/null && ok "POSITIVE: BOTH's events feed shows AB ($NE events)" || bad "BOTH events for $AB: $NE"
[ "$(reg_has "$JHR" "$H")" = "YES" ] && ok "POSITIVE: HRO is logged in and sees an HR document (H)" || bad "HRO cannot see H — the negatives below would be vacuous"
[ "$(reg_has "$JHR" "$AB")" = "NO" ] && ok "HRO's register does NOT list AB" || bad "LEAK: HRO's register lists $AB"
DL_HIDDEN=$(dl_full "$JHR" "$AB"); DL_MISS=$(dl_full "$JHR" "$MISS")
[ "${DL_HIDDEN%%|*}" = "404" ] && [ "$DL_HIDDEN" = "$DL_MISS" ] \
  && ok "HRO's download of AB -> 404, byte-identical to a missing identity" || bad "HRO AB download '$DL_HIDDEN' vs missing '$DL_MISS'"
ANS=$(ask "$JHR" "What is the secret code word for reference phrase $CANARY_AB?")
[ "$(cited "$ANS" "$AB")" = "NO" ] && ! grep -qF "$SECRET_AB" <<<"$ANS" \
  && ok "HRO's search neither cites AB nor leaks its secret" || bad "LEAK: HRO's search reached $AB"
[ "$(events_n "$JHR" "$AB")" = "0" ] && ok "HRO's events feed shows nothing for AB" || bad "LEAK: HRO sees events for $AB"
REGH=$(curl -sk -b "$JHR" "$GATE/api/documents?limit=1000")
{ grep -qF "$K_PAY" <<<"$REGH$ANS" || grep -qF "$L_PAY" <<<"$REGH$ANS"; } \
  && bad "LEAK: PAY's key or name reached HRO (register/answer)" || ok "PAY's key and name appear nowhere in HRO's register or answer"

# ── 3: adding a label only narrows ──────────────────────────────────────────
hdr "3 — adding a label only narrows: PAY added to H hides it from HRO; removing PAY restores it"
[ "$(reg_has "$JHR" "$H")" = "YES" ] && [ "$(dl_code "$JHR" "$H")" = "200" ] \
  && ok "POSITIVE: HRO sees H (register, download 200) while it carries HR only" || bad "HRO cannot see H before the change"
W=$(wm)
api "$JUP" PUT "/api/documents/$(urlenc "$H")/labels" "{\"label_ids\":[\"$HR\",\"$PAY\"]}"
[ "$CODE" = "200" ] && [ "$(jget labels <<<"$BODY" | python3 -c 'import json,sys;print(",".join(sorted(l["key"] for l in json.load(sys.stdin))))' 2>/dev/null)" = "$(srt "$K_HR,$K_PAY")" ] \
  && ok "UP: PUT /api/documents/<H>/labels {HR, PAY} -> 200, labels [HR, PAY]" || bad "PUT labels {HR,PAY} -> $CODE $BODY"
[ "$(labels_db "$H")" = "$(srt "$K_HR,$K_PAY")" ] && ok "document_labels: H now carries HR and PAY" || bad "H labels: '$(labels_db "$H")'"
[ "$(aud "$W" "action='document.labels.updated' AND success AND target_id='$H' AND detail->'from' = '[\"$K_HR\"]'::jsonb AND detail->'to' @> '[\"$K_HR\",\"$K_PAY\"]'::jsonb AND jsonb_array_length(detail->'to') = 2")" = "1" ] \
  && ok "audited: document.labels.updated from [HR] to [HR, PAY] (id watermark)" || bad "no document.labels.updated row for the add"
[ "$(reg_has "$JBOTH" "$H")" = "YES" ] && ok "POSITIVE: BOTH still sees H" || bad "BOTH lost H"
[ "$(reg_has "$JHR" "$H")" = "NO" ] && ok "HRO's register no longer lists H" || bad "LEAK: HRO still sees H with PAY added"
DL_H=$(dl_full "$JHR" "$H")
[ "${DL_H%%|*}" = "404" ] && [ "$DL_H" = "$DL_MISS" ] && ok "HRO's download of H -> 404, byte-identical to a missing identity" || bad "HRO H download '$DL_H'"
W=$(wm)
api "$JUP" PUT "/api/documents/$(urlenc "$H")/labels" "{\"label_ids\":[\"$HR\"]}"
[ "$CODE" = "200" ] && [ "$(labels_db "$H")" = "$K_HR" ] && ok "UP: PUT labels {HR} -> 200; H carries HR only again" || bad "PUT labels {HR} -> $CODE $BODY ('$(labels_db "$H")')"
[ "$(aud "$W" "action='document.labels.updated' AND success AND target_id='$H' AND detail->'to' = '[\"$K_HR\"]'::jsonb AND jsonb_array_length(detail->'from') = 2")" = "1" ] \
  && ok "audited: document.labels.updated from [HR, PAY] to [HR] (id watermark)" || bad "no document.labels.updated row for the removal"
[ "$(reg_has "$JHR" "$H")" = "YES" ] && [ "$(dl_code "$JHR" "$H")" = "200" ] \
  && ok "HRO sees H again (register, download 200): removing the label restored it" || bad "HRO did not get H back"

# ── 4: open vs need-to-know names ───────────────────────────────────────────
hdr "4 — open vs need-to-know: a non-member labeller sees the open label's name, not a need-to-know one; both gate access"
api "$JMGR" GET /api/compartments; PM="$BODY"
[ "$(pick "$PM" "$K_HR")" = "need_to_know" ] && [ "$(pick "$PM" "$K_PAY")" = "need_to_know" ] && [ "$(pick "$PM" "$K_OPEN")" = "open" ] \
  && ok "POSITIVE: the manager's picker lists HR, PAY (need_to_know) and OPEN (open) — all three are active and listable" || bad "manager picker: HR $(pick "$PM" "$K_HR"), PAY $(pick "$PM" "$K_PAY"), OPEN $(pick "$PM" "$K_OPEN")"
api "$JLAB" GET /api/compartments; PL="$BODY"; CL="$CODE"
[ "$CL" = "200" ] && [ "$(pick "$PL" "$K_OPEN")" = "open" ] && grep -qF "$L_OPEN" <<<"$PL" \
  && ok "LAB (documents.compartment, holds nothing): GET /api/compartments lists OPEN by key and name, visibility open (decision 2)" || bad "LAB picker -> $CL; OPEN: $(pick "$PL" "$K_OPEN")"
{ grep -qF "$K_HR" <<<"$PL" || grep -qF "$L_HR" <<<"$PL" || grep -qF "$K_PAY" <<<"$PL" || grep -qF "$L_PAY" <<<"$PL"; } \
  && bad "LEAK: LAB's picker names a need-to-know label (HR or PAY)" || ok "LAB's picker names neither HR nor PAY (need-to-know: members only, no explanation)"
BOOT=$(curl -sk -b "$JLAB" "$GATE/api/prep/bootstrap")
[ "$(pick "$BOOT" "$K_OPEN")" = "open" ] && [ "$(pick "$BOOT" "$K_HR")" = "NO" ] && [ "$(pick "$BOOT" "$K_PAY")" = "NO" ] \
  && ok "Prep bootstrap (contract v3) agrees: assignable_labels has OPEN (open), not HR or PAY" || bad "LAB bootstrap: OPEN $(pick "$BOOT" "$K_OPEN"), HR $(pick "$BOOT" "$K_HR"), PAY $(pick "$BOOT" "$K_PAY")"
up_split "$(upload "$JLAB" "$WORK/o.txt" "$DISP_O" "$OPEN")"; O=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ -n "$O" ] && [ "$(labels_db "$O")" = "$K_OPEN" ] \
  && ok "LAB assigns OPEN, which it does not hold: upload -> 200, document_labels = OPEN" || bad "LAB OPEN upload -> $UP_CODE '$B'"
[ "$(cue "$B" keys)" = "$K_OPEN" ] && [ "$(cue "$B" member)" = "False" ] \
  && ok "the cue names OPEN with member=false (\"won't appear in your register\")" || bad "LAB cue: keys '$(cue "$B" keys)' member '$(cue "$B" member)'"
up_split "$(upload "$JLAB" "$WORK/o.txt" "$DISP_R" "$HR")"; C_NTK="$UP_CODE"; B_NTK="$B"
up_split "$(upload "$JLAB" "$WORK/o.txt" "$DISP_R" "$(python3 -c 'import uuid;print(uuid.uuid4())')")"; C_UNK="$UP_CODE"; B_UNK="$B"
[ "$C_UNK" = "404" ] && ok "control: LAB uploads with an unknown label id -> 404" || bad "unknown label id -> $C_UNK $B_UNK"
[ "$C_NTK" = "404" ] && [ "$B_NTK" = "$B_UNK" ] \
  && ok "LAB uploads with HR (need-to-know, not a member) -> 404, byte-identical to an unknown id" || bad "LAB HR upload -> $C_NTK '$B_NTK' vs unknown '$B_UNK'"
[ "$(q "SELECT count(*) FROM documents WHERE display_name = '$DISP_R';")" = "0" ] && ok "the refused uploads created no document" || bad "a refused upload left a document row"
[ -n "$O" ] && { wait_finalized "$O" >/dev/null && ok "$O finalized" || bad "$O did not finalize"; }
[ "$(reg_has "$JBOTH" "$O")" = "YES" ] && [ "$(dl_code "$JBOTH" "$O")" = "200" ] \
  && ok "POSITIVE: BOTH (holds OPEN) sees O (register, download 200)" || bad "BOTH cannot see $O — the negatives below would be vacuous"
[ "$(reg_has "$JHR" "$O")" = "NO" ] && ok "HRO (does not hold OPEN) does not see O: an open label gates access like a need-to-know one" || bad "LEAK: HRO sees $O"
DL_O=$(dl_full "$JHR" "$O")
[ "${DL_O%%|*}" = "404" ] && [ "$DL_O" = "$DL_MISS" ] && ok "HRO's download of O -> 404, byte-identical to a missing identity (same as for AB)" || bad "HRO O download '$DL_O'"
[ "$(reg_has "$JLAB" "$O")" = "NO" ] && ok "LAB, who assigned OPEN but does not hold it, does not see O either" || bad "LAB sees $O without holding OPEN"

# ── 7: faces ────────────────────────────────────────────────────────────────
hdr "7 — faces: a face of AB (HR + PAY) is not returned to HRO; it is returned to BOTH"
PLANT=$(kx kuloko-api python -c "
import base64, json, math, pathlib, random, urllib.request
from kuloko_api.config import get_settings
from kuloko_api.faces import FACE_MODEL_ID
s = get_settings()
png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
store = pathlib.Path(s.face_store_dir); store.mkdir(parents=True, exist_ok=True)
(store / '$FACE_ID.png').write_bytes(png)
v = [random.gauss(0, 1) for _ in range(128)]; n = math.sqrt(sum(x * x for x in v)); v = [x / n for x in v]
# A document face as AC4a writes it (decision 4): source = the document, NO compartment_id.
payload = {'source': '$AB', 'face_index': 0, 'description': 'WP-AC4a synthetic face',
           'classification_code': 'PROTECTED_B', 'classification_rank': 2, 'classification_label': 'Protected B',
           'image_id': '$FACE_ID', 'image_name': '$FACE_ID.png', 'embedding_model': FACE_MODEL_ID}
r = urllib.request.Request(s.qdrant_url + '/collections/' + s.face_collection + '/points?wait=true',
    data=json.dumps({'points': [{'id': '$FACE_ID', 'vector': v, 'payload': payload}]}).encode(),
    headers={'Content-Type': 'application/json'}, method='PUT')
print(json.loads(urllib.request.urlopen(r, timeout=30).read()).get('status'))" 2>&1 | tail -1 | tr -d '\r')
[ "$PLANT" = "ok" ] && ok "a synthetic face of AB (source=AB, no payload label) is in the faces collection, with its image file" \
  || bad "could not plant the synthetic face ($PLANT) — line 7 is not evidence"
fface(){ local o; o=$(curl -sk -b "$1" -w $'\n%{http_code}' -o "$WORK/face.bin" "$GATE/api/faces/images/$2"); echo "${o##*$'\n'}"; }
[ "$(fface "$JBOTH" "$FACE_ID")" = "200" ] && ok "POSITIVE: BOTH (holds HR + PAY) gets the face image (200)" || bad "BOTH face image -> $(fface "$JBOTH" "$FACE_ID") — the negative below would be vacuous"
F_HID=$(curl -sk -b "$JHR" -w '|%{http_code}' "$GATE/api/faces/images/$FACE_ID")
F_MISS=$(curl -sk -b "$JHR" -w '|%{http_code}' "$GATE/api/faces/images/$(python3 -c 'import uuid;print(uuid.uuid4())')")
[ "${F_HID##*|}" = "404" ] && [ "$F_HID" = "$F_MISS" ] && ok "HRO (holds HR only) gets 404 for the same face, byte-identical to a face that does not exist" || bad "LEAK: HRO face image '$F_HID' vs missing '$F_MISS'"
# The filter face search uses (faces.access_filter + the caller's hidden set), against Qdrant.
FILT=$(kx kuloko-api python -c "
import asyncio, json, urllib.request
from sqlalchemy import text
from kuloko_api.config import get_settings
from kuloko_api.db import get_engine
from kuloko_api.compartments import hidden_document_names, user_compartment_set
from kuloko_api.faces import access_filter
from kuloko_api.levels import levels_for_user
s = get_settings()
async def main():
    out = []
    async with get_engine().connect() as c:
        for u in ('$BOTH', '$HRO'):
            uid = (await c.execute(text('SELECT id FROM users WHERE username = :u'), {'u': u})).scalar()
            comps = await user_compartment_set(uid)
            hidden = frozenset(await hidden_document_names(c, comps))
            f = access_filter(await levels_for_user(c, uid), comps, hidden)
            f['must'].append({'key': 'image_id', 'match': {'value': '$FACE_ID'}})
            r = urllib.request.Request(s.qdrant_url + '/collections/' + s.face_collection + '/points/count',
                data=json.dumps({'filter': f, 'exact': True}).encode(), headers={'Content-Type': 'application/json'}, method='POST')
            out.append(str(json.loads(urllib.request.urlopen(r, timeout=30).read())['result']['count']))
            out.append('H' if '$AB' in hidden else 'V')
    print(' '.join(out))
asyncio.run(main())" 2>/dev/null | tail -1 | tr -d '\r')
[ "$FILT" = "1 V 0 H" ] && ok "faces.access_filter with the hidden set (what face search uses): BOTH matches 1 (AB visible), HRO matches 0 (AB in its hidden set)" \
  || bad "access_filter (BOTH count, AB?, HRO count, AB?): '$FILT'"
note "decision 4: the face carries no payload label; the AC1 must_not source∈H pushdown is the gate, proven above in-process and through the served route"

# ── 8: agents ───────────────────────────────────────────────────────────────
hdr "8 — agents: agent holds HR, invoker holds HR + PAY -> the run sees HR-only documents (H), not HR + PAY ones (AB)"
QUESTION="What is the secret code word for reference phrase $CANARY_H, and the one for reference phrase $CANARY_AB?"
q "DELETE FROM agent_run_briefs WHERE run_id IN (SELECT r.id FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE a.name = '$AGENT');
   DELETE FROM agent_runs WHERE agent_id IN (SELECT id FROM agents WHERE name = '$AGENT');
   DELETE FROM agent_group_members WHERE agent_id IN (SELECT id FROM agents WHERE name = '$AGENT');
   DELETE FROM agents WHERE name = '$AGENT';" >/dev/null
api "$JUP" POST /api/agents "{\"name\":\"$AGENT\",\"levels\":[\"PROTECTED_B\"],\"bounds\":{\"max_sub_questions\":1,\"max_retrievals\":1}}"
AGID=$(jget id <<<"$BODY")
if [ "$CODE" != "201" ] || [ -z "$AGID" ] || [ "$AGID" = "ERR" ]; then
  bad "UP agent create -> $CODE $BODY — line 8 is not evidence"
else
  ok "UP creates the agent at [PROTECTED_B] -> 201"
  # Fixture: the agent joins a group granted HR (the C4 agent-membership table).
  q "INSERT INTO agent_group_members (group_id, agent_id) VALUES ('$G_AG', '$AGID') ON CONFLICT DO NOTHING;" >/dev/null
  SETS=$(kx kuloko-api python -c "
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.compartments import agent_compartment_set, user_compartment_set
async def main():
    async with get_engine().connect() as c:
        uid = (await c.execute(text('SELECT id FROM users WHERE username = :u'), {'u': '$UP'})).scalar()
    a = await agent_compartment_set('$AGID'); i = await user_compartment_set(uid)
    print('|'.join(','.join(sorted(x)) for x in (a, i, a & i)))
asyncio.run(main())" 2>/dev/null | tail -1 | tr -d '\r')
  IFS='|' read -r S_AG S_INV S_RUN <<<"$SETS"
  [ "$S_AG" = "$HR" ] && [ "$S_INV" = "$(srt "$HR,$PAY")" ] && [ "$S_RUN" = "$HR" ] \
    && ok "agent set = {HR}, invoker set = {HR, PAY}, intersection = {HR} (agent_compartment_set ∩ user_compartment_set)" || bad "sets: agent '$S_AG' invoker '$S_INV' run '$S_RUN'"
  # In-process, deterministic: the retrieval the run makes, with the run's set and with the invoker's.
  RET=$(kx kuloko-api env Q="$QUESTION" python -c "
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.compartments import agent_compartment_set, user_compartment_set
from kuloko_api.levels import levels_for_agent, levels_for_user
from kuloko_api.retrieval import classified_retrieve
async def main():
    async with get_engine().connect() as c:
        uid = (await c.execute(text('SELECT id FROM users WHERE username = :u'), {'u': '$UP'})).scalar()
        lv = (await levels_for_agent(c, '$AGID')).intersect(await levels_for_user(c, uid))
    inv = await user_compartment_set(uid); run = (await agent_compartment_set('$AGID')) & inv
    out = []
    for comps in (inv, run):
        r = await classified_retrieve(os.environ['Q'], lv, compartments=frozenset(comps))
        srcs = {(p.get('payload') or {}).get('source') for p in r['points']}
        out.append(('H' if '$H' in srcs else '-') + ('A' if '$AB' in srcs else '-'))
    print(' '.join(out))
asyncio.run(main())" 2>/dev/null | tail -1 | tr -d '\r')
  [ "${RET%% *}" = "HA" ] && ok "POSITIVE: with the invoker's own set {HR, PAY} the same retrieval returns both H and AB" || bad "invoker-set retrieval (H/AB): '${RET%% *}' — the negative below would be vacuous"
  [ "${RET##* }" = "H-" ] && ok "with the run's set {HR} the retrieval returns H and NOT AB" || bad "run-set retrieval (H/AB): '${RET##* }'"
  # The live run.
  W=$(wm)
  api "$JUP" POST "/api/agents/$AGID/run" "$(python3 -c 'import json,sys;print(json.dumps({"question":sys.argv[1]}))' "$QUESTION")"
  RUN=$(jget run_id <<<"$BODY")
  [ "$CODE" = "202" ] && [ -n "$RUN" ] && ok "UP's run started ($RUN)" || bad "UP run -> $CODE $BODY"
  [ "$(q "SELECT (SELECT string_agg(x, ',' ORDER BY x) FROM jsonb_array_elements_text(detail->'compartments') x) || '|' || (detail->>'compartments_agent_count') || '|' || (detail->>'compartments_invoker_count') FROM audit_log WHERE id > $W AND action = 'agent.run.started' AND target_id = '$RUN';")" = "$HR|1|2" ] \
    && ok "agent.run.started records compartments [HR], agent count 1, invoker count 2 — the AND, not a union (id watermark)" || bad "agent.run.started detail wrong"
  ST=$(wait_run "$RUN"); note "the run ended: $ST"
  [ "$(q "SELECT count(*) > 0 AND bool_and(detail->'compartments' = '[\"$HR\"]'::jsonb) FROM audit_log WHERE action = 'agent.run.retrieval' AND target_id = '$RUN';")" = "t" ] \
    && ok "every retrieval of the run ran with compartments [HR] only" || bad "a retrieval ran with another set (or none ran)"
  F=$(q "SELECT findings::text FROM agent_run_briefs WHERE run_id = '$RUN';")
  [ -n "$F" ] && ok "POSITIVE: the run wrote findings" || bad "the run wrote no findings — the negative below is vacuous"
  [ -n "$F" ] && ! grep -qF "$SECRET_AB" <<<"$F" && ! grep -qF "$AB" <<<"$F" \
    && ok "the findings neither contain AB's secret nor name AB" || bad "LEAK: the run's findings reach AB"
  grep -qF "$SECRET_H" <<<"$F" && note "the findings contain H's secret (the HR-only document was used)" \
    || note "the findings do not quote H's secret (model-dependent; the in-process retrieval above is the positive)"
fi

# ── 6: replace keeps labels; θ over the set ─────────────────────────────────
hdr "6 — replace keeps the labels; a replacer who may not assign one of them gets the uniform 404"
[ "$(reg_has "$JBOTH" "$AB")" = "YES" ] && [ "$(dl_code "$JBOTH" "$AB")" = "200" ] \
  && ok "POSITIVE: BOTH can SEE AB (register, download) — so a refusal below is θ, not visibility" || bad "BOTH cannot see AB — the θ line is not evidence"
txt "$WORK/ab2.txt" "$CANARY_AB" "replaced-by-both-$RID"
W=$(wm)
up_split "$(upload "$JBOTH" "$WORK/ab2.txt" "$DISP_AB" "" "zz-ac4-ab-${RID}__000000000000.txt")"; M_CODE="$UP_CODE"; M_B="$B"
up_split "$(upload "$JBOTH" "$WORK/ab2.txt" "$DISP_AB" "" "$AB")"
[ "$UP_CODE" = "404" ] && [ "$M_CODE" = "404" ] && [ "$B" = "$M_B" ] && grep -qF 'document not found' <<<"$B" \
  && ok "BOTH (holds HR + PAY, may assign neither: no documents.compartment) replaces AB -> 404 'document not found', byte-identical to a missing identity" \
  || bad "BOTH replace -> $UP_CODE '$B' vs missing $M_CODE '$M_B'"
[ "$(aud "$W" "action='ingest.upload' AND success AND target_id='$AB'")" = "0" ] && [ "$(labels_db "$AB")" = "$(srt "$K_HR,$K_PAY")" ] \
  && ok "nothing written: no ingest.upload success row for AB, labels still HR + PAY (id watermark)" || bad "the refused replace wrote something"
GEN=$(fin_epoch "$AB"); W=$(wm)
txt "$WORK/ab3.txt" "$CANARY_AB" "$SECRET_AB"
up_split "$(upload "$JUP" "$WORK/ab3.txt" "$DISP_AB" "" "$AB")"
[ "$UP_CODE" = "200" ] && [ "$(idof "$B")" = "$AB" ] && ok "POSITIVE: UP (may assign HR and PAY) replaces AB with no label chosen -> 200, the same identity" || bad "UP replace -> $UP_CODE '$B'"
[ "$(labels_db "$AB")" = "$(srt "$K_HR,$K_PAY")" ] && ok "labels kept: AB still carries HR and PAY" || bad "AB labels after replace: '$(labels_db "$AB")'"
[ "$(cue "$B" keys)" = "$(srt "$K_HR,$K_PAY")" ] && [ "$(cue "$B" inherited)" = "True" ] && [ "$(cue "$B" member)" = "True" ] \
  && ok "the inherited cue names the LIST {HR, PAY}, inherited=true, member=true" || bad "replace cue: keys '$(cue "$B" keys)' inherited '$(cue "$B" inherited)' member '$(cue "$B" member)'"
[ "$(aud "$W" "action='ingest.upload' AND success AND target_id='$AB' AND detail->>'replace'='true' AND NOT detail ? 'labels'")" = "1" ] \
  && ok "audited: ingest.upload replace=true with no labels change (id watermark)" || bad "no replace audit row for AB"
wait_gen "$AB" "$GEN" && ok "the replacement finalized" || bad "the replacement never finalized"
[ "$(reg_has "$JHR" "$AB")" = "NO" ] && ok "HRO still does not see AB after the replace" || bad "LEAK: the replace exposed AB to HRO"

# ── 5: release deletes one label ────────────────────────────────────────────
hdr "5 — release deletes one label: releasing AB from HR leaves PAY"
W=$(wm)
api "$JMGR" POST "/api/compartments/$HR/retag" "{\"target_compartment_id\":null,\"document_names\":[\"$AB\"]}"
[ "$CODE" = "200" ] && grep -qF "$AB" <<<"$(jget retagged <<<"$BODY")" && ok "POSITIVE: MGR's bulk release of HR on AB -> 200, AB retagged" || bad "release -> $CODE $BODY"
[ "$(labels_db "$AB")" = "$K_PAY" ] && ok "PAY remains: AB now carries PAY only (the release removed HR, not every label — A-4)" || bad "AB labels after release: '$(labels_db "$AB")' (want PAY)"
[ "$(labels_db "$H")" = "$K_HR" ] && ok "H (HR, not in document_names) untouched" || bad "H labels changed: '$(labels_db "$H")'"
[ "$(aud "$W" "action='document.compartment.updated' AND success AND target_id='$AB' AND detail->>'bulk'='true' AND detail->>'from'='$K_HR' AND detail->'to' = 'null'::jsonb")" = "1" ] \
  && ok "audited: document.compartment.updated bulk, from HR to null (id watermark)" || bad "no bulk release audit row"
[ "$(reg_has "$JBOTH" "$AB")" = "YES" ] && ok "POSITIVE: BOTH (holds PAY) still sees AB" || bad "BOTH lost AB"
[ "$(reg_has "$JHR" "$AB")" = "NO" ] && ok "HRO (no PAY) still does not see AB — PAY still gates it" || bad "LEAK: HRO sees AB after HR was released (PAY was lost)"

if [ "${KEEP:-0}" = 1 ]; then
  hdr "HAND CHECK — fixture kept (KEEP=1)"
  note "BOTH ($BOTH) sees '$DISP_AB' (now PAY only), '$DISP_H' (HR), '$DISP_O' (OPEN). HRO ($HRO) sees '$DISP_H' only. (smoke password: handoff §3)"
  note "LAB ($LAB) sees '$L_OPEN' in the upload label picker and neither '$L_HR' nor '$L_PAY'."
  note "then remove it: CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac4.sh"
fi

hdr "RESULT"
echo "log: $LOG"
if [ "$FAIL" -eq 0 ]; then echo "WP-AC4a checkpoint PASSED"; else echo "WP-AC4a checkpoint FAILED ($FAIL)"; exit 1; fi
