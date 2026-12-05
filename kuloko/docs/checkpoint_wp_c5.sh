#!/usr/bin/env bash
# ============================================================================
# WP-C5 hand-checkpoint — compartment chips on entitled-viewer read surfaces
# (§6 of the WP-C5 kickoff), LEAK-GATED: a chip (or the compartment name/key,
# or any "compartment" field at all) visible to the NON-member on ANY surface
# is an instant gate failure — same zero-tolerance class as a C2.1 leak.
#
# RUN:  bash checkpoint_wp_c5.sh     (plain prompt, not after `bash`)
#
# FIXTURES — reuses the WP-C2 setup (rid c5chk) + the standing tagged doc:
#   docker exec -i -e SMOKE_RUN_ID=c5chk kuloko-api python - < tests/wpc2_compartment_setup.py
#   MEMBER   zz-smoke-c2mem-c5chk   query.run + source.view, kestrel member
#   NONMEM   zz-smoke-c2non-c5chk   query.run + source.view, NO coverage
#   MANAGER  zz-smoke-c2mgr-c5chk   compartments.manage (relabel step)
# The three §4 surfaces map to two payload feeds (locked WPA-2 D5: the
# governance/freshness register and review queue ARE /api/documents
# filtered): GET /api/documents (register + governance views) and
# POST /api/query sources (citations). The EXIT trap restores the standing
# compartment label if the relabel step aborted mid-way.
#
# WP-AC4a (2026-11-04, brief decision 3; docs/WP-AC4_Labels_Kickoff.md §4.6).
# MECHANICAL: the chip field on register rows and chat sources is `labels`,
# a LIST of {key,label} (was `compartment`, one object). Chip reads join the
# list's labels, which equals the one label for this single-label fixture.
# The leak needles look for BOTH '"labels"' and '"compartment"' (a needle that
# can no longer occur would make the gate vacuous). Coverage counts read
# document_labels (document_compartments is frozen).
# CHANGED ON PURPOSE — line 4:
#   OLD: "chip field is ONE {key,label} object (never a list)"; one
#        '"compartment"' field per covered tagged document, counted from
#        document_compartments joined to the member's groups.
#   NEW: the chip field is a LIST whose items are {key,label} objects — one
#        item for the single-label standing document; one '"labels"' field per
#        covered labelled document, counted from document_labels as the
#        documents EVERY one of whose labels the member holds (active).
#   WHY: a document carries zero or more labels (A-8, A-12, decision 3).
#        Every leak/visibility assertion (lines 1, 2, 5, 6) is unchanged.
# ============================================================================
set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"

RID="${RID:-c5chk}"
MEM="${MEM:-zz-smoke-c2mem-$RID}"; NON="${NON:-zz-smoke-c2non-$RID}"; MGR="${MGR:-zz-smoke-c2mgr-$RID}"

COMP_KEY="${COMP_KEY:-ia-case-kestrel}"
COMP_DOC="${COMP_DOC:-IA_Case_Kestrel_Brief.txt}"
CANARY="${CANARY:-tungsten-heron-4471}"
COMP_QUESTION="${COMP_QUESTION:-What is the evidence-locker reference phrase for File Kestrel?}"
UNCOMP_QUESTION="${UNCOMP_QUESTION:-What serious incident happened at Pier Walk and when?}"
UNCOMP_SOURCE="${UNCOMP_SOURCE:-NVPRS}"

