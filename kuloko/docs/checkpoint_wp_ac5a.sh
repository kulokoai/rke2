#!/usr/bin/env bash
# ============================================================================
# WP-AC5a checkpoint — restricted cases: documents only named people can see.
# Lines 1-11 are AC5a (engine and API), 12 is AC5b (what the screens call),
# 13-17 are AC6 (lifecycle; docs/WP-AC6_CaseLifecycle_Kickoff.md §5).
# docs/WP-AC5_RestrictedCases_Kickoff.md §2, §3, §4 steps 1-7, §5 acceptance,
# §10 answers; assumptions docs/WP-AC5_RestrictedCases_Assumptions_Confirmed.md.
#
# THE RULES UNDER TEST (code: migration 0032_cases, access.py, compartments.py
# user_compartment_set / document_tags / hidden_document_names, routers/
# cases.py, case_rules.py, routers/gateway.py _resolve_upload_case +
# ingest_document, routers/prep.py bootstrap / token, routers/audit_log.py,
# audit.py, routers/legal_holds.py _hold_target_or_404, routers/agents.py,
# routers/dashboard.py health, build_info.py):
#   - visible(P,d) <=> level AND labels AND rcases(d) ⊆ C(P). A restricted case
#     rides the label machinery as one more need-to-know token ("case:<id>")
#     held only by its ACTIVE members (state open or closed). Membership never
#     grants a level or a label (variant g). Agents hold no case token (Q-14).
#   - Existence is a membership fact: every /api/cases/{handle} route answers a
#     non-member exactly like a missing handle, 404 "case not found". No
#     administrator exception.
#   - Q-5 safeguard 3: POST /api/cases -> 409 "Restricted cases need a
#     custodian. Ask your administrator." while no ACTIVE user holds
#     cases.custodian. Safeguard 2: GET /api/dashboard/health carries
#     attention [{key: no_custodian, label: "No custodian assigned"}] then.
#   - The custodian (cases.custodian, NOT seeded to Administrators) lists every
#     restricted case's handle, owner, members and state (GET
#     /api/custodian/cases), never a name or a document, and reads nothing.
#   - Q-18: a subject can never be a member -> 409 "A subject of a case cannot
#     be one of its members."
#   - Q-7: POST /api/cases/{handle}/documents copy = a NEW identity (source and
#     sha256 recorded); moved only when the original's uploader is an active
#     member, else 409 "Its uploader is not on this case; copy it instead."
#   - Q-17: GET /api/cases/{handle}/gap?classification=&labels= names the
#     members who would not see such a document and what each lacks.
#   - Q-15: audit rows about a case document carry scope_case_ids (automatic
#     for target_type "document"); a non-member's audit list leaves them out
#     (rows AND total); a custodian sees them with names masked to the handle.
#   - Q-16: a per-document hold on a case document: the case owner or a
#     custodian only; anyone else gets the nonexistent-document 404.
#   - Prep contract v4 (API level 7): bootstrap `member_cases`,
#     `may_create_case`; token `case_handle` -> the upload's uniform 404.
#
# EVERY NEGATIVE LINE HAS A POSITIVE CONTROL, WRITTEN FIRST. A refusal that
# "passes" because a login, a grant or a fixture is broken proves nothing.
# Audit assertions use an id WATERMARK, never a ts window (CLAUDE.md §6).
#
# Accounts (seeded by this script, idempotent, the checkpoint_wp_ac4b.sh
# shape; every run group holds the level set {PROTECTED_B} through
# group_levels; the run label LBL (need-to-know) is granted through the API,
# the C2 grant path, to every group except GAPGRP):
#   ADM  zz-smoke-ac5-adm-<rid>  member of Administrators (the
#                                checkpoint_wp_ac3b.sh precedent) and of ADMGRP
#                                (holds LBL). Creates LBL, grants it, creates
#                                the case type and its role. Line 2's
#                                "administrator who is not a member".
#   OWN  zz-smoke-ac5-own-<rid>  "O": cases.create (OWNGRP is the case type's
#                                role), source.upload/view, query.run,
#                                documents.legalhold, documents.compartment.
#                                Holds LBL. Creates K (owner), copies/moves.
#   MEM  zz-smoke-ac5-mem-<rid>  "M": source.upload/view, query.run,
#                                documents.legalhold, documents.compartment,
#                                agent.create, agent.run, audit.view. Holds
#                                LBL. Member of K. Uploads D (into K), CTL, MV.
#   NON  zz-smoke-ac5-non-<rid>  "N": the same level and label as M, NOT a
#                                member. source.upload/view, query.run,
#                                documents.legalhold, audit.view.
#   SUB  zz-smoke-ac5-sub-<rid>  "S": subject of K. source.upload/view,
#                                query.run. Holds LBL.
#   CUS  zz-smoke-ac5-cus-<rid>  "C": source.view, audit.view,
#                                documents.legalhold; holds LBL. Gets
#                                cases.custodian in line 1 (psql: fixture
#                                setup — there is no grant screen for it yet).
#   UPL  zz-smoke-ac5-upl-<rid>  "U": source.upload/view, documents.purge;
#                                holds LBL. Not a member. Uploads U-doc.
#   GAP  zz-smoke-ac5-gap-<rid>  "G": source.view, query.run. Level B, NO
#                                label. Added to K in line 4 (the positive
#                                add). Line 6's member who lacks LBL.
# Groups: zz-smoke-ac5-{adm,own,mem,non,sub,cus,upl,gap,ag}grp-<rid>
#         (aggrp: the agent's group, holds LBL; no users).
# Case type: zz-smoke-ac5-type-<rid> (restricted), role OWNGRP.
# Case K:    "AC5a Kestrel inquiry <rid>", owner O, members O + M (+ G in
#            line 4), subject S. Its handle is random (RC-xxxxx).
# Documents (Protected B, uploaded as text):
#   CTL  zz-ac5-ctl-<rid>.txt   M, label LBL, NOT in a case — the positive
#                               control: everyone holding LBL sees it, so a
#                               refusal of D is the case and nothing else.
#   D    zz-ac5-case-<rid>.txt  M, label LBL, case_handle K.
#   UD   zz-ac5-u-<rid>.txt     U, no label, no case (line 5's original).
#   CP   (minted from UD's name) O's copy of UD into K.
#   MV   zz-ac5-mv-<rid>.txt    M, no label, no case; moved into K (line 5).
#
# Execution order: 11 (no fixture), SETUP accounts + label + case type, 1
# (creates K), 4 (adds G), SETUP CTL + D, 2, 3, 6, 7, 8, 9, 10, 5 (last: it
# purges UD), 12 (WP-AC5b: people picker, access history, the desktop's gap
# form by rank and label key, notices), 13-17 (WP-AC6: close/reopen, deputy
# and review, emergency add, archive/reactivate/retire, owner continuity and
# credential-reset notices). Line 17 DEACTIVATES O (owner continuity), so it
# runs last; O's session is dead afterwards. Lines 2 (search) and 9 (retrieval embeds the question) need the
# box in SERVE mode, and every upload must finalize.
#
# LINE 1 AND THE STATE OF THE BOX: the 409 can only be shown while no active
# user holds cases.custodian. If the box already has one, the script NOTES it,
# checks the badge is OFF instead, and skips the 409. It never removes or
# deactivates a real custodian. This run's custodian (C) disappears with its
# group in the EXIT trap, so the "No custodian assigned" badge returns
# afterwards on a box that had none.
#
# RUN on the k3s appliance, from the repo root, never concurrently with the
# suite or another checkpoint. Nothing to set first. HTTP goes through the
# k8s ingress at https://query.rag.local (443), everything else through
# `sudo k3s kubectl -n rag exec deploy/<name>`. No Docker. It writes its own
# log to docs/run-logs/wp-ac5a/ and prints the log's path at the end.
# Overrides, rarely needed: GATE, KUBECTL (default "sudo k3s kubectl"),
# K3S_NAMESPACE (default rag), LOG, RID.
#
# The EXIT trap removes what the run created (fixture teardown, not a bypass
# of anything under test): the run's documents (vectors via the purge
# helpers, rows, label rows, holds, files); the run's cases — case tables are
# INSERT/soft-remove only for the app role, so notices, case_documents,
# case_subjects, case_members, cases, case_type_roles and case_types rows go
# through kuloko_admin psql, children first; the agent; the label (its grants
# and label rows first; FK RESTRICT); the run's groups (and with CUSGRP the
# run's custodian); ADM leaves Administrators; every run account is
# deactivated. audit_log rows stay (append-only); their scope_case_ids then
# name a deleted case, so they remain invisible to non-custodians. KEEP=1
# leaves everything; CLEANUP_ONLY=1 then removes it. A run that finds this
# run id's case type already present stops and asks for CLEANUP_ONLY=1 first.
# A full run takes ~10-20 minutes (five uploads finalizing, three searches).
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"          # the k8s ingress, port 443
DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"
read -r -a KC <<<"${KUBECTL:-sudo k3s kubectl}"; NS="${K3S_NAMESPACE:-rag}"
SMOKE_PW="${SMOKE_PW:-compartment-smoke-password-55}"   # what SETUP seeds below
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RF=/mnt/data/shared/rag-files

RID="${RID:-ac5achk}"
ADM="zz-smoke-ac5-adm-$RID"; OWN="zz-smoke-ac5-own-$RID"; MEM="zz-smoke-ac5-mem-$RID"
NON="zz-smoke-ac5-non-$RID"; SUB="zz-smoke-ac5-sub-$RID"; CUS="zz-smoke-ac5-cus-$RID"
UPL="zz-smoke-ac5-upl-$RID"; GAP="zz-smoke-ac5-gap-$RID"
AGENT="zz-smoke-ac5-agent-$RID"

K_LBL="zz-smoke-ac5-label-$RID"; L_LBL="AC5a Inquiries $RID"
TYPE_NAME="zz-smoke-ac5-type-$RID"
CASE_NAME="AC5a Kestrel inquiry $RID"            # must never reach a non-member, an audit row or C
BAD_CASE="AC5a Refused $RID"                     # line 4's refused create; never exists

DISP_CTL="zz-ac5-ctl-$RID.txt"; DISP_D="zz-ac5-case-$RID.txt"
DISP_U="zz-ac5-u-$RID.txt";     DISP_MV="zz-ac5-mv-$RID.txt"
DISP_R="zz-ac5-refused-$RID.txt"                 # line 10's refused upload
STEM_D="zz-ac5-case-$RID"                        # in D's identity AND display name
MISS="zz-ac5-missing-${RID}__000000000000.txt"   # an identity that does not exist

CANARY_CTL="birch-otter-3318";  SECRET_CTL="copper-ledger-6620"
CANARY_D="flint-magpie-7742";   SECRET_D="velvet-anvil-2195"
CANARY_U="moss-pelican-5083";   SECRET_U="quartz-bellows-4471"
CANARY_MV="tawny-ibis-9126";    SECRET_MV="marble-spindle-3057"

# The locked sentences (routers/cases.py).
NEED_CUSTODIAN="Restricted cases need a custodian. Ask your administrator."
SUBJECT_REFUSAL="A subject of a case cannot be one of its members."
MOVE_REFUSAL="Its uploader is not on this case; copy it instead."

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }

# kx <deployment> CMD...  runs CMD in that Deployment's pod (kxi: with stdin)
kx(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec "deploy/$d" -- "$@"; }
kxi(){ local d="$1"; shift; "${KC[@]}" -n "$NS" exec -i "deploy/$d" -- "$@"; }

# The script writes its own log (docs/run-logs/ is gitignored).
mkdir -p "$REPO/docs/run-logs/wp-ac5a"
TAG=checkpoint
LOG="${LOG:-$REPO/docs/run-logs/wp-ac5a/$TAG-$(date +%Y%m%d-%H%M%S).log}"
exec > >(tee "$LOG") 2>&1
echo "WP-AC5a $TAG | $(git -C "$REPO" log -1 --oneline 2>/dev/null) | gate $GATE | log $LOG"

