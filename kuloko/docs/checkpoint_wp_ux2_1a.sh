#!/usr/bin/env bash
# ============================================================================
# WP-UX2.1a checkpoint — honest signals, round two (§6 of the kickoff brief).
#
# THIS SCRIPT DELEGATES ON PURPOSE. CLAUDE.md §6 step 4 says to extend the
# right existing test rather than add a script that would rot unrun, and every
# one of §6's acceptance lines already has a home that RUNS in the gates:
#
#   line 1  α server: system group PUT → refusal, no rows, no audit row
#           ->  tests/wp4_rbac.py  (shipped with a7f79df, WP-UX2.1a-0)
#   line 2  α positive control: non-system group PUT → 200 and writes
#           ->  tests/wp4_rbac.py
#   line 3  α UI: controls disabled with a visible reason, no enabled Save
#           ->  ui/src/__tests__/system-group-locked.test.tsx
#   line 4  system-group non-regression, UNMODIFIED
#           ->  tests/smoke_phase0.sh:168-171   (NOT checkpoint_wp_c0.sh —
#               corrected 2026-08-14; C0 carries no system-group assertion)
#   line 5  β: one dirty-state mechanism, all six sites
#           ->  ui/src/__tests__/dirty-state.test.tsx
#   line 6  γ: no kubectl / deploy.sh / rag-namespace in user-facing copy
#           ->  ui/src/__tests__/honest-copy.test.ts
#   line 7  δ: UX1's locked strings byte-identical
#           ->  ui/src/__tests__/honest-copy.test.ts
#   line 8  full regression -> CLAUDE.md §4, compared against handoff §9a
#
# So this script's job is to run those homes together and say plainly which
# acceptance line each result belongs to. Duplicating the assertions here would
# create a second copy to drift.
#
# RUN:  bash docs/checkpoint_wp_ux2_1a.sh 2>&1 | tee docs/run-logs/ux21a_checkpoint_$(date +%Y%m%d-%H%M%S).log
#
# Lines 1-2 need no fixture of their own: wp4_rbac.py seeds and sweeps its own.
# ============================================================================
set -uo pipefail

ROOT="${ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
DB_CONTAINER="${DB_CONTAINER:-kuloko-db}"; DB_USER="${DB_USER:-kuloko_admin}"; DB_NAME="${DB_NAME:-kuloko}"

FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }
q(){ docker exec "$DB_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -tAc "$1" 2>/dev/null | tr -d '\r'; }

# ── Lines 3, 5, 6, 7 — the UI half ──────────────────────────────────────────
hdr "LINES 3, 5, 6, 7 — vitest (α UI · β · γ · δ)"
UI_LOG=$(mktemp)
if (cd "$ROOT/ui" && npx vitest run \
      src/__tests__/system-group-locked.test.tsx \
      src/__tests__/dirty-state.test.tsx \
      src/__tests__/honest-copy.test.ts) >"$UI_LOG" 2>&1; then
  ok "line 3 (α UI: disabled + visible reason, no enabled Save)"
  ok "line 5 (β: ONE dirty-state mechanism at all six sites)"
  ok "line 6 (γ: no kubectl/deploy.sh/rag-namespace in user-facing copy)"
  ok "line 7 (δ: UX1 locked strings byte-identical)"
  note "$(grep -E '^ +Tests +' "$UI_LOG" | tail -1 | sed 's/^ *//')"
else
  bad "vitest acceptance files FAILED — see below"
  sed -n '1,80p' "$UI_LOG"
fi
rm -f "$UI_LOG"

# ── Line 4 — the system-group invariants, asserted where they actually live ──
hdr "LINE 4 — system-group non-regression (tests/smoke_phase0.sh:168-171)"
NSYS=$(q "SELECT count(*) FROM groups WHERE is_system;")
[ "$NSYS" = "2" ] && ok "system groups All Users + Administrators (2)" \
  || bad "expected 2 system groups, found ${NSYS:-<none>}"

NSLUGS=$(q "SELECT count(*) FROM permissions;")
NADM=$(q "SELECT count(*) FROM group_permissions gp JOIN groups g ON g.id=gp.group_id WHERE g.name='Administrators';")
# WP-AC5a: changed on purpose — every slug except cases.custodian (AC0 Q-5).
NCUST=$(q "SELECT count(*) FROM group_permissions gp JOIN groups g ON g.id=gp.group_id WHERE g.name='Administrators' AND gp.permission_slug='cases.custodian';")
[ -n "$NSLUGS" ] && [ "$NADM" = "$((NSLUGS - 1))" ] && [ "$NCUST" = "0" ] \
  && ok "Administrators granted every slug but cases.custodian ($NADM/$NSLUGS)" \
  || bad "Administrators hold $NADM of $NSLUGS slugs (custodian held: ${NCUST:-?})"

ALLUSERS=$(q "SELECT count(*) FROM group_permissions gp JOIN groups g ON g.id=gp.group_id WHERE g.name='All Users';")
[ "$ALLUSERS" = "0" ] && ok "All Users still holds NO permissions (seed state)" \
  || bad "All Users holds $ALLUSERS permissions — it holds none by seed"

note "assertion text unmodified in smoke_phase0.sh — verified by the suite, not rewritten here"

# ── Lines 1, 2 — α server-side, already shipped at a7f79df ──────────────────
hdr "LINES 1, 2 — α server-side (tests/wp4_rbac.py)"
note "SHIPPED AT a7f79df (WP-UX2.1a-0), asserted as NON-REGRESSION here."
note "wp4_rbac.py runs inside tests/acceptance_phase1.sh Part 1 and covers:"
note "  * All Users + permissions -> 409, no row, no audit row"
note "  * All Users + levels      -> 409, no row, no audit row"
note "  * Administrators DELETE / rename / members -> 409"
note "  * positive controls: the same writes against a NON-system group write"
# WP-AC3a: PUT /ceiling became PUT /levels, so wp4_rbac.py's label changed on
# purpose (its header). Was: "All Users ceiling → 409".
for pat in \
  "All Users permissions → 409" \
  "All Users levels → 409" \
  "PC: compartment grant to a NON-system group → 200 and writes"; do
  grep -qF "$pat" "$ROOT/tests/wp4_rbac.py" \
    && ok "wp4_rbac.py still carries: $pat" \
    || bad "wp4_rbac.py no longer carries: $pat"
done
note "RUN IT FOR REAL via the suite: bash tests/acceptance_phase1.sh"

hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mRESULT: PASSED\033[0m — §6 lines 1-7 accounted for. Line 8 is the full §4 sweep.\n'
else
  printf '  \033[31mRESULT: FAILED (%d)\033[0m\n' "$FAIL"
fi
exit "$FAIL"