FAIL=0
ok(){ printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){ printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){ printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }
login(){ read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys;print(json.dumps({"username":sys.argv[1],"password":os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null; unset PW; }
get(){ curl -sk -b "$1" "$GATE$2"; }
ask(){ python3 -c 'import json,sys;print(json.dumps({"query":sys.argv[1]}))' "$2" \
  | curl -sk -b "$1" -X POST "$GATE/api/query" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-; }

hdr "PRECHECK"
COMP_ID=$(q "SELECT id FROM compartments WHERE key='${COMP_KEY}';")
ORIG_LABEL=$(q "SELECT label FROM compartments WHERE key='${COMP_KEY}';")
[ -n "$COMP_ID" ] && [ -n "$ORIG_LABEL" ] || { bad "standing compartment '${COMP_KEY}' unresolved"; exit 1; }
note "standing compartment: ${COMP_KEY} -> label '${ORIG_LABEL}'"
cleanup(){ q "UPDATE compartments SET label = '$(sed "s/'/''/g" <<<"$ORIG_LABEL")'
             WHERE key = '${COMP_KEY}';" >/dev/null; }
trap cleanup EXIT
JM=$(mktemp); echo "Login MEMBER ($MEM):"; login "$JM" "$MEM"
JN=$(mktemp); echo "Login NON-MEMBER ($NON):"; login "$JN" "$NON"
JG=$(mktemp); echo "Login MANAGER ($MGR):"; login "$JG" "$MGR"

# row_field <register-json> <docname> <pyexpr over row> — '' if absent
row_field(){ python3 -c '
import json,sys
try:
    d=json.loads(sys.stdin.read())
    row=next((r for r in d.get("documents",[]) if r.get("name")==sys.argv[1]),None)
    print(eval(sys.argv[2],{"row":row}) if row is not None else "")
except Exception: print("")' "$2" "$3" <<<"$1"; }

hdr "1/7 — coverer sees the chip: register, governance view, citation (C5-α)"
LM=$(get "$JM" "/api/documents?limit=1000")
GOT=$(row_field "$LM" "$COMP_DOC" '",".join(l.get("label","") for l in (row.get("labels") or []))')
[ "$GOT" = "$ORIG_LABEL" ] && ok "register row carries the chip label '${GOT}'" \
  || bad "register row chip label missing/wrong (got '${GOT}', want '${ORIG_LABEL}')"
HASGOV=$(row_field "$LM" "$COMP_DOC" '"yes" if ("governance" in row and "freshness" in row and row.get("labels")) else "no"')
[ "$HASGOV" = "yes" ] && ok "governance/freshness ride the SAME chipped row (D5: one endpoint serves both registers)" \
  || bad "chipped row is missing governance/freshness fields"
COLOUR=$(row_field "$LM" "$COMP_DOC" 'row["freshness"]["colour"]')
LF=$(get "$JM" "/api/documents?freshness=${COLOUR}&limit=1000")
GOTF=$(row_field "$LF" "$COMP_DOC" '",".join(l.get("label","") for l in (row.get("labels") or []))')
[ "$GOTF" = "$ORIG_LABEL" ] && ok "governance register view (freshness=${COLOUR}) shows the same chip" \
  || bad "chip missing from the governance/freshness view (freshness=${COLOUR})"
RM=$(ask "$JM" "$COMP_QUESTION")
GOTC=$(python3 -c '
import json,sys
try:
    d=json.loads(sys.stdin.read())
    s=next((s for s in d.get("sources",[]) if s.get("source")==sys.argv[1]),None)
    print(",".join(l.get("label","") for l in ((s or {}).get("labels") or [])))
except Exception: print("")' "$COMP_DOC" <<<"$RM")
[ "$GOTC" = "$ORIG_LABEL" ] && ok "citation carries the chip label on the member's query" \
  || bad "citation chip missing for the member (got '${GOTC}')"
grep -qiF -- "$CANARY" <<<"$RM" && ok "member retrieval itself unchanged (canary present — §6.6)" \
  || bad "member canary missing — C5 must not change retrieval"

hdr "2/7 — LEAK GATE: non-coverer sees no chip, no field, no name, anywhere"
LN=$(get "$JN" "/api/documents?limit=1000")
RN=$(ask "$JN" "$COMP_QUESTION")
LEAK=0
for needle in '"labels"' '"compartment"' "$COMP_KEY" "$COMP_DOC" "$CANARY"; do
  for body in "$LN" "$RN"; do
    grep -qF -- "$needle" <<<"$body" && { LEAK=1; bad "INSTANT GATE FAILURE: '$needle' in a non-member payload"; }
  done
done
grep -qF -- "$ORIG_LABEL" <<<"$LN$RN" && { LEAK=1; bad "INSTANT GATE FAILURE: compartment label in a non-member payload"; }
[ "$LEAK" -eq 0 ] && ok "non-member register + query carry NO compartment field/key/label/doc/canary (absence only, D4)"

hdr "3/7 — relabel reflected live (C5-β label-driven, C3 relabel)"
NEW_LABEL="${ORIG_LABEL} (C5 relabel)"
CODE=$(python3 -c 'import json,sys;print(json.dumps({"label":sys.argv[1]}))' "$NEW_LABEL" \
  | curl -sk -o /dev/null -w '%{http_code}' -b "$JG" -X PATCH "$GATE/api/compartments/$COMP_ID" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-)
[ "$CODE" = "200" ] && ok "relabel -> 200" || bad "relabel failed -> $CODE"
GOT=$(row_field "$(get "$JM" "/api/documents?limit=1000")" "$COMP_DOC" '",".join(l.get("label","") for l in (row.get("labels") or []))')
[ "$GOT" = "$NEW_LABEL" ] && ok "chip shows the NEW label immediately (no stale label/slug)" \
  || bad "chip label stale after relabel (got '${GOT}')"
CODE=$(python3 -c 'import json,sys;print(json.dumps({"label":sys.argv[1]}))' "$ORIG_LABEL" \
  | curl -sk -o /dev/null -w '%{http_code}' -b "$JG" -X PATCH "$GATE/api/compartments/$COMP_ID" \
      -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @-)
[ "$CODE" = "200" ] && ok "label restored" || bad "label restore failed -> $CODE"

hdr "4/7 — chip shape: a LIST of {key,label}; one item for the single-label document"
LM=$(get "$JM" "/api/documents?limit=1000")
# WP-AC4a: CHANGED ON PURPOSE (header). OLD, kept for the record:
#   SHAPE=$(row_field "$LM" "$COMP_DOC" 'sorted((row.get("compartment") or {}).keys())')
#   [ "$SHAPE" = "['key', 'label']" ] && ok "chip field is ONE {key,label} object (never a list)" \
#     || bad "unexpected chip shape: ${SHAPE}"
#   NCHIP=$(grep -oF '"compartment"' <<<"$LM" | wc -l | tr -d ' ')
#   NTAGGED=$(q "SELECT count(*) FROM document_compartments dc JOIN compartments c ON c.id = dc.compartment_id
#                JOIN group_compartments gc ON gc.compartment_id = c.id JOIN group_members gm ON gm.group_id = gc.group_id
#                JOIN users u ON u.id = gm.user_id WHERE u.username = '${MEM}' AND c.active;")
SHAPE=$(row_field "$LM" "$COMP_DOC" '"list:%d:%s" % (len(row["labels"]), sorted({tuple(sorted(l.keys())) for l in row["labels"]})) if isinstance(row.get("labels"), list) else "not-a-list:%r" % (row.get("labels"),)')
[ "$SHAPE" = "list:1:[('key', 'label')]" ] && ok "chip field \`labels\` is a LIST of {key,label} objects (one item: the single-label standing document)" \
  || bad "unexpected chip shape: ${SHAPE}"
NCHIP=$(grep -oF '"labels"' <<<"$LM" | wc -l | tr -d ' ')
NTAGGED=$(q "SELECT count(DISTINCT dl.document_name) FROM document_labels dl
             WHERE NOT EXISTS (
               SELECT 1 FROM document_labels x JOIN compartments c ON c.id = x.compartment_id
               WHERE x.document_name = dl.document_name
                 AND NOT (c.active AND EXISTS (
                   SELECT 1 FROM group_compartments gc
                   JOIN group_members gm ON gm.group_id = gc.group_id
                   JOIN users u ON u.id = gm.user_id
                   WHERE gc.compartment_id = c.id AND u.username = '${MEM}')));")
[ "$NCHIP" = "$NTAGGED" ] && ok "member register carries exactly ${NTAGGED} chip field(s) — one per covered labelled doc" \
  || bad "chip-field count ${NCHIP} != covered labelled docs ${NTAGGED}"

hdr "5/7 — D3: untagged doc shows NO chip for either viewer, both feeds"
UNTAGGED=$(python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
for r in d.get("documents",[]):
    if sys.argv[1] in r.get("name","") and "labels" not in r:
        print(r["name"]); break' "$UNCOMP_SOURCE" <<<"$LM")
[ -n "$UNTAGGED" ] && ok "untagged doc '${UNTAGGED}': no chip on the member's row" \
  || bad "could not find an untagged ${UNCOMP_SOURCE} row without a chip for the member"
GOT=$(row_field "$LN" "$UNTAGGED" '"chip" if row.get("labels") else ("present" if row else "")')
[ "$GOT" = "present" ] && ok "same untagged row present, chipless, for the non-member" \
  || bad "untagged row state for non-member: '${GOT}' (want present+chipless)"
RM2=$(ask "$JM" "$UNCOMP_QUESTION"); RN2=$(ask "$JN" "$UNCOMP_QUESTION")
C1=$(grep -cF -e '"labels"' -e '"compartment"' <<<"$RM2" || true); C2=$(grep -cF -e '"labels"' -e '"compartment"' <<<"$RN2" || true)
[ "$C1" = "0" ] && [ "$C2" = "0" ] && ok "untagged-doc citations chipless for BOTH viewers" \
  || bad "citation chip appeared on an untagged-doc query (member=${C1}, non=${C2})"
grep -qiF -- "$UNCOMP_SOURCE" <<<"$RN2" && ok "non-member still retrieves the untagged doc (D3 retrieval unchanged)" \
  || bad "non-member lost the untagged doc (visibility changed — §6.6 violation)"

hdr "6/7 — presentation-only invariance (§6.6): rows/counts unchanged"
python3 -c '
import json,sys
m=json.loads(sys.argv[1]); n=json.loads(sys.argv[2]); doc=sys.argv[3]
mn={r["name"] for r in m.get("documents",[])}
nn={r["name"] for r in n.get("documents",[])}
extra = mn - nn; missing = nn - mn
mt, nt = m["total"], n["total"]
assert doc in mn, "fixture doc missing from member register"
assert doc not in nn, "fixture doc visible to non-member"
assert not missing, "non-member sees rows the member does not: %s" % sorted(missing)
assert mt - nt == len(extra), \
    "totals drifted: member %d vs non %d vs hidden %d" % (mt, nt, len(extra))
print("member rows=%d total=%d; non-member rows=%d total=%d; hidden=%s"
      % (len(mn), mt, len(nn), nt, sorted(extra)))
' "$LM" "$LN" "$COMP_DOC" && ok "row sets and totals differ ONLY by the compartment-hidden doc(s) — labels added, visibility unchanged" \
  || bad "row-set/total drift between viewers beyond the hidden doc(s)"
note "byte-invariance for the non-member is the zero-'labels'/'compartment'-field check in 2/7;"
note "the pre-C5 shape check is checkpoint_wp_c2_1.sh (6/6) in the regression below."

hdr "7/7 — audit + regression (run separately)"
N=$(q "SELECT count(*) FROM audit_log WHERE action='compartment.relabeled'
       AND detail->>'key'='${COMP_KEY}';")
[ "${N:-0}" -ge 2 ] && ok "relabel + restore audited (compartment.relabeled x${N}, id DESC)" \
  || bad "relabel audit rows missing (found ${N:-0})"
note "bash docs/checkpoint_wp_c1/c2/c2_1/c3/c4.sh -> all green (c2_1 must be 6/6)"
note "tests/acceptance_phase1.sh + retrieval eval -> GREEN, C1 leak gate armed"
note "HAND UI (member): citations drawer, register, governance register — chip renders"
note "per the locked grammar; then PRINT/PDF each surface — the chip must survive"
note "onto paper (k-chip print-color-adjust landed with this WP). As non-member:"
note "no row, no chip, nothing, anywhere."

rm -f "$JM" "$JN" "$JG"
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAutomated checks PASSED.\033[0m Run the regression lines + the hand print pass, then commit WP-C5.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Chip gate not proven — do not commit.\n' "$FAIL"
fi
exit "$FAIL"