# ── 11: grep pin (needs no stack; runs before the preflight on purpose) ─────
hdr "11 — grep pin: the case tables are read and written only where established"
# Established 2026-11-04 against the AC5a source (a grep, not a guess): only
# these three files reference case_members / case_documents / case_subjects
# or the cases table. audit.py, routers/audit_log.py, routers/legal_holds.py,
# routers/prep.py, routers/dashboard.py and case_rules.py reach cases ONLY
# through access.py's helpers. (gateway.py's case_documents INSERT is the
# upload-transaction write, A-2; its docstring also names the table.)
PIN_ALLOWED="access.py routers/cases.py routers/gateway.py"
API_SRC="$REPO/backend/kuloko_api"
PIN_RE='\b(case_members|case_documents|case_subjects)\b|(FROM|JOIN|INTO|UPDATE)[[:space:]]+cases\b'
PIN_FILES=$(grep -rlE "$PIN_RE" --include='*.py' "$API_SRC" | sed "s|$API_SRC/||" | LC_ALL=C sort)
for f in $PIN_ALLOWED; do
  grep -qxF "$f" <<<"$PIN_FILES" && ok "POSITIVE: the grep sees the case tables in $f (the pin is not vacuous)" \
    || bad "the case tables were not found in $f — the pin's file list is stale (re-establish it)"
done
OUT_PIN=$(grep -vxF -f <(tr ' ' '\n' <<<"$PIN_ALLOWED") <<<"$PIN_FILES" | sed '/^$/d' || true)
[ -z "$OUT_PIN" ] && ok "no other file under backend/kuloko_api names a case table (case reads go through access.py)" \
  || { bad "a case table is referenced outside the pin:"; sed 's/^/        /' <<<"$OUT_PIN"; grep -rnE "$PIN_RE" --include='*.py' "$API_SRC" | grep -F -f <(sed 's|^|/|' <<<"$OUT_PIN") | sed 's/^/        /'; }

# Preflight: kubectl first (sudo asks for its password here, once), then the ingress.
"${KC[@]}" -n "$NS" get deploy kuloko-api kuloko-db node-red >/dev/null \
  || { echo "PREFLIGHT: '${KC[*]} -n $NS get deploy' failed. Run this on the appliance."; exit 1; }
