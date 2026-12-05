#!/usr/bin/env bash
# ============================================================================
# WP-C0 hand-checkpoint — Compartments data model & slugs
# "200 OK != did the right thing." This verifies the DB by hand, not a suite.
#
# HOW TO RUN (two options):
#   A) As a script:  bash checkpoint_wp_c0.sh
#   B) Paste interactively at the PLAIN prompt (NOT after typing `bash`) —
#      remember the terminal gotchas: don't run `bash` first (it swallows the
#      next paste); if you paste the functions, paste them ONE AT A TIME.
#
# It checks: tables/columns/constraints, the two slugs (via admin /api/auth/me),
# no fabricated defaults (empty tables). It does NOT run the suite/eval — do that
# separately (Section 5) because those commands are repo-specific.
#
# WP-AC4a (2026-11-04, brief decision 3; docs/WP-AC4_Labels_Kickoff.md §3).
# Sections D and E keep their known, by-design failures (CLAUDE.md §5) — this
# note does not change them, and nothing added below is expected to fail.
# CHANGED ON PURPOSE — Section C1 (and A/B/C2, additively):
#   OLD: "document_compartments PK = document_name (1 compartment/doc)" — the
#        single-compartment rule, enforced by that PK.
#   NEW: the PK check on document_compartments is KEPT (the table is frozen,
#        kept for the record, so its PK is unchanged) but it no longer encodes
#        a rule: its message says so. The live table is document_labels, whose
#        PK is (document_name, compartment_id) — zero or more labels per
#        document — with the same ON DELETE RESTRICT FK to compartments
#        (deactivate, don't delete). A and B also check document_labels
#        exists with both columns.
#   WHY: AC4 decision "a document carries zero or more labels" (A-8,
#        decision 3); D3's own docstring said linking would be "a separate
#        table, never a relaxation of this one".
# ============================================================================

set -uo pipefail

GATE="${GATE:-https://query.rag.local}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"
DB_USER="${DB_USER:-kuloko_admin}"
DB_NAME="${DB_NAME:-kuloko}"
ADMIN_USER="${ADMIN_USER:-admin}"     # override: ADMIN_USER=youradmin bash checkpoint_wp_c0.sh
NONADMIN_USER="${NONADMIN_USER:-cassie}"

FAIL=0
ok()   { printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note() { printf '  ----  %s\n' "$1"; }
hdr()  { printf '\n=== %s ===\n' "$1"; }

# scriptable psql: -tAc = tuples only, unaligned, single command
q() { docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null; }

# ---------------------------------------------------------------------------
hdr "A. Tables exist"
for t in compartments group_compartments document_compartments document_labels; do  # WP-AC4a: + document_labels
  present=$(q "SELECT to_regclass('public.$t') IS NOT NULL;")
  [ "$present" = "t" ] && ok "table $t exists" || bad "table $t MISSING"
done

# ---------------------------------------------------------------------------
hdr "B. Columns"
check_col() { # table col
  local c; c=$(q "SELECT 1 FROM information_schema.columns WHERE table_name='$1' AND column_name='$2';")
  [ "$c" = "1" ] && ok "$1.$2" || bad "$1.$2 MISSING"
}
check_col compartments key
check_col compartments label
check_col compartments active
check_col compartments created_by
check_col group_compartments group_id
check_col group_compartments compartment_id
check_col document_compartments document_name
check_col document_compartments compartment_id
check_col document_labels document_name      # WP-AC4a
check_col document_labels compartment_id     # WP-AC4a

# ---------------------------------------------------------------------------
hdr "C. Key constraints (encode locked decisions)"

# C1: document_name is the PRIMARY KEY of document_compartments (=> one compartment per doc, D3/Q3)
pk=$(q "SELECT a.attname
        FROM pg_index i
        JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
        WHERE i.indrelid='public.document_compartments'::regclass AND i.indisprimary;")
# WP-AC4a: CHANGED ON PURPOSE (header). OLD message, kept for the record:
#   if [ "$pk" = "document_name" ]; then ok "document_compartments PK = document_name (1 compartment/doc)"
#   else bad "document_compartments PK is '$pk' (expected document_name) — single-compartment rule not enforced"; fi
if [ "$pk" = "document_name" ]; then ok "document_compartments PK = document_name (FROZEN table, unchanged; no longer a rule — WP-AC4a)"
else bad "document_compartments PK is '$pk' (expected document_name) — the frozen table was altered"; fi

# C1b (WP-AC4a): document_labels PK = (document_name, compartment_id) => zero or more labels per doc
lpk=$(q "SELECT string_agg(a.attname, ',' ORDER BY a.attname)
         FROM pg_index i
         JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
         WHERE i.indrelid='public.document_labels'::regclass AND i.indisprimary;")
if [ "$lpk" = "compartment_id,document_name" ]; then ok "document_labels PK = (document_name, compartment_id) (many labels per doc)"
else bad "document_labels PK is '$lpk' (expected compartment_id,document_name)"; fi

# C2b (WP-AC4a): FK document_labels -> compartments is ON DELETE RESTRICT
ldel=$(q "SELECT confdeltype FROM pg_constraint
          WHERE conrelid='public.document_labels'::regclass
            AND confrelid='public.compartments'::regclass AND contype='f';")
case "$ldel" in
  r) ok "document_labels->compartments FK = RESTRICT" ;;
  "") bad "no FK document_labels->compartments found" ;;
  *) bad "document_labels->compartments FK delete-rule is '$ldel' (expected RESTRICT)" ;;
esac

# C2: FK document_compartments -> compartments is ON DELETE RESTRICT (deactivate, don't delete)
delrule=$(q "SELECT confdeltype FROM pg_constraint
             WHERE conrelid='public.document_compartments'::regclass
               AND confrelid='public.compartments'::regclass AND contype='f';")
# pg confdeltype: a=NO ACTION, r=RESTRICT, c=CASCADE, n=SET NULL
case "$delrule" in
  r) ok "document_compartments->compartments FK = RESTRICT" ;;
  a) note "FK is NO ACTION (a) — acceptable if the repo relies on default; RESTRICT preferred" ;;
  "") bad "no FK document_compartments->compartments found" ;;
  *) bad "document_compartments->compartments FK delete-rule is '$delrule' (expected RESTRICT)" ;;