c=$(curl -sk -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
[ "$c" != "000" ] || { echo "PREFLIGHT: $GATE does not answer (expected the k8s ingress on 443)"; exit 1; }
q(){ kx kuloko-db psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }
AC5_DEPLOYED=$(q "SELECT to_regclass('public.cases') IS NOT NULL AND to_regclass('public.case_documents') IS NOT NULL;")
[ "$AC5_DEPLOYED" = "t" ] || { echo "PREFLIGHT: the case tables do not exist (got '$AC5_DEPLOYED') — AC5a (migration 0034) is not deployed. Deploy it, then run this."; exit 1; }
API_LEVEL=$(curl -sk "$GATE/api/version" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("api_level",""))
except Exception: print("ERR")')
[ "${API_LEVEL:-0}" -ge 8 ] 2>/dev/null || { echo "PREFLIGHT: /api/version api_level is '$API_LEVEL' (expected 8 or later) — the API image is not AC6 (lines 13-17 need it). Deploy it, then run this."; exit 1; }
AC6_DEPLOYED=$(q "SELECT count(*) FROM information_schema.columns WHERE table_name = 'cases' AND column_name = 'review_due';")
[ "$AC6_DEPLOYED" = "1" ] || { echo "PREFLIGHT: cases.review_due does not exist — AC6 (migration 0035) is not deployed. Deploy it, then run this."; exit 1; }

login(){ PW="$SMOKE_PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; }
# api <jar> <method> <path> [json] -> sets BODY/CODE (never call in $(...))
api(){ local jar="$1" m="$2" p="$3" d="${4:-}"; local out
  out=$(curl -sk -w $'\n%{http_code}' -b "$jar" -X "$m" "$GATE$p" \
        -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' \
        ${d:+-d "$d"}); CODE="${out##*$'\n'}"; BODY="${out%$'\n'*}"; }
# upload <jar> <file> <multipart-name> [label-ids,csv] [case_handle]
#   -> body + code on the last line; split with up_split. One `labels` field per id.
upload(){ local args=(-sk -b "$1" -w '\n%{http_code}' -X POST "$GATE/api/ingest/upload" \
    -H 'X-Kuloko-CSRF: 1' -F "file=@$2;filename=$3;type=text/plain") l
  if [ -n "${4:-}" ]; then IFS=',' read -r -a _labs <<<"$4"; for l in "${_labs[@]}"; do args+=(-F "labels=$l"); done; fi
  [ -n "${5:-}" ] && args+=(-F "case_handle=$5")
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
# srt <a,b,...> -> the same items, byte-sorted (C collation; python sorted() agrees)
srt(){ tr ',' '\n' <<<"$1" | LC_ALL=C sort | paste -sd, -; }
newuuid(){ python3 -c 'import uuid;print(uuid.uuid4())'; }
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
# reg_total <jar> [q] -> the register's `total` (after every guard)
reg_total(){ curl -sk -b "$1" "$GATE/api/documents?limit=1${2:+&q=$(urlenc "$2")}" | python3 -c 'import json,sys
try: print(json.loads(sys.stdin.read()).get("total","ERR"))
except Exception: print("ERR")'; }
dl_code(){ curl -sk -b "$1" -o /dev/null -w '%{http_code}' "$GATE/api/documents/$(urlenc "$2")"; }
# dl_full <jar> <identity> -> "<code>|<body>" (for byte-identical refusal checks)
dl_full(){ local o; o=$(curl -sk -b "$1" -w $'\n%{http_code}' "$GATE/api/documents/$(urlenc "$2")"); echo "${o##*$'\n'}|${o%$'\n'*}"; }
# full <jar> <method> <path> [json] -> "<code>|<body>"
full(){ api "$@"; echo "$CODE|$BODY"; }
# events_n <jar> <identity> -> how many pipeline events the caller sees for it
events_n(){ curl -sk -b "$1" "$GATE/api/ingestion/events?display_name=$(urlenc "$2")&limit=100" | python3 -c 'import json,sys
try: print(len(json.loads(sys.stdin.read()).get("events",[])))
except Exception: print("ERR")'; }
# attention <health-json> -> the attention keys (comma list; "" when absent)
attention(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print(",".join((a or {}).get("key","") for a in d.get("attention") or []))' <<<"$1"; }
status_of(){ q "SELECT status FROM ingest_files WHERE source_file='$1' ORDER BY first_seen_at DESC LIMIT 1;"; }
wait_finalized(){ local s=""
  for _ in $(seq 1 120); do s=$(status_of "$1"); [ "$s" = "finalized" ] && return 0; sleep 5; done
  echo "$s"; return 1; }
aud(){ q "SELECT count(*) FROM audit_log WHERE id > $1 AND $2;"; }
wm(){ q "SELECT COALESCE(max(id),0) FROM audit_log;"; }
uid_of(){ q "SELECT id FROM users WHERE username='$1';"; }
custodians(){ q "SELECT count(DISTINCT u.id) FROM group_permissions gp JOIN group_members gm ON gm.group_id = gp.group_id JOIN users u ON u.id = gm.user_id WHERE gp.permission_slug = 'cases.custodian' AND u.is_active;"; }
txt(){ printf 'WP-AC5a checkpoint fixture, run %s. Reference phrase: %s. The secret code word for this reference phrase is %s. This file exists only so the restricted cases checkpoint can prove that a document in a restricted case is visible to the case members and to nobody else. It clears the extraction floor comfortably.\n' "$RID" "$2" "$3" > "$1"; }

RUN_TYPES="SELECT id FROM case_types WHERE name = '$TYPE_NAME'"
RUN_CASES="SELECT id FROM cases WHERE case_type_id IN ($RUN_TYPES)"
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
    if not [p for d in ('landing', 'pending', 'pending-code') for p in (RF / d).glob('zz-ac5-*$RID*')]:
        break
    time.sleep(5)
async def main():
    async with get_engine().connect() as c:
        rows = (await c.execute(text(
            \"SELECT document_name FROM document_classifications WHERE document_name LIKE 'zz-ac5-%' AND document_name LIKE :r \"
            \"UNION SELECT document_name FROM documents WHERE document_name LIKE 'zz-ac5-%' AND document_name LIKE :r \"
            \"UNION SELECT source_file FROM ingest_files WHERE source_file LIKE 'zz-ac5-%' AND source_file LIKE :r\"),
            {'r': '%$RID%'})).all()
    for (n,) in rows:
        await remove_vectors(await resolve_purge_names(n))
asyncio.run(main())" 2>/dev/null
  q "DELETE FROM documents                WHERE document_name LIKE 'zz-ac5-%$RID%';
     DELETE FROM legal_holds              WHERE artifact_id   LIKE 'zz-ac5-%$RID%';
     DELETE FROM document_labels          WHERE document_name LIKE 'zz-ac5-%$RID%';
     DELETE FROM document_governance      WHERE document_name LIKE 'zz-ac5-%$RID%';
     DELETE FROM document_classifications WHERE document_name LIKE 'zz-ac5-%$RID%';
     DELETE FROM ingest_files             WHERE source_file   LIKE 'zz-ac5-%$RID%' OR filepath LIKE '%zz-ac5-%$RID%';
     DELETE FROM ingestion_events         WHERE display_name  LIKE 'zz-ac5-%$RID%';" >/dev/null
  kx kuloko-api python -c "
import pathlib
for d in ('landing', 'pending', 'pending-code', 'processed', 'failed', 'meta', 'purged'):
    for p in pathlib.Path('$RF/' + d).glob('zz-ac5-*$RID*'):
        p.unlink(missing_ok=True) if p.is_file() else None" 2>/dev/null
  # 2) The run's cases, children first (case tables are INSERT/soft-remove
  #    only for the app role, so this goes through kuloko_admin). Own
  #    statement, so a failure here cannot roll back the deletes above.
  q "DELETE FROM notices         WHERE case_id IN ($RUN_CASES)
                                   OR recipient_user_id IN (SELECT id FROM users WHERE username LIKE 'zz-smoke-ac5-%-$RID');
     DELETE FROM case_documents  WHERE case_id IN ($RUN_CASES) OR document_name LIKE 'zz-ac5-%$RID%';
     DELETE FROM case_subjects   WHERE case_id IN ($RUN_CASES);
     DELETE FROM case_members    WHERE case_id IN ($RUN_CASES);
     DELETE FROM cases           WHERE id IN ($RUN_CASES);
     DELETE FROM case_type_roles WHERE case_type_id IN ($RUN_TYPES);
     DELETE FROM case_types      WHERE name = '$TYPE_NAME';" >/dev/null
  # 3) The agent, its runs and briefs.
  q "DELETE FROM agent_run_briefs    WHERE run_id IN (SELECT r.id FROM agent_runs r JOIN agents a ON a.id = r.agent_id WHERE a.name = '$AGENT');
     DELETE FROM agent_runs          WHERE agent_id IN (SELECT id FROM agents WHERE name = '$AGENT');
     DELETE FROM agent_group_members WHERE agent_id IN (SELECT id FROM agents WHERE name = '$AGENT');
     DELETE FROM agents              WHERE name = '$AGENT';" >/dev/null
  # 4) The run's label: label rows and grants first (FK RESTRICT), then the
  #    compartment row; then the run's groups (CUSGRP's cases.custodian goes
  #    with it).
  q "DELETE FROM document_labels    WHERE compartment_id IN (SELECT id FROM compartments WHERE key = '$K_LBL');
     DELETE FROM group_compartments WHERE compartment_id IN (SELECT id FROM compartments WHERE key = '$K_LBL');
     DELETE FROM compartments       WHERE key = '$K_LBL';" >/dev/null
  q "DELETE FROM agent_group_members WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ac5-%-$RID');
     DELETE FROM group_compartments  WHERE group_id IN (SELECT id FROM groups WHERE name LIKE 'zz-smoke-ac5-%-$RID');
     DELETE FROM groups              WHERE name LIKE 'zz-smoke-ac5-%-$RID';" >/dev/null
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
        await c.execute(text(\"UPDATE users SET is_active = false WHERE username LIKE 'zz-smoke-ac5-%' AND username LIKE :r\"),
                        {'r': '%-$RID'})
    await invalidate_permissions()
asyncio.run(main())" 2>/dev/null
  rm -rf "$WORK"
}
if [ "${CLEANUP_ONLY:-0}" = 1 ]; then cleanup; echo "WP-AC5a fixture removed (rid $RID)"; exit 0; fi
LEFT=$(q "SELECT (SELECT count(*) FROM case_types WHERE name = '$TYPE_NAME') + (SELECT count(*) FROM compartments WHERE key = '$K_LBL');")
[ "${LEFT:-0}" = "0" ] || { echo "PREFLIGHT: this run id's case type or label already exists ($LEFT) — a KEEP=1 run left them. Run: RID=$RID CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac5a.sh"; rm -rf "$WORK"; exit 1; }
if [ "${KEEP:-0}" = 1 ]; then trap 'rm -rf "$WORK"' EXIT; else trap cleanup EXIT; fi

# ── deploy facts ────────────────────────────────────────────────────────────
hdr "DEPLOY — migration 0034, API level 7, the two slugs"
[ "$(q "SELECT version_num FROM alembic_version;")" = "0035" ] && ok "alembic is at 0035 (cases + AC6 lifecycle)" \
  || note "alembic_version is '$(q "SELECT version_num FROM alembic_version;")' (expected 0035; a later migration is fine)"
[ "$API_LEVEL" = "8" ] && ok "/api/version api_level = 8" || note "/api/version api_level = $API_LEVEL (later than 8)"
[ "$(q "SELECT count(*) FROM permissions WHERE slug IN ('cases.create','cases.custodian');")" = "2" ] \
  && ok "both slugs exist: cases.create, cases.custodian" || bad "cases.create / cases.custodian are not both in permissions"
[ "$(q "SELECT count(*) FROM group_permissions gp JOIN groups g ON g.id = gp.group_id WHERE g.name = 'Administrators' AND gp.permission_slug = 'cases.create';")" = "1" ] \
  && ok "Administrators holds cases.create (migration 0034)" || bad "Administrators lacks cases.create"
if [ "$(q "SELECT count(*) FROM group_permissions gp JOIN groups g ON g.id = gp.group_id WHERE g.name = 'Administrators' AND gp.permission_slug = 'cases.custodian';")" = "0" ]; then
  ok "Administrators does NOT hold cases.custodian (Q-5: separation of duties)"
  ADM_IS_CUSTODIAN=0
else
  bad "Administrators holds cases.custodian — someone granted it by hand (Q-5 says it must not). Lines 1-3 below treat ADM as a custodian."
  ADM_IS_CUSTODIAN=1
fi

# ── accounts ────────────────────────────────────────────────────────────────
hdr "SETUP — run-scoped accounts (idempotent; level set {PROTECTED_B}; no label yet; no custodian yet)"
kxi kuloko-api env SMOKE_RUN_ID="$RID" python - <<'PY'
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ["SMOKE_RUN_ID"]
PW = "compartment-smoke-password-55"   # the tests/wpac1_setup.py smoke password
def g(n): return f"zz-smoke-ac5-{n}grp-{RID}"
def u(n): return f"zz-smoke-ac5-{n}-{RID}"
# group -> slugs. Every group gets the level set {PROTECTED_B}. cases.custodian
# is NOT here: line 1 grants it to cusgrp after proving the 409.
GROUPS = {
    g("adm"): [],
    g("own"): ["cases.create", "source.upload", "source.view", "query.run",
               "documents.legalhold", "documents.compartment"],
    g("mem"): ["source.upload", "source.view", "query.run", "documents.legalhold",
               "documents.compartment", "agent.create", "agent.run", "audit.view"],
    g("non"): ["source.upload", "source.view", "query.run", "documents.legalhold", "audit.view"],
    g("sub"): ["source.upload", "source.view", "query.run"],
    g("cus"): ["source.view", "audit.view", "documents.legalhold"],
    g("upl"): ["source.upload", "source.view", "documents.purge"],
    g("gap"): ["source.view", "query.run"],
    g("ag"):  [],
}
USERS = {u(n): [g(n)] for n in ("adm", "own", "mem", "non", "sub", "cus", "upl", "gap")}

async def main():
    async with get_engine().begin() as conn:
        for grp, slugs in GROUPS.items():
            await conn.execute(text(
                "INSERT INTO groups (name, description) VALUES (:g, 'ephemeral WP-AC5a checkpoint group') "
                "ON CONFLICT (name) DO NOTHING"), {"g": grp})
            await conn.execute(text(
                "DELETE FROM group_levels WHERE group_id = (SELECT id FROM groups WHERE name = :g)"), {"g": grp})
            await conn.execute(text(
                "INSERT INTO group_levels (group_id, classification_id) "
                "SELECT g.id, c.id FROM groups g, classifications c WHERE g.name = :g "
                "AND c.code = 'PROTECTED_B' ON CONFLICT DO NOTHING"), {"g": grp})
            await conn.execute(text(
                "DELETE FROM group_permissions WHERE group_id = (SELECT id FROM groups WHERE name = :g)"), {"g": grp})
            if slugs:
                await conn.execute(text(
                    "INSERT INTO group_permissions (group_id, permission_slug) "
                    "SELECT id, s FROM groups, unnest(CAST(:s AS text[])) s WHERE name = :g"),
                    {"g": grp, "s": slugs})
        for usr, gs in USERS.items():
            await conn.execute(text(
                "INSERT INTO users (username, display_name, password_hash) VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, is_active = true, "
                "display_name = :u, must_change_password = false, totp_enabled = false, totp_secret = NULL"),
                {"u": usr, "h": hash_password(PW)})
            for grp in gs:
                await conn.execute(text(
                    "INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
                    "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"), {"g": grp, "u": usr})
        # ADM is an administrator (the checkpoint_wp_ac3b.sh precedent).
        await conn.execute(text(
            "INSERT INTO group_members (group_id, user_id) SELECT g.id, u.id FROM groups g, users u "
            "WHERE g.name = 'Administrators' AND u.username = :u ON CONFLICT DO NOTHING"), {"u": u("adm")})
    await invalidate_permissions()
    r = get_redis()
    for usr in USERS:
        await r.delete(f"kuloko:rl:user:{usr}", f"kuloko:lock:user:{usr}", f"kuloko:lockn:user:{usr}")
    print(f"WP-AC5a accounts ready (rid {RID})")

asyncio.run(main())
PY
for v in ADM OWN MEM NON SUB CUS UPL GAP; do
  n=$(q "SELECT count(*) FROM users WHERE username='${!v}' AND is_active;")
  [ "$n" = "1" ] || { bad "$v (${!v}) missing after setup — nothing below is evidence"; exit 1; }
done
gid(){ q "SELECT id FROM groups WHERE name='zz-smoke-ac5-$1grp-$RID';"; }
G_ADM=$(gid adm); G_OWN=$(gid own); G_MEM=$(gid mem); G_NON=$(gid non); G_SUB=$(gid sub)
G_CUS=$(gid cus); G_UPL=$(gid upl); G_GAP=$(gid gap); G_AG=$(gid ag)
for v in G_ADM G_OWN G_MEM G_NON G_SUB G_CUS G_UPL G_GAP G_AG; do [ -n "${!v}" ] || { bad "fixture group $v missing — nothing below is evidence"; exit 1; }; done
U_ADM=$(uid_of "$ADM"); U_OWN=$(uid_of "$OWN"); U_MEM=$(uid_of "$MEM"); U_NON=$(uid_of "$NON")
U_SUB=$(uid_of "$SUB"); U_CUS=$(uid_of "$CUS"); U_UPL=$(uid_of "$UPL"); U_GAP=$(uid_of "$GAP")
[ "$(q "SELECT count(*) FROM group_members gm JOIN groups g ON g.id = gm.group_id WHERE g.name = 'Administrators' AND gm.user_id = '$U_ADM';")" = "1" ] \
  && ok "ADM is a member of Administrators" || { bad "ADM is not in Administrators — line 2's administrator check is not evidence"; exit 1; }

declare -A JAR
for v in ADM OWN MEM NON SUB CUS UPL GAP; do
  JAR[$v]=$(mktemp); login "${JAR[$v]}" "${!v}"
  c=$(curl -sk -b "${JAR[$v]}" -o /dev/null -w '%{http_code}' "$GATE/api/auth/me")
  [ "$c" = "200" ] || { bad "$v login failed (auth/me -> $c) — nothing below is evidence"; exit 1; }
done
JADM=${JAR[ADM]}; JOWN=${JAR[OWN]}; JMEM=${JAR[MEM]}; JNON=${JAR[NON]}
JSUB=${JAR[SUB]}; JCUS=${JAR[CUS]}; JUPL=${JAR[UPL]}; JGAP=${JAR[GAP]}
ok "eight run-scoped accounts log in (ADM, O, M, N, S, C, U, G)"

hdr "SETUP — the label LBL (need-to-know) granted to every run group but GAPGRP; the case type with OWNGRP as its role"
W0=$(wm)   # the whole run's watermark (the case name must never reach audit_log)
api "$JADM" POST /api/compartments "{\"key\":\"$K_LBL\",\"label\":\"$L_LBL\",\"visibility\":\"need_to_know\"}"; LBL=$(jget id <<<"$BODY")
[ "$CODE" = "201" ] && [ -n "$LBL" ] && ok "ADM creates LBL (need-to-know) -> 201 ($LBL)" || { bad "create LBL -> $CODE $BODY — nothing below is evidence"; exit 1; }
for gname in G_ADM G_OWN G_MEM G_NON G_SUB G_CUS G_UPL G_AG; do
  api "$JADM" PUT "/api/compartments/$LBL/groups/${!gname}"
  [ "$CODE" = "200" ] || { bad "grant LBL to $gname -> $CODE $BODY — nothing below is evidence"; exit 1; }
done
ok "LBL granted to ADMGRP, OWNGRP, MEMGRP, NONGRP, SUBGRP, CUSGRP, UPLGRP, AGGRP (not GAPGRP) through the C2 grant path"
api "$JADM" POST /api/case-types "{\"name\":\"$TYPE_NAME\",\"restricted\":true}"; TID=$(jget id <<<"$BODY")
[ "$CODE" = "201" ] && [ -n "$TID" ] && [ "$(jget restricted <<<"$BODY")" = "True" ] \
  && ok "ADM (groups.manage): POST /api/case-types restricted -> 201 ($TID)" || { bad "create case type -> $CODE $BODY — nothing below is evidence"; exit 1; }
api "$JADM" PUT "/api/case-types/$TID/roles" "{\"group_ids\":[\"$G_OWN\"]}"
[ "$CODE" = "200" ] && ok "ADM: PUT /api/case-types/<type>/roles [OWNGRP] -> 200" || { bad "case type roles -> $CODE $BODY — nothing below is evidence"; exit 1; }
api "$JOWN" GET /api/case-types/creatable
[ "$CODE" = "200" ] && grep -qF "$TID" <<<"$BODY" && ok "POSITIVE: O's GET /api/case-types/creatable lists the type (so a refusal below is not a 403 on the type)" \
  || { bad "O creatable -> $CODE $BODY — line 1 is not evidence"; exit 1; }
api "$JMEM" GET /api/case-types/creatable
[ "$CODE" = "403" ] && ok "M (no cases.create) -> 403 on /api/case-types/creatable" || bad "M creatable -> $CODE $BODY"

# uset <username> -> the user's resolved set (label ids and case:<id> tokens), sorted
uset(){ kx kuloko-api python -c "
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.compartments import user_compartment_set
async def main():
    async with get_engine().connect() as c:
        uid = (await c.execute(text('SELECT id FROM users WHERE username = :u'), {'u': '$1'})).scalar()
    print(','.join(sorted(await user_compartment_set(uid))))
asyncio.run(main())" 2>/dev/null | tail -1 | tr -d '\r'; }
for v in MEM NON SUB CUS UPL OWN; do
  [ "$(uset "${!v}")" = "$LBL" ] || { bad "$v's set is '$(uset "${!v}")' (expected LBL only) — nothing below is evidence"; exit 1; }
done
[ -z "$(uset "$GAP")" ] && ok "O, M, N, S, C and U hold exactly LBL; G holds nothing (before any case exists)" \
  || { bad "G's set is '$(uset "$GAP")' — line 6 is not evidence"; exit 1; }
# ADM also inherits whatever labels Administrators holds on this box: only LBL is required.
S_ADM=$(uset "$ADM")
tr ',' '\n' <<<"$S_ADM" | grep -qxF "$LBL" && ok "ADM holds LBL (plus anything Administrators holds: '$S_ADM')" \
  || { bad "ADM's set '$S_ADM' lacks LBL — line 2's administrator check is not evidence"; exit 1; }

# ── 1: safeguard 3 and 2 ────────────────────────────────────────────────────
hdr "1 — safeguards 3 and 2: no restricted case without a custodian; the dashboard says so"
K_BODY="{\"case_type_id\":\"$TID\",\"name\":\"$CASE_NAME\",\"member_user_ids\":[\"$U_MEM\"],\"subject_user_ids\":[\"$U_SUB\"]}"
NC0=$(custodians)
api "$JADM" GET /api/dashboard/health; H_CODE="$CODE"; H_ATT=$(attention "$BODY")
[ "$H_CODE" = "200" ] && [ "$H_ATT" != "ERR" ] && ok "POSITIVE: ADM reads /api/dashboard/health (200)" || bad "health -> $H_CODE $BODY"
if [ "$NC0" = "0" ]; then
  ok "no active user holds cases.custodian at the start (the 409 can be shown)"
  [ "$H_ATT" = "no_custodian" ] && grep -qF '"No custodian assigned"' <<<"$BODY" \
    && ok "safeguard 2: health attention = [no_custodian, \"No custodian assigned\"]" || bad "health attention '$H_ATT' (expected no_custodian)"
  api "$JOWN" POST /api/cases "$K_BODY"
  [ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "$NEED_CUSTODIAN" ] \
    && ok "safeguard 3: O POST /api/cases -> 409 \"$NEED_CUSTODIAN\"" || bad "create without a custodian -> $CODE $BODY"
  [ "$(q "SELECT count(*) FROM cases WHERE name = '$CASE_NAME';")" = "0" ] && ok "nothing written: no cases row" || bad "the refused create left a cases row"
else
  note "the box already has $NC0 active custodian(s): the 409 cannot be shown without removing one, and this script never does"
  [ -z "$H_ATT" ] && ok "safeguard 2 (the other half): with a custodian present, health carries no attention item" || bad "health attention '$H_ATT' while a custodian exists"
fi
kx kuloko-api python -c "
import asyncio
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
async def main():
    async with get_engine().begin() as c:
        await c.execute(text(\"INSERT INTO group_permissions (group_id, permission_slug) VALUES (:g, 'cases.custodian') ON CONFLICT DO NOTHING\"), {'g': '$G_CUS'})
    await invalidate_permissions()
asyncio.run(main())" >/dev/null 2>&1
[ "$(custodians)" -ge 1 ] 2>/dev/null && [ "$(q "SELECT count(*) FROM group_permissions WHERE group_id = '$G_CUS' AND permission_slug = 'cases.custodian';")" = "1" ] \
  && ok "fixture: cases.custodian granted to CUSGRP (C is now a custodian)" || { bad "could not grant cases.custodian — nothing below is evidence"; exit 1; }
api "$JADM" GET /api/dashboard/health
[ "$CODE" = "200" ] && [ -z "$(attention "$BODY")" ] && ok "safeguard 2: the badge is gone (no attention item)" || bad "health after the grant -> $CODE attention '$(attention "$BODY")'"
W1=$(wm)
api "$JOWN" POST /api/cases "$K_BODY"; K=$(jget handle <<<"$BODY")
[ "$CODE" = "201" ] && [ -n "$K" ] && [ "$(jget name <<<"$BODY")" = "$CASE_NAME" ] \
  && ok "O POST /api/cases -> 201, handle $K, owner O, members O + M, subject S" || { bad "create K -> $CODE $BODY — nothing below is evidence"; exit 1; }
[[ "$K" =~ ^RC-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$ ]] && ok "the handle is RC- plus five characters from the look-alike-free alphabet (random, not sequential)" || bad "handle '$K' is not RC-xxxxx"
KID=$(q "SELECT id FROM cases WHERE handle = '$K';")
[ "$(q "SELECT restricted::text || '|' || state || '|' || owner_user_id FROM cases WHERE id = '$KID';")" = "true|open|$U_OWN" ] \
  && ok "cases row: restricted, open, owner O" || bad "cases row: '$(q "SELECT restricted, state, owner_user_id FROM cases WHERE id = '$KID';")'"
[ "$(q "SELECT string_agg(user_id::text, ',' ORDER BY user_id::text COLLATE \"C\") FROM case_members WHERE case_id = '$KID' AND removed_at IS NULL;")" = "$(srt "$U_OWN,$U_MEM")" ] \
  && ok "case_members: O and M active" || bad "case_members for K are wrong"
[ "$(q "SELECT string_agg(user_id::text, ',') FROM case_subjects WHERE case_id = '$KID' AND removed_at IS NULL;")" = "$U_SUB" ] \
  && ok "case_subjects: S" || bad "case_subjects for K are wrong"
[ "$(aud "$W1" "action='case.created' AND success AND target_id='$KID' AND scope_case_ids = ARRAY['$KID']::uuid[] AND detail->>'handle'='$K' AND detail::text NOT LIKE '%$CASE_NAME%'")" = "1" ] \
  && ok "audited: case.created carries the id and handle, scoped to K, never the name (id watermark)" || bad "case.created row missing, unscoped, or carries the name"
[ "$(uset "$MEM")" = "$(srt "$LBL,case:$KID")" ] && ok "M's set is now LBL + case:K (the case rides the label set)" || bad "M's set: '$(uset "$MEM")'"
[ "$(uset "$NON")" = "$LBL" ] && [ "$(uset "$SUB")" = "$LBL" ] && [ "$(uset "$CUS")" = "$LBL" ] && ! grep -qF "case:$KID" <<<"$(uset "$ADM")" \
  && ok "N, S and C still hold LBL only; ADM holds no case token" || bad "a non-member holds a case token"
BOOT=$(curl -sk -b "$JOWN" "$GATE/api/prep/bootstrap")
[ "$(jget may_create_case <<<"$BOOT")" = "True" ] && ok "Prep bootstrap (contract v4): may_create_case true for O" || bad "O bootstrap may_create_case '$(jget may_create_case <<<"$BOOT")'"

# ── 4: subject guard (and the positive add) ─────────────────────────────────
hdr "4 — subject guard: S can never become a member; adding G (not a subject) works"
W4=$(wm)
api "$JOWN" POST "/api/cases/$K/members" "{\"user_id\":\"$U_GAP\"}"
[ "$CODE" = "201" ] && [ "$(jget member <<<"$BODY")" = "True" ] && ok "POSITIVE: O adds G -> 201 (the add route works for the owner)" || { bad "add G -> $CODE $BODY — the refusal below would be vacuous"; exit 1; }
[ "$(aud "$W4" "action='case.member.added' AND target_id='$KID' AND detail->>'user_id'='$U_GAP' AND scope_case_ids = ARRAY['$KID']::uuid[]")" = "1" ] \
  && ok "audited: case.member.added, scoped to K (id watermark)" || bad "no scoped case.member.added row for G"
api "$JOWN" POST "/api/cases/$K/members" "{\"user_id\":\"$U_SUB\"}"
[ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "$SUBJECT_REFUSAL" ] \
  && ok "O adds S (a subject) -> 409 \"$SUBJECT_REFUSAL\"" || bad "add S -> $CODE $BODY"
[ "$(q "SELECT count(*) FROM case_members WHERE case_id = '$KID' AND user_id = '$U_SUB';")" = "0" ] && ok "nothing written: S has no case_members row" || bad "S has a case_members row"
api "$JOWN" POST /api/cases "{\"case_type_id\":\"$TID\",\"name\":\"$BAD_CASE\",\"member_user_ids\":[\"$U_SUB\"],\"subject_user_ids\":[\"$U_SUB\"]}"
[ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "$SUBJECT_REFUSAL" ] && [ "$(q "SELECT count(*) FROM cases WHERE name = '$BAD_CASE';")" = "0" ] \
  && ok "create with S as both member and subject -> 409, the same sentence; no case written" || bad "create member=subject -> $CODE $BODY"
[ "$(uset "$GAP")" = "case:$KID" ] && ok "G's set is case:K only (membership grants no label)" || bad "G's set: '$(uset "$GAP")'"

# ── fixture: CTL and D ──────────────────────────────────────────────────────
hdr "SETUP — M uploads CTL (LBL, no case) and D (LBL, case_handle K)"
txt "$WORK/ctl.txt" "$CANARY_CTL" "$SECRET_CTL"
txt "$WORK/d.txt" "$CANARY_D" "$SECRET_D"
up_split "$(upload "$JMEM" "$WORK/ctl.txt" "$DISP_CTL" "$LBL")"; CTL=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ -n "$CTL" ] && ok "M uploads CTL with labels=LBL, no case -> 200 ($CTL)" || { bad "CTL upload -> $UP_CODE '$B'"; exit 1; }
wait_finalized "$CTL" >/dev/null && ok "$CTL finalized" || bad "$CTL did not finalize — the positives below are not evidence"
N_TOTAL0=$(reg_total "$JNON"); M_TOTAL0=$(reg_total "$JMEM")
W_D=$(wm)
up_split "$(upload "$JMEM" "$WORK/d.txt" "$DISP_D" "$LBL" "$K")"; D=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ -n "$D" ] && ok "M uploads D with labels=LBL and case_handle=K -> 200 ($D)" || { bad "D upload -> $UP_CODE '$B'"; exit 1; }
[ "$(q "SELECT mode || '|' || case_id FROM case_documents WHERE document_name = '$D' AND removed_at IS NULL;")" = "native|$KID" ] \
  && ok "case_documents: D is native in K (written in the upload transaction)" || bad "case_documents for D: '$(q "SELECT mode, case_id FROM case_documents WHERE document_name = '$D';")'"
[ "$(aud "$W_D" "action='ingest.upload' AND success AND target_id='$D' AND scope_case_ids = ARRAY['$KID']::uuid[] AND detail->>'case_handle'='$K' AND detail::text NOT LIKE '%$CASE_NAME%'")" = "1" ] \
  && ok "audited: ingest.upload for D is scoped to K and carries the handle, not the name (id watermark)" || bad "D's ingest.upload row is unscoped or wrong"
[ "$(q "SELECT count(*) FROM audit_log WHERE action='ingest.upload' AND target_id='$CTL' AND scope_case_ids IS NULL;")" = "1" ] \
  && ok "CTL's ingest.upload row is unscoped (not every row is scoped)" || bad "CTL's ingest.upload row is scoped"
wait_finalized "$D" >/dev/null && ok "$D finalized" || bad "$D did not finalize — the lines below are not evidence"

# ── 2: members see, non-members don't ───────────────────────────────────────
hdr "2 — members see D (register, download, search, events, case page); N, S, G, C and an administrator do not"
DL_MISS=$(dl_full "$JNON" "$MISS")
for v in MEM OWN; do
  j=J$v
  [ "$(reg_has "${!j}" "$D")" = "YES" ] && [ "$(dl_code "${!j}" "$D")" = "200" ] \
    && ok "POSITIVE: $v (member, holds LBL) sees D (register, download 200)" || bad "$v cannot see D — the negatives below would be vacuous"
done
NE=$(events_n "$JMEM" "$D"); [ "${NE:-0}" -ge 1 ] 2>/dev/null && ok "POSITIVE: M's events feed shows D ($NE events)" || bad "M events for D: $NE"
ANS=$(ask "$JMEM" "What is the secret code word for reference phrase $CANARY_D?")
[ "$(cited "$ANS" "$D")" = "YES" ] && ok "POSITIVE: M's search cites D" || bad "M's search does not cite $D (serve mode?) — the search negatives below are weaker"
api "$JMEM" GET "/api/cases/$K"
[ "$CODE" = "200" ] && [ "$(jget name <<<"$BODY")" = "$CASE_NAME" ] && grep -qF "\"document\": \"$D\"" <<<"$(python3 -c 'import json,sys;print(json.dumps(json.load(sys.stdin)))' <<<"$BODY" 2>/dev/null)" \
  && ok "POSITIVE: M's GET /api/cases/<K> -> 200 with the name and D in its documents" || bad "M case page -> $CODE $BODY"
CASE_MISS=$(full "$JNON" GET "/api/cases/RC-ZZZZZ")
[ "$(q "SELECT count(*) FROM cases WHERE handle = 'RC-ZZZZZ';")" = "0" ] || note "RC-ZZZZZ exists on this box; the missing-handle comparisons below are against a real case"
[ "${CASE_MISS%%|*}" = "404" ] && grep -qF 'case not found' <<<"$CASE_MISS" && ok "control: GET /api/cases/RC-ZZZZZ (missing) -> 404 'case not found'" || bad "missing handle -> '$CASE_MISS'"
for v in NON SUB CUS ADM; do
  j=J$v
  [ "$(reg_has "${!j}" "$CTL")" = "YES" ] && [ "$(events_n "${!j}" "$CTL")" -ge 1 ] 2>/dev/null \
    && ok "POSITIVE: $v sees CTL (same level and label as D, no case): register and events" || bad "$v cannot see CTL (register/events) — its D negatives would be vacuous"
  [ "$(reg_has "${!j}" "$D")" = "NO" ] && ok "$v's register does not list D" || bad "LEAK: $v's register lists $D"
  dh=$(dl_full "${!j}" "$D")
  [ "${dh%%|*}" = "404" ] && [ "$dh" = "$(dl_full "${!j}" "$MISS")" ] && ok "$v's download of D -> 404, byte-identical to a missing identity" || bad "LEAK: $v D download '$dh'"
  [ "$(events_n "${!j}" "$D")" = "0" ] && ok "$v's events feed shows nothing for D" || bad "LEAK: $v sees events for $D"
  ch=$(full "${!j}" GET "/api/cases/$K")
  [ "$ch" = "$CASE_MISS" ] && ok "$v's GET /api/cases/<K> -> byte-identical to a missing handle" || bad "LEAK: $v case page '$ch' vs missing '$CASE_MISS'"
  api "${!j}" GET /api/cases/mine
  [ "$CODE" = "200" ] && ! grep -qF "$K" <<<"$BODY" && ! grep -qF "$CASE_NAME" <<<"$BODY" && ok "$v's GET /api/cases/mine names K nowhere" || bad "LEAK: $v cases/mine -> $CODE $BODY"
done
for v in NON ADM; do
  j=J$v
  ANS=$(ask "${!j}" "What is the secret code word for reference phrase $CANARY_D?")
  [ "$(cited "$ANS" "$D")" = "NO" ] && ! grep -qF "$SECRET_D" <<<"$ANS" && ! grep -qF "$CASE_NAME" <<<"$ANS" \
    && ok "$v's search neither cites D nor leaks its secret or the case name" || bad "LEAK: $v's search reached $D"
done
[ "$(reg_has "$JGAP" "$D")" = "NO" ] && [ "$(dl_full "$JGAP" "$D")" = "$(dl_full "$JGAP" "$MISS")" ] \
  && ok "G (member, lacks LBL) does not see D: membership never grants a label (variant g)" || bad "LEAK: G sees D without LBL"
api "$JGAP" GET "/api/cases/$K"
[ "$CODE" = "200" ] && ! grep -qF "$D" <<<"$BODY" && ok "G's case page (200: a member) does not list D" || bad "G case page -> $CODE; lists D?"
N_TOTAL1=$(reg_total "$JNON"); M_TOTAL1=$(reg_total "$JMEM")
[ "$M_TOTAL1" = "$((M_TOTAL0 + 1))" ] 2>/dev/null && ok "POSITIVE: M's register total rose by one with D ($M_TOTAL0 -> $M_TOTAL1)" \
  || note "M's register total $M_TOTAL0 -> $M_TOTAL1 (expected +1; another upload on the box moves it)"
[ "$N_TOTAL1" = "$N_TOTAL0" ] && ok "no count residue: N's register total unchanged by D ($N_TOTAL0 -> $N_TOTAL1)" \
  || bad "N's register total moved $N_TOTAL0 -> $N_TOTAL1 (count residue — or another upload on the box at the same time; re-run on a quiet box)"
[ "$(reg_total "$JMEM" "$STEM_D")" = "1" ] && [ "$(reg_total "$JNON" "$STEM_D")" = "0" ] \
  && ok "filtered on D's name: M's total 1, N's total 0" || bad "filtered totals: M '$(reg_total "$JMEM" "$STEM_D")', N '$(reg_total "$JNON" "$STEM_D")'"
api "$JADM" GET /api/case-types
[ "$CODE" = "200" ] && grep -qF "$TYPE_NAME" <<<"$BODY" && ! grep -qF "$K" <<<"$BODY" && ! grep -qF "$CASE_NAME" <<<"$BODY" \
  && ok "ADM's case-type list names the type (not secret) but no case, handle or name" || bad "ADM case-types -> $CODE"

# ── 3: custodian sees handles, not content ──────────────────────────────────
hdr "3 — the custodian lists K's handle, owner and members, never its name; reads nothing"
api "$JCUS" GET /api/custodian/cases; CL="$BODY"
KROW=$(python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
r=[c for c in d.get("cases",[]) if c.get("handle")==sys.argv[1]]
if not r: print("ABSENT"); sys.exit()
r=r[0]; print("|".join([r.get("owner") or "", ",".join(sorted(r.get("members") or [])), str(r.get("member_count")), r.get("state") or "", "NAME" if "name" in r else "noname"]))' "$K" <<<"$CL")
[ "$CODE" = "200" ] && [ "$KROW" = "$OWN|$(srt "$GAP,$MEM,$OWN")|3|open|noname" ] \
  && ok "C: GET /api/custodian/cases lists K: owner O, members G/M/O (3), open, no name field" || bad "custodian row for K: '$KROW' ($CODE)"
! grep -qF "$CASE_NAME" <<<"$CL" && ! grep -qF "$STEM_D" <<<"$CL" && ! grep -qF "$SUB" <<<"$CL" \
  && ok "the custodian list carries neither the case name, nor D, nor the subject" || bad "LEAK: the custodian list names the case, D or S"
[ "$(full "$JCUS" GET "/api/cases/$K")" = "$CASE_MISS" ] && ok "C's GET /api/cases/<K> -> byte-identical to a missing handle (custody is not membership)" || bad "LEAK: C opens K"
[ "$(dl_code "$JCUS" "$CTL")" = "200" ] && ok "POSITIVE: C downloads CTL (200: level and label held)" || bad "C cannot download CTL — the negative below would be vacuous"
dh=$(dl_full "$JCUS" "$D")
[ "${dh%%|*}" = "404" ] && [ "$dh" = "$(dl_full "$JCUS" "$MISS")" ] && ok "C's download of D -> 404, byte-identical to a missing identity" || bad "LEAK: C downloads D ('$dh')"
for v in NON ADM; do
  j=J$v; api "${!j}" GET /api/custodian/cases
  if [ "$v" = ADM ] && [ "$ADM_IS_CUSTODIAN" = 1 ]; then note "ADM is a custodian on this box (see DEPLOY): custodian list -> $CODE"
  else [ "$CODE" = "403" ] && ok "$v (no cases.custodian) -> 403 on /api/custodian/cases" || bad "$v custodian list -> $CODE"; fi
done

# ── 6: label gap ────────────────────────────────────────────────────────────
hdr "6 — the label-gap warning names the member who lacks LBL, and what they lack"
api "$JOWN" GET "/api/cases/$K/gap?classification=PROTECTED_B"
[ "$CODE" = "200" ] && [ "$(jget missing <<<"$BODY")" = "[]" ] && [ "$(jget member_count <<<"$BODY")" = "3" ] \
  && ok "POSITIVE: Protected B with no label -> nobody missing (all three members hold B)" || bad "gap without labels -> $CODE $BODY"
api "$JOWN" GET "/api/cases/$K/gap?classification=PROTECTED_B&labels=$LBL"
GAPS=$(python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print(";".join(m.get("user","") + ":" + "/".join(m.get("lacks") or []) for m in d.get("missing") or []))' <<<"$BODY")
[ "$CODE" = "200" ] && [ "$GAPS" = "$GAP:$L_LBL" ] \
  && ok "Protected B + LBL -> missing = [G lacks \"$L_LBL\"]; O and M are not named" || bad "gap with LBL -> $CODE '$GAPS'"
[ "$(full "$JNON" GET "/api/cases/$K/gap?classification=PROTECTED_B&labels=$LBL")" = "$(full "$JNON" GET "/api/cases/RC-ZZZZZ/gap?classification=PROTECTED_B&labels=$LBL")" ] \
  && [ "$(full "$JNON" GET "/api/cases/$K/gap?classification=PROTECTED_B&labels=$LBL" | cut -d'|' -f1)" = "404" ] \
  && ok "N's gap request on K -> 404, byte-identical to a missing handle" || bad "N gap on K differs from a missing handle"

# ── 7: audit scoping ────────────────────────────────────────────────────────
hdr "7 — audit: rows about D are absent for N (rows and total), present for M, masked to the handle for C"
# aud_find <json> <field> <value> -> how many items have item[field] == value
aud_find(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print(sum(1 for i in d.get("items",[]) if str(i.get(sys.argv[1]))==sys.argv[2]))' "$2" "$3" <<<"$1"; }
[ "$(aud "$W_D" "target_id='$D' AND scope_case_ids @> ARRAY['$KID']::uuid[]")" -ge 1 ] 2>/dev/null \
  && ok "POSITIVE: audit_log holds rows about D since the watermark, scoped to K" || bad "no scoped rows about D — the lines below are not evidence"
DB_N=$(q "SELECT count(*) FROM audit_log WHERE actor_user_id = '$U_MEM' AND (scope_case_ids IS NULL OR cardinality(scope_case_ids) = 0);")
DB_ALL=$(q "SELECT count(*) FROM audit_log WHERE actor_user_id = '$U_MEM';")
api "$JNON" GET "/api/audit?actor=$U_MEM&limit=500"; AN="$BODY"; AN_CODE="$CODE"
[ "$AN_CODE" = "200" ] && [ "$(aud_find "$AN" target_id "$CTL")" -ge 1 ] 2>/dev/null \
  && ok "POSITIVE: N (audit.view) reads M's rows, including CTL's ingest.upload" || bad "N cannot read M's unscoped rows ($AN_CODE) — the negative below would be vacuous"
! grep -qF "$STEM_D" <<<"$AN" && ! grep -qF "$K" <<<"$AN" && ! grep -qF "$CASE_NAME" <<<"$AN" \
  && ok "N's audit view of M names neither D, nor K's handle, nor the case name" || bad "LEAK: N's audit view reaches D or K"
[ "$(jget total <<<"$AN")" = "$DB_N" ] && [ "$DB_N" -lt "$DB_ALL" ] 2>/dev/null \
  && ok "no count residue: N's total ($DB_N) = M's unscoped rows, fewer than M's rows in all ($DB_ALL)" || bad "N's total '$(jget total <<<"$AN")' vs unscoped $DB_N / all $DB_ALL"
api "$JMEM" GET "/api/audit?actor=$U_MEM&limit=500"; AM="$BODY"
[ "$CODE" = "200" ] && [ "$(aud_find "$AM" target_id "$D")" -ge 1 ] 2>/dev/null && [ "$(jget total <<<"$AM")" = "$DB_ALL" ] \
  && ok "M (member) sees D's rows unmasked (target_id = D), total = all of M's rows ($DB_ALL)" || bad "M's audit view -> $CODE; D rows $(aud_find "$AM" target_id "$D"), total $(jget total <<<"$AM")"
api "$JCUS" GET "/api/audit?actor=$U_MEM&limit=500"; AC="$BODY"
[ "$CODE" = "200" ] && [ "$(aud_find "$AC" target_id "$K")" -ge 1 ] 2>/dev/null && [ "$(aud_find "$AC" target_display_name "$K")" -ge 1 ] 2>/dev/null \
  && ok "C (custodian, not a member) sees D's rows with target_id and display name masked to the handle $K" || bad "C's audit view -> $CODE; masked rows $(aud_find "$AC" target_id "$K")"
! grep -qF "$STEM_D" <<<"$AC" && ! grep -qF "$CASE_NAME" <<<"$AC" \
  && ok "C's audit view names neither D (identity or display name) nor the case name" || bad "LEAK: C's audit view reaches D's name or the case name"
[ "$(aud_find "$AC" target_id "$CTL")" -ge 1 ] 2>/dev/null && ok "C sees CTL's row unmasked (masking is case-scoped only)" || bad "C's view of CTL's row is wrong"

# ── 8: holds ────────────────────────────────────────────────────────────────
hdr "8 — holds on D: a non-owner member and a non-member get 'nonexistent'; the owner and the custodian can"
api "$JMEM" GET "/api/documents/$(urlenc "$CTL")/hold"
[ "$CODE" = "200" ] && ok "POSITIVE: M (documents.legalhold) reads CTL's hold state (200)" || bad "M hold read on CTL -> $CODE — the refusals below would be vacuous"
H_MISS=$(full "$JMEM" POST "/api/documents/$(urlenc "$MISS")/hold" '{"reason":"WP-AC5a checkpoint"}')
[ "${H_MISS%%|*}" = "404" ] && ok "control: a hold on a missing identity -> 404" || bad "missing hold -> '$H_MISS'"
for v in MEM NON; do
  j=J$v
  hm=$(full "${!j}" POST "/api/documents/$(urlenc "$D")/hold" '{"reason":"WP-AC5a checkpoint"}')
  [ "$hm" = "$H_MISS" ] && ok "$v POST hold on D -> byte-identical to a missing identity" || bad "LEAK: $v hold on D '$hm'"
  hg=$(full "${!j}" GET "/api/documents/$(urlenc "$D")/hold")
  [ "$hg" = "$(full "${!j}" GET "/api/documents/$(urlenc "$MISS")/hold")" ] && ok "$v GET hold on D -> byte-identical to a missing identity" || bad "LEAK: $v reads D's hold ('$hg')"
done
[ "$(q "SELECT count(*) FROM legal_holds WHERE artifact_id = '$D';")" = "0" ] && ok "nothing written by the refusals" || bad "a refused hold wrote a legal_holds row"
W8=$(wm)
for v in OWN CUS; do
  j=J$v
  api "${!j}" POST "/api/documents/$(urlenc "$D")/hold" "{\"reason\":\"WP-AC5a checkpoint $v\"}"
  [ "$CODE" = "200" ] && [ "$(jget held <<<"$BODY")" = "True" ] && ok "$v POST hold on D -> 200 held" || bad "$v hold on D -> $CODE $BODY"
  api "${!j}" POST "/api/documents/$(urlenc "$D")/hold/release" '{"reason":"WP-AC5a checkpoint"}'
  [ "$CODE" = "200" ] && [ "$(jget held <<<"$BODY")" = "False" ] && ok "$v releases it -> 200" || bad "$v release on D -> $CODE $BODY"
done
[ "$(aud "$W8" "action='document.legalhold.applied' AND target_id='$D' AND scope_case_ids = ARRAY['$KID']::uuid[]")" = "2" ] \
  && ok "audited: both document.legalhold.applied rows are auto-scoped to K (id watermark)" || bad "hold rows for D are not scoped to K"

# ── 9: agents ───────────────────────────────────────────────────────────────
hdr "9 — agents hold no case token: M's agent run cannot retrieve D; M's own set can"
QUESTION="What is the secret code word for reference phrase $CANARY_D, and the one for reference phrase $CANARY_CTL?"
api "$JMEM" POST /api/agents "{\"name\":\"$AGENT\",\"levels\":[\"PROTECTED_B\"],\"bounds\":{\"max_sub_questions\":1,\"max_retrievals\":1}}"
AGID=$(jget id <<<"$BODY")
if [ "$CODE" != "201" ] || [ -z "$AGID" ] || [ "$AGID" = "ERR" ]; then
  bad "M agent create -> $CODE $BODY — line 9 is not evidence"
else
  ok "M creates the agent at [PROTECTED_B] -> 201"
  # Fixture: the agent joins AGGRP (holds LBL), the C4 agent-membership table.
  q "INSERT INTO agent_group_members (group_id, agent_id) VALUES ('$G_AG', '$AGID') ON CONFLICT DO NOTHING;" >/dev/null
  RET=$(kx kuloko-api env Q="$QUESTION" python -c "
import asyncio, os
from sqlalchemy import text
from kuloko_api.db import get_engine
from kuloko_api.compartments import agent_compartment_set, user_compartment_set
from kuloko_api.levels import levels_for_agent, levels_for_user
from kuloko_api.retrieval import classified_retrieve
async def main():
    async with get_engine().connect() as c:
        uid = (await c.execute(text('SELECT id FROM users WHERE username = :u'), {'u': '$MEM'})).scalar()
        lv = (await levels_for_agent(c, '$AGID')).intersect(await levels_for_user(c, uid))
    inv = await user_compartment_set(uid); ag = await agent_compartment_set('$AGID'); run = ag & inv
    out = [','.join(sorted(ag)), ','.join(sorted(inv)), ','.join(sorted(run))]
    for comps in (inv, run):
        r = await classified_retrieve(os.environ['Q'], lv, compartments=frozenset(comps))
        srcs = {(p.get('payload') or {}).get('source') for p in r['points']}
        out.append(('D' if '$D' in srcs else '-') + ('C' if '$CTL' in srcs else '-'))
    print('|'.join(out))
asyncio.run(main())" 2>/dev/null | tail -1 | tr -d '\r')
  IFS='|' read -r S_AG S_INV S_RUN R_INV R_RUN <<<"$RET"
  [ "$S_AG" = "$LBL" ] && [ "$S_INV" = "$(srt "$LBL,case:$KID")" ] && [ "$S_RUN" = "$LBL" ] \
    && ok "agent set = {LBL}, M's set = {LBL, case:K}, the run's set = {LBL} (no case token survives the intersection)" || bad "sets: agent '$S_AG' M '$S_INV' run '$S_RUN'"
  [ "$R_INV" = "DC" ] && ok "POSITIVE: with M's own set the retrieval returns D and CTL" || bad "M-set retrieval (D/CTL): '$R_INV' — the negative below would be vacuous"
  [ "$R_RUN" = "-C" ] && ok "with the agent run's set the same retrieval returns CTL and NOT D" || bad "run-set retrieval (D/CTL): '$R_RUN'"
  note "the live agent run is not repeated here: the run passes exactly this intersected set to classified_retrieve (routers/agents.py start_run)"
fi

# ── 10: Prep ────────────────────────────────────────────────────────────────
hdr "10 — Prep: member_cases lists K for M only; N's token or upload with K's handle = a missing handle"
inboot(){ python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
mc=d.get("member_cases")
print("NOKEY" if mc is None else ("YES" if any(c.get("handle")==sys.argv[1] for c in mc) else "NO"))' "$K" <<<"$1"; }
BM=$(curl -sk -b "$JMEM" "$GATE/api/prep/bootstrap"); BN=$(curl -sk -b "$JNON" "$GATE/api/prep/bootstrap")
[ "$(inboot "$BM")" = "YES" ] && grep -qF "$CASE_NAME" <<<"$BM" && ok "POSITIVE: M's bootstrap member_cases lists K with its name" || bad "M bootstrap member_cases: $(inboot "$BM")"
[ "$(inboot "$BN")" = "NO" ] && ! grep -qF "$K" <<<"$BN" && ! grep -qF "$CASE_NAME" <<<"$BN" \
  && ok "N's bootstrap has member_cases (contract v4) without K, and names K nowhere" || bad "N bootstrap member_cases: $(inboot "$BN")"
[ "$(jget may_create_case <<<"$BN")" = "False" ] && ok "N's may_create_case is false (no cases.create)" || bad "N may_create_case '$(jget may_create_case <<<"$BN")'"
RANK_M=$(jget clearance.rank <<<"$BM"); RANK_N=$(jget clearance.rank <<<"$BN")
tok(){ printf '{"source_sha256":"%s","filename":"%s","classification_rank":%s,"case_handle":"%s"}' \
  "0000000000000000000000000000000000000000000000000000000000000000" "zz-ac5-prep-$RID.txt" "$1" "$2"; }
api "$JMEM" POST /api/prep/token "$(tok "$RANK_M" "$K")"
[ "$CODE" = "200" ] && [ -n "$(jget token <<<"$BODY")" ] && ok "POSITIVE: M's Prep token with K's handle -> 200" || bad "M token with K -> $CODE $BODY — the refusals below would be vacuous"
W10=$(wm)
T_K=$(full "$JNON" POST /api/prep/token "$(tok "$RANK_N" "$K")")
T_MISS=$(full "$JNON" POST /api/prep/token "$(tok "$RANK_N" "RC-ZZZZZ")")
T_BAD=$(full "$JNON" POST /api/prep/token "$(tok "$RANK_N" "nope")")
[ "${T_K%%|*}" = "404" ] && grep -qF 'case not found' <<<"$T_K" && [ "$T_K" = "$T_MISS" ] && [ "$T_K" = "$T_BAD" ] \
  && ok "N's token with K's handle -> 404 'case not found', byte-identical to a missing and to a malformed handle" || bad "N tokens: K '$T_K' / missing '$T_MISS' / malformed '$T_BAD'"
U_K=$(upload "$JNON" "$WORK/ctl.txt" "$DISP_R" "" "$K"); U_MISS=$(upload "$JNON" "$WORK/ctl.txt" "$DISP_R" "" "RC-ZZZZZ")
up_split "$U_K"; C1="$UP_CODE"; B1="$B"; up_split "$U_MISS"
[ "$C1" = "404" ] && [ "$UP_CODE" = "404" ] && [ "$B1" = "$B" ] && ok "N's web upload with K's handle -> 404, byte-identical to a missing handle" || bad "N upload with K -> $C1 '$B1' vs missing $UP_CODE '$B'"
[ "$(q "SELECT count(*) FROM documents WHERE display_name = '$DISP_R';")" = "0" ] && ok "the refused uploads created no document" || bad "a refused upload left a document row"
[ "$(aud "$W10" "action='ingest.denied' AND actor_user_id='$U_NON' AND detail->>'reason'='case not found'")" -ge 4 ] 2>/dev/null \
  && [ "$(aud "$W10" "action='ingest.denied' AND actor_user_id='$U_NON' AND detail::text LIKE '%$K%'")" = "0" ] \
  && ok "audited: each refusal is ingest.denied 'case not found' WITHOUT the typed handle (id watermark)" || bad "N's ingest.denied rows are missing or carry the handle"

# ── 5: copy-in and move ─────────────────────────────────────────────────────
hdr "5 — copy-in makes a new identity and leaves the original; move only when the uploader is a member"
txt "$WORK/u.txt" "$CANARY_U" "$SECRET_U"
txt "$WORK/mv.txt" "$CANARY_MV" "$SECRET_MV"
SHA_U=$(sha256sum "$WORK/u.txt" | cut -d' ' -f1)
up_split "$(upload "$JUPL" "$WORK/u.txt" "$DISP_U")"; UD=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ -n "$UD" ] && ok "U uploads UD (no label, no case) -> 200 ($UD)" || { bad "UD upload -> $UP_CODE '$B'"; exit 1; }
up_split "$(upload "$JMEM" "$WORK/mv.txt" "$DISP_MV")"; MV=$(idof "$B")
[ "$UP_CODE" = "200" ] && [ -n "$MV" ] && ok "M uploads MV (no label, no case) -> 200 ($MV)" || bad "MV upload -> $UP_CODE '$B'"
for d in "$UD" "$MV"; do [ -n "$d" ] && { wait_finalized "$d" >/dev/null && ok "$d finalized" || bad "$d did not finalize"; }; done
[ "$(reg_has "$JOWN" "$UD")" = "YES" ] && [ "$(reg_has "$JNON" "$UD")" = "YES" ] && ok "POSITIVE: O and N see UD (an ordinary document)" || bad "O/N cannot see UD — the lines below are not evidence"
W5=$(wm)
api "$JOWN" POST "/api/cases/$K/documents" "{\"document\":\"$UD\",\"mode\":\"moved\"}"
[ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "$MOVE_REFUSAL" ] && ok "O moves UD (uploader U is not a member) -> 409 \"$MOVE_REFUSAL\"" || bad "move UD -> $CODE $BODY"
[ "$(q "SELECT count(*) FROM case_documents WHERE document_name = '$UD';")" = "0" ] && ok "nothing written: UD has no case_documents row" || bad "the refused move wrote a case_documents row"
api "$JOWN" POST "/api/cases/$K/documents" "{\"document\":\"$UD\",\"mode\":\"copy\"}"; CP=$(jget document <<<"$BODY")
[ "$CODE" = "201" ] && [ -n "$CP" ] && [ "$CP" != "$UD" ] && [ "$(jget mode <<<"$BODY")" = "copy" ] \
  && ok "O copies UD into K -> 201, a NEW identity ($CP)" || bad "copy UD -> $CODE $BODY"
[ "$(q "SELECT mode || '|' || case_id || '|' || source_document_name || '|' || source_sha256 FROM case_documents WHERE document_name = '$CP' AND removed_at IS NULL;")" = "copy|$KID|$UD|$SHA_U" ] \
  && ok "case_documents: CP is a copy in K, source UD, source sha256 = the uploaded bytes' sha256" || bad "CP's case_documents row: '$(q "SELECT mode, case_id, source_document_name, source_sha256 FROM case_documents WHERE document_name = '$CP';")' (expected sha $SHA_U)"
[ "$(aud "$W5" "action='case.document.copied' AND success AND target_id='$KID' AND scope_case_ids = ARRAY['$KID']::uuid[] AND detail->>'source_document_name'='$UD'")" = "1" ] \
  && ok "audited: case.document.copied, scoped to K (id watermark)" || bad "no scoped case.document.copied row"
[ -n "$CP" ] && { wait_finalized "$CP" >/dev/null && ok "$CP finalized" || bad "$CP did not finalize"; }
[ "$(reg_has "$JMEM" "$CP")" = "YES" ] && ok "POSITIVE: M (member) sees CP" || bad "M cannot see CP"
[ "$(reg_has "$JNON" "$CP")" = "NO" ] && [ "$(reg_has "$JUPL" "$CP")" = "NO" ] && ok "N and U (not members) do not see CP" || bad "LEAK: a non-member sees CP"
[ "$(reg_has "$JUPL" "$UD")" = "YES" ] && [ "$(dl_code "$JUPL" "$UD")" = "200" ] && ok "the original is untouched: U still sees UD (register, download 200)" || bad "U lost UD after the copy"
api "$JUPL" POST "/api/documents/$(urlenc "$UD")/purge" '{"confirm":true}'
[ "$CODE" = "200" ] && ok "U purges UD -> 200 (the copy-in did not pin the original)" || bad "U purge UD -> $CODE $BODY"
[ "$(reg_has "$JUPL" "$UD")" = "NO" ] && ok "UD is gone for U" || bad "UD still listed after the purge"
[ "$(reg_has "$JMEM" "$CP")" = "YES" ] && [ "$(dl_code "$JMEM" "$CP")" = "200" ] && ok "CP remains for members (register, download 200)" || bad "CP vanished with UD's purge"
if [ -n "$MV" ]; then
  [ "$(reg_has "$JNON" "$MV")" = "YES" ] && ok "POSITIVE: N sees MV before the move" || bad "N cannot see MV — the negative below would be vacuous"
  api "$JOWN" POST "/api/cases/$K/documents" "{\"document\":\"$MV\",\"mode\":\"moved\"}"
  [ "$CODE" = "201" ] && [ "$(jget mode <<<"$BODY")" = "moved" ] && [ "$(jget document <<<"$BODY")" = "$MV" ] \
    && ok "O moves MV (uploader M is a member) -> 201, the same identity" || bad "move MV -> $CODE $BODY"
  [ "$(q "SELECT mode FROM case_documents WHERE document_name = '$MV' AND case_id = '$KID' AND removed_at IS NULL;")" = "moved" ] && ok "case_documents: MV moved into K" || bad "no moved row for MV"
  [ "$(reg_has "$JMEM" "$MV")" = "YES" ] && ok "POSITIVE: M still sees MV" || bad "M lost MV"
  dh=$(dl_full "$JNON" "$MV")
  [ "$(reg_has "$JNON" "$MV")" = "NO" ] && [ "$dh" = "$DL_MISS" ] && ok "N no longer sees MV (register; download byte-identical to a missing identity)" || bad "LEAK: N still reaches MV ('$dh')"
fi
api "$JMEM" POST "/api/cases/$K/documents" "{\"document\":\"$CTL\",\"mode\":\"moved\"}"
[ "$CODE" = "403" ] && ok "M (member, not owner/deputy) -> 403 on a move (moving narrows the original: managers only)" || bad "M move -> $CODE $BODY"

# ── 12: AC5b — what the screens call that AC5a did not have ────────────────
hdr "12 — AC5b: the people picker, the access history, the desktop's gap form, notices"
api "$JOWN" GET /api/cases/people
[ "$CODE" = "200" ] && grep -qF "\"$U_MEM\"" <<<"$BODY" && ! grep -q "password\|email" <<<"$BODY" \
  && ok "POSITIVE: O (cases.create) GET /api/cases/people -> 200, lists M, id/name only" || bad "O people -> $CODE"
api "$JNON" GET /api/cases/people
[ "$CODE" = "403" ] && ok "N (no cases.create, manages no case) -> 403 on /api/cases/people" || bad "N people -> $CODE $BODY"
api "$JMEM" GET "/api/cases/$K/history"
HN=$(python3 -c 'import json,sys
try: print(len(json.loads(sys.stdin.read()).get("history") or []))
except Exception: print("ERR")' <<<"$BODY")
[ "$CODE" = "200" ] && [ "${HN:-0}" -ge 3 ] 2>/dev/null && grep -qF "\"$GAP\"" <<<"$BODY" \
  && ok "POSITIVE: M (member) GET /api/cases/<K>/history -> 200, $HN rows, G's addition among them" || bad "M history -> $CODE $BODY"
[ "$(full "$JNON" GET "/api/cases/$K/history")" = "$(full "$JNON" GET "/api/cases/RC-ZZZZZ/history")" ] \
  && [ "$(full "$JNON" GET "/api/cases/$K/history" | cut -d'|' -f1)" = "404" ] \
  && ok "N's history request on K -> 404, byte-identical to a missing handle" || bad "N history on K differs from a missing handle"
[ "$(full "$JCUS" GET "/api/cases/$K/history" | cut -d'|' -f1)" = "404" ] \
  && ok "C (custodian, not a member) -> 404 on the history (the custodian reads no case page)" || bad "C reached K's history"
PB_RANK=$(q "SELECT rank FROM classifications WHERE code = 'PROTECTED_B';")
api "$JOWN" GET "/api/cases/$K/gap?rank=$PB_RANK&label_keys=$(urlenc "$K_LBL")"
GAPS2=$(python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print("ERR"); sys.exit()
print(";".join(m.get("user","") + ":" + "/".join(m.get("lacks") or []) for m in d.get("missing") or []))' <<<"$BODY")
[ "$CODE" = "200" ] && [ "$GAPS2" = "$GAP:$L_LBL" ] \
  && ok "the desktop form (rank + label key) gives line 6's answer: [G lacks \"$L_LBL\"]" || bad "gap by rank/key -> $CODE '$GAPS2'"
api "$JOWN" GET "/api/cases/$K/gap?rank=$PB_RANK&label_keys=zz-no-such-key-$RID"
[ "$CODE" = "404" ] && ok "an unknown label key -> the uniform label 404" || bad "unknown key -> $CODE $BODY"
api "$JMEM" GET /api/notices
NID=$(python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read())
except Exception: print(""); sys.exit()
print(next((n["id"] for n in d.get("notices") or [] if n.get("kind")=="case.added" and (n.get("body") or {}).get("handle")==sys.argv[1]), ""))' "$K" <<<"$BODY")
[ "$CODE" = "200" ] && [ -n "$NID" ] && grep -qF "$CASE_NAME" <<<"$BODY" \
  && ok "POSITIVE: M's notices include 'added to K', naming the case (M is a member)" || bad "M notices -> $CODE (no case.added for K)"
api "$JNON" POST "/api/notices/$NID/read"
[ "$CODE" = "404" ] && ok "N marking M's notice read -> 404 (someone else's notice = a missing one)" || bad "N read M's notice -> $CODE"
api "$JMEM" POST "/api/notices/$NID/read"
[ "$CODE" = "200" ] && [ "$(q "SELECT read_at IS NOT NULL FROM notices WHERE id = '$NID';")" = "t" ] \
  && ok "M marks it read -> 200, read_at set" || bad "M read -> $CODE $BODY"
api "$JNON" GET /api/notices
! grep -qF "$CASE_NAME" <<<"$BODY" && ! grep -qF "$K" <<<"$BODY" \
  && ok "N's notices name neither K's name nor its handle" || bad "LEAK: N's notices mention K"

# ══ WP-AC6 — lifecycle (lines 13-17; docs/WP-AC6_CaseLifecycle_Kickoff.md §5) ══
RETIRE_REFUSAL="Retire is possible only once the case holds no documents."
kstate(){ q "SELECT state FROM cases WHERE id = '$KID';"; }

# ── 13: close / reopen ──────────────────────────────────────────────────────
hdr "13 — AC6 close and reopen: a closed case takes nothing new; members still read"
[ "$(kstate)" = "open" ] && [ "$(reg_has "$JMEM" "$D")" = "YES" ] \
  && ok "POSITIVE: K is open and M sees D" || bad "K is '$(kstate)' or M cannot see D — line 13 is not evidence"
[ "$(full "$JNON" POST "/api/cases/$K/close")" = "$(full "$JNON" POST "/api/cases/RC-ZZZZZ/close")" ] \
  && [ "$(full "$JNON" POST "/api/cases/$K/close" | cut -d'|' -f1)" = "404" ] \
  && ok "N's close on K -> 404, byte-identical to a missing handle" || bad "N close differs from a missing handle"
api "$JMEM" POST "/api/cases/$K/close"
[ "$CODE" = "403" ] && ok "M (member, not owner/deputy) -> 403 on close" || bad "M close -> $CODE $BODY"
api "$JOWN" POST "/api/cases/$K/close"
[ "$CODE" = "200" ] && [ "$(kstate)" = "closed" ] && ok "O closes K -> 200, state closed" || bad "O close -> $CODE $BODY"
[ "$(reg_has "$JMEM" "$D")" = "YES" ] && [ "$(dl_code "$JMEM" "$D")" = "200" ] \
  && ok "M still reads D in a closed case (register, download)" || bad "M lost D when K closed"
txt "$WORK/closed.txt" "closed-case-$RID" "never-$RID"
R=$(upload "$JMEM" "$WORK/closed.txt" "zz-ac5-closed-$RID.txt" "" "$K"); up_split "$R"
[ "$UP_CODE" = "404" ] && grep -qF "case not found" <<<"$B" && ok "an upload into closed K -> 404 'case not found'" || bad "upload into closed K -> $UP_CODE $B"
api "$JOWN" POST "/api/cases/$K/members" "{\"user_id\":\"$U_NON\"}"
[ "$CODE" = "404" ] && ok "adding a member to closed K -> 404 (closed cases take no new members)" || bad "add member to closed K -> $CODE $BODY"
api "$JOWN" POST "/api/cases/$K/reopen"
[ "$CODE" = "200" ] && [ "$(kstate)" = "open" ] && ok "O reopens K -> 200, state open" || bad "O reopen -> $CODE $BODY"
[ "$(aud "$W0" "action IN ('case.closed','case.reopened') AND scope_case_ids @> ARRAY['$KID']::uuid[]")" = "2" ] \
  && ok "audited: case.closed and case.reopened, case-scoped" || bad "close/reopen audit rows missing"

# ── 14: deputy and recertify ────────────────────────────────────────────────
hdr "14 — AC6 deputy and review: unconfirmed members are removed at once; the review date moves"
api "$JMEM" POST "/api/cases/$K/deputy" "{\"user_id\":\"$U_GAP\"}"
[ "$CODE" = "403" ] && ok "M (not the owner) -> 403 on setting the deputy" || bad "M set deputy -> $CODE $BODY"
api "$JOWN" POST "/api/cases/$K/deputy" "{\"user_id\":\"$U_NON\"}"
[ "$CODE" = "422" ] && ok "a non-member as deputy -> 422" || bad "non-member deputy -> $CODE $BODY"
api "$JOWN" POST "/api/cases/$K/deputy" "{\"user_id\":\"$U_MEM\"}"
[ "$CODE" = "200" ] && [ "$(q "SELECT deputy_user_id FROM cases WHERE id = '$KID';")" = "$U_MEM" ] \
  && ok "O sets M as deputy -> 200" || bad "O set deputy -> $CODE $BODY"
DUE0=$(q "SELECT extract(epoch FROM review_due)::bigint FROM cases WHERE id = '$KID';")
[ -n "$DUE0" ] && ok "K has a review date (0035 backfill or create)" || bad "K has no review_due"
api "$JGAP" GET "/api/cases/$K"
[ "$CODE" = "200" ] && ok "POSITIVE: G reaches K's page before the review" || bad "G cannot reach K before the review — the negative below is vacuous"
api "$JOWN" POST "/api/cases/$K/recertify" "{\"keep_user_ids\":[\"$U_MEM\"]}"
[ "$CODE" = "200" ] && [ "$(jget removed <<<"$BODY")" = "1" ] && [ "$(jget confirmed <<<"$BODY")" -ge 1 ] 2>/dev/null \
  && ok "O's review keeps M -> 200, removed 1 (G)" || bad "recertify -> $CODE $BODY"
[ "$(full "$JGAP" GET "/api/cases/$K" | cut -d'|' -f1)" = "404" ] && ok "G no longer reaches K (404 at once)" || bad "G still reaches K"
DUE1=$(q "SELECT extract(epoch FROM review_due)::bigint FROM cases WHERE id = '$KID';")
NOW=$(q "SELECT extract(epoch FROM now())::bigint;")
[ "$((DUE1 - NOW))" -ge $((80*86400)) ] 2>/dev/null && ok "the review date moved to about 90 days from now" || bad "review_due did not move ($DUE0 -> $DUE1)"
[ "$(aud "$W0" "action = 'case.recertified' AND scope_case_ids @> ARRAY['$KID']::uuid[] AND detail->'removed' ? '$U_GAP'")" = "1" ] \
  && ok "audited: case.recertified naming G as removed" || bad "no case.recertified row naming G"

# ── 15: emergency add ───────────────────────────────────────────────────────
hdr "15 — AC6 emergency access (Q-6 as recommended): reason required, loud, flagged until confirmed"
api "$JMEM" POST "/api/custodian/cases/$K/emergency-member" "{\"user_id\":\"$U_NON\",\"reason\":\"a long enough reason\"}"
[ "$CODE" = "403" ] && ok "M (not a custodian) -> 403 on emergency add" || bad "M emergency -> $CODE $BODY"
api "$JCUS" POST "/api/custodian/cases/$K/emergency-member" "{\"user_id\":\"$U_NON\",\"reason\":\"short\"}"
[ "$CODE" = "422" ] && ok "C with a too-short reason -> 422" || bad "short reason -> $CODE $BODY"
api "$JCUS" POST "/api/custodian/cases/$K/emergency-member" "{\"user_id\":\"$U_SUB\",\"reason\":\"owner and deputy unreachable $RID\"}"
[ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "$SUBJECT_REFUSAL" ] && ok "C adding the subject S -> 409, the subject sentence" || bad "emergency add of S -> $CODE $BODY"
[ "$(reg_has "$JNON" "$D")" = "NO" ] && ok "POSITIVE: N does not see D before the emergency add" || bad "N already sees D — the line below is vacuous"
W15=$(wm)
api "$JCUS" POST "/api/custodian/cases/$K/emergency-member" "{\"user_id\":\"$U_NON\",\"reason\":\"owner and deputy unreachable $RID\"}"
[ "$CODE" = "201" ] && ok "C adds N for emergency access with a reason -> 201" || bad "emergency add -> $CODE $BODY"
[ "$(q "SELECT emergency FROM case_members WHERE case_id = '$KID' AND user_id = '$U_NON' AND removed_at IS NULL;")" = "t" ] \
  && ok "N's membership is flagged emergency" || bad "N's membership is not flagged"
[ "$(reg_has "$JNON" "$D")" = "YES" ] && ok "N now reads D (an ordinary membership: no bypass)" || bad "N cannot read D after the emergency add"
api "$JMEM" GET /api/notices
grep -qF "case.emergency_added" <<<"$BODY" && grep -qF "owner and deputy unreachable $RID" <<<"$BODY" \
  && ok "M (member, deputy) got the emergency notice carrying the reason" || bad "M has no emergency notice with the reason"
api "$JOWN" GET /api/notices
grep -qF "case.emergency_added" <<<"$BODY" && ok "O (owner) got the emergency notice" || bad "O has no emergency notice"
[ "$(aud "$W15" "action = 'case.member.added' AND (detail->>'emergency')::boolean AND detail->>'reason' LIKE '%$RID%' AND scope_case_ids @> ARRAY['$KID']::uuid[]")" = "1" ] \
  && ok "audited: case.member.added {emergency, reason}, case-scoped" || bad "no emergency audit row"
api "$JOWN" POST "/api/cases/$K/members/$U_NON/confirm"
[ "$CODE" = "200" ] && [ "$(q "SELECT emergency FROM case_members WHERE case_id = '$KID' AND user_id = '$U_NON' AND removed_at IS NULL;")" = "f" ] \
  && ok "O confirms N -> 200, the flag clears" || bad "confirm -> $CODE $BODY"
api "$JOWN" DELETE "/api/cases/$K/members/$U_NON"
[ "$CODE" = "200" ] && [ "$(reg_has "$JNON" "$D")" = "NO" ] && ok "O removes N again; N loses D at once" || bad "remove N -> $CODE; N still sees D?"

# ── 16: archive / reactivate / retire ───────────────────────────────────────
hdr "16 — AC6 archive, reactivate (preview first), retire refused while documents remain"
api "$JMEM" POST "/api/custodian/cases/$K/archive"
[ "$CODE" = "403" ] && ok "M (not a custodian) -> 403 on archive" || bad "M archive -> $CODE $BODY"
api "$JCUS" POST "/api/custodian/cases/$K/archive"
[ "$CODE" = "200" ] && [ "$(kstate)" = "archived" ] && ok "C archives K -> 200" || bad "archive -> $CODE $BODY"
[ "$(reg_has "$JMEM" "$D")" = "NO" ] && [ "$(full "$JMEM" GET "/api/cases/$K" | cut -d'|' -f1)" = "404" ] \
  && ok "archived = dark: M (a member) no longer sees D or K's page" || bad "M still reaches D or K while archived"
api "$JCUS" POST "/api/custodian/cases/$K/retire"
[ "$CODE" = "409" ] && [ "$(jget detail <<<"$BODY")" = "$RETIRE_REFUSAL" ] && [ "$(kstate)" = "archived" ] \
  && ok "retire while D exists -> 409, the locked sentence; K stays archived (A-11)" || bad "retire -> $CODE $BODY"
api "$JCUS" GET "/api/custodian/cases/$K/reactivate-preview"
REG=$(jget regain <<<"$BODY")
[ "$CODE" = "200" ] && grep -qF "\"$OWN\"" <<<"$REG" && grep -qF "\"$MEM\"" <<<"$REG" && ! grep -qF "\"$GAP\"" <<<"$REG" && ! grep -qF "\"$NON\"" <<<"$REG" \
  && ok "the preview names exactly the members who regain access (O, M; not G or N)" || bad "preview -> $CODE $REG"
api "$JCUS" GET "/api/custodian/cases/$K"
[ "$CODE" = "200" ] && ! grep -qF "$CASE_NAME" <<<"$BODY" && ! grep -qF "$STEM_D" <<<"$BODY" \
  && ok "C's case detail carries no case name and no document" || bad "LEAK: C's case detail -> $CODE"
api "$JCUS" POST "/api/custodian/cases/$K/reactivate"
[ "$CODE" = "200" ] && [ "$(kstate)" = "closed" ] && [ "$(reg_has "$JMEM" "$D")" = "YES" ] \
  && ok "C reactivates K -> closed; M reads D again" || bad "reactivate -> $CODE; state $(kstate)"
api "$JOWN" POST "/api/cases/$K/reopen"
[ "$CODE" = "200" ] && ok "O reopens K" || bad "reopen after reactivate -> $CODE $BODY"

# ── 17: owner continuity and credential-reset notices ──────────────────────
hdr "17 — AC6 owner continuity (deputy promoted) and credential-reset notices"
api "$JMEM" POST "/api/cases/$K/members" "{\"user_id\":\"$U_GAP\"}"
[ "$CODE" = "201" ] && ok "M (deputy) adds G back" || bad "M add G -> $CODE $BODY"
W17=$(wm)
api "$JADM" POST "/api/users/$U_GAP/reset-totp"
[ "$CODE" = "200" ] && [ "$BODY" = '{"status":"ok"}' ] && ok "ADM resets G's second factor -> 200, the usual body" || bad "reset-totp -> $CODE"
api "$JOWN" GET /api/notices
grep -qF "case.credential_reset" <<<"$BODY" && grep -qF "second factor" <<<"$BODY" \
  && ok "O (owner) is told a member's second factor was reset" || bad "O has no credential-reset notice"
[ "$(aud "$W17" "action = 'case.member.credential_reset' AND scope_case_ids @> ARRAY['$KID']::uuid[]")" = "1" ] \
  && ok "a case-scoped audit row records it" || bad "no case.member.credential_reset row"
api "$JNON" GET "/api/audit?actor=$U_ADM&limit=500"
[ "$CODE" = "200" ] && ! grep -qF "case.member.credential_reset" <<<"$BODY" && grep -qF "user.totp.reset" <<<"$BODY" \
  && ok "N (non-member) sees ADM's user.totp.reset but not the case-scoped row" || bad "N's audit view -> $CODE (leak or missing positive)"
api "$JADM" POST "/api/users/$U_OWN/deactivate"
[ "$CODE" = "200" ] && [ "$BODY" = '{"status":"ok"}' ] && ok "ADM deactivates O -> 200, the usual body (the administrator learns nothing)" || bad "deactivate O -> $CODE $BODY"
[ "$(q "SELECT owner_user_id FROM cases WHERE id = '$KID';")" = "$U_MEM" ] && [ -z "$(q "SELECT deputy_user_id FROM cases WHERE id = '$KID';")" ] \
  && ok "the deputy M is now K's owner; the deputy seat is empty" || bad "owner not promoted (owner $(q "SELECT owner_user_id FROM cases WHERE id = '$KID';"))"
[ "$(aud "$W17" "action = 'case.owner.promoted' AND actor_user_id IS NULL AND scope_case_ids @> ARRAY['$KID']::uuid[]")" = "1" ] \
  && ok "audited as a system action: case.owner.promoted" || bad "no case.owner.promoted row"
api "$JCUS" GET /api/notices
grep -qF "case.owner_promoted" <<<"$BODY" && grep -qF "$K" <<<"$BODY" && ! grep -qF "$CASE_NAME" <<<"$BODY" \
  && ok "C (custodian) is told by handle, never by name" || bad "C's promotion notice missing or names the case"
api "$JADM" GET "/api/users"
! grep -qF "$K" <<<"$BODY" && ! grep -qF "$CASE_NAME" <<<"$BODY" && ok "ADM's user list mentions no case" || bad "LEAK: ADM's user list mentions K"

# ── the case name never left the members ────────────────────────────────────
hdr "WHOLE RUN — the case name appears in no audit row"
[ "$(aud "$W0" "detail::text LIKE '%$CASE_NAME%' OR target_id LIKE '%$CASE_NAME%'")" = "0" ] \
  && ok "no audit row since the run's watermark carries \"$CASE_NAME\" (AC0 §3.3: id and handle only)" || bad "an audit row carries the case name"

if [ "${KEEP:-0}" = 1 ]; then
  hdr "HAND CHECK — fixture kept (KEEP=1)"
  note "With the fixture kept (smoke password: handoff §3), the AC5b screens:"
  note "M ($MEM): My cases lists \"$CASE_NAME\" ($K); its page shows D and the access history."
  note "M ($MEM) now OWNS K (line 17 deactivated O and promoted the deputy): the case page offers"
  note "  Remove beside G, Add member, Close case, Review members and the deputy picker."
  note "N ($NON): My cases is empty; /cases/$K says 'case not found'."
  note "C ($CUS): Restricted cases lists $K with its members, never the name; Manage offers"
  note "  Archive, Appoint owner and Emergency access."
  note "M ($MEM): the register lists $D, $CTL, $CP and $MV."
  note "N ($NON): the register lists $CTL only of these. The audit log shows M's CTL upload, never D."
  note "C ($CUS): the audit log shows D's rows with '$K' in place of the name."
  note "Admin dashboard: no 'No custodian assigned' badge while C exists."
  note "then remove it: RID=$RID CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac5a.sh"
fi

hdr "RESULT"
echo "log: $LOG"
if [ "$FAIL" -eq 0 ]; then echo "WP-AC5/AC6 checkpoint PASSED (lines 1-17)"; else echo "WP-AC5/AC6 checkpoint FAILED ($FAIL)"; exit 1; fi