esac

# C3: compartments.key is UNIQUE
uniq=$(q "SELECT 1 FROM pg_constraint
          WHERE conrelid='public.compartments'::regclass AND contype='u'
            AND conkey = (SELECT ARRAY[attnum] FROM pg_attribute
                          WHERE attrelid='public.compartments'::regclass AND attname='key');")
[ "$uniq" = "1" ] && ok "compartments.key is UNIQUE" || bad "compartments.key UNIQUE constraint missing"

# C4: sealed column must NOT exist yet (no speculative columns)
sealed=$(q "SELECT 1 FROM information_schema.columns WHERE table_name='compartments' AND column_name='sealed';")
[ -z "$sealed" ] && ok "no speculative 'sealed' column (correct — future ALTER)" || bad "'sealed' column present — should be deferred"

# ---------------------------------------------------------------------------
hdr "D. No fabricated defaults (all three tables empty)"
for t in compartments group_compartments document_compartments; do
  n=$(q "SELECT count(*) FROM $t;")
  [ "$n" = "0" ] && ok "$t is empty ($n rows)" || bad "$t has $n rows (expected 0 — no fabricated defaults)"
done

# ---------------------------------------------------------------------------
hdr "E. Slugs seeded + visible to admin, hidden from non-admin"
# The permissions/roles table name is repo-specific, so the AUTHORITATIVE check is
# behavioral: an admin's /api/auth/me must list both slugs; a non-admin must not.
#
# JSON-safe login helper (admin password has quote/backslash chars — never splice).
login() { # <cookie-jar> <username>
  read -rsp "password for $2: " PW; echo >&2
  PW="$PW" python3 -c 'import json,os,sys; print(json.dumps({"username": sys.argv[1], "password": os.environ["PW"]}))' "$2" \
    | curl -sk -c "$1" -X POST "$GATE/api/auth/login" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d @- >/dev/null
  unset PW
}
me_has_slug() { # <cookie-jar> <slug>  -> prints yes/no
  curl -sk -b "$1" "$GATE/api/auth/me" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin);
s=json.dumps(d);
print("yes" if sys.argv[1] in s else "no")' "$2" 2>/dev/null
}

if command -v curl >/dev/null && command -v python3 >/dev/null; then
  JAR_ADMIN=$(mktemp)
  echo "Login as ADMIN ($ADMIN_USER):"
  login "$JAR_ADMIN" "$ADMIN_USER"
  for slug in compartments.manage documents.compartment; do
    [ "$(me_has_slug "$JAR_ADMIN" "$slug")" = "yes" ] \
      && ok "admin /api/auth/me shows $slug" || bad "admin /api/auth/me missing $slug"
  done
  rm -f "$JAR_ADMIN"

  printf '\nOptional: verify a NON-admin (%s) does NOT see the slugs (Ctrl-C to skip).\n' "$NONADMIN_USER"
  JAR_NA=$(mktemp)
  echo "Login as NON-ADMIN ($NONADMIN_USER):"
  login "$JAR_NA" "$NONADMIN_USER"
  for slug in compartments.manage documents.compartment; do
    [ "$(me_has_slug "$JAR_NA" "$slug")" = "no" ] \
      && ok "non-admin does NOT see $slug (correct)" || bad "non-admin CAN see $slug (should not)"
  done
  rm -f "$JAR_NA"
else
  note "curl/python3 not available here — run Section E from the box shell."
fi

# NOTE on rate-limiter: repeated failed logins -> 429 even with the right password. Pause ~1 min if hit.

# ---------------------------------------------------------------------------
hdr "F. Zero behavior drift (RUN MANUALLY — repo-specific commands)"
note "Run the FULL suite; it must be GREEN at its prior count (was 384/384)."
note "Run the retrieval eval in tests/retrieval-eval/; it must be UNCHANGED (was 31/31)."
note "If either count MOVES, WP-C0 touched something it shouldn't have — do not commit."

# ---------------------------------------------------------------------------
hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mAll automated checks PASSED.\033[0m Now confirm Section F by hand, then commit WP-C0.\n'
else
  printf '  \033[31m%d check(s) FAILED.\033[0m Fix before committing.\n' "$FAIL"
fi
exit "$FAIL"
