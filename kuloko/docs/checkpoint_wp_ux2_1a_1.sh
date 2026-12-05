#!/usr/bin/env bash
# ============================================================================
# WP-UX2.1a-1 checkpoint — finish α, land β on route changes (§6 of the brief).
#
# DELEGATES ON PURPOSE, like checkpoint_wp_ux2_1a.sh. CLAUDE.md §6 step 4:
# extend the right existing test rather than add a script that rots unrun.
#
#   line 1  α′ sends NO permission/ceiling payload on a system group
#           -- asserted on the REQUEST -> system-group-locked.test.tsx
#   line 2  α′ per-writer reporting, no blanket "Saved …"      -> same
#   line 3  α′ members on a system group still save            -> same
#   line 4  α′ non-system group unchanged (all three writers)  -> same (pos. control)
#   line 5  β′ route change warns / stays / discards           -> navigation-guard.test.tsx
#   line 6  β′ new-group path (sheet step 10)                  -> same
#   line 7  β′ clean form does not warn                        -> same
#   line 8  β′ all six sites inherit it via the HOOK           -> dirty-state.test.tsx
#   line 9  negative control (see NEGATIVE CONTROL below)
#   line 10 γ′ text-free doc reads the locked no-content wording as a WARNING
#           -- ALREADY automated: checkpoint_wp_ux1.sh:175-196 generates a
#              full-page-raster PDF, asserts terminal state `no_content 0`,
#              register status `no-content`, the locked string, and the
#              amber/⚠ treatment. The REMAINING gap is rendered pixels (F4),
#              which is the hand check — no script can close it.
#   line 11 full regression -> CLAUDE.md §4 vs handoff §9a
#
# RUN:  bash docs/checkpoint_wp_ux2_1a_1.sh 2>&1 | tee docs/run-logs/ux21a1_checkpoint_$(date +%Y%m%d-%H%M%S).log
#
# NEGATIVE CONTROL (line 9) is run for real below: the registration line is
# removed from a COPY of useDirtyState.ts, the β′ specs are re-run and must
# FAIL, then the copy is restored. `3100f75` did this for α by hand; this
# script does it every run so "the tests are not vacuous" stays true.
# ============================================================================
set -uo pipefail

ROOT="${ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
UI="$ROOT/ui"

FAIL=0
ok(){   printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
bad(){  printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAIL=$((FAIL+1)); }
note(){ printf '  ----  %s\n' "$1"; }
hdr(){  printf '\n=== %s ===\n' "$1"; }

vitest(){ (cd "$UI" && npx vitest run "$@") ; }

# ── Lines 1-4 — α′ ──────────────────────────────────────────────────────────
hdr "LINES 1-4 — α′ per-writer honesty (system-group-locked.test.tsx)"
LOG=$(mktemp)
if vitest src/__tests__/system-group-locked.test.tsx >"$LOG" 2>&1; then
  ok "line 1 (no permission/ceiling payload on a system group — asserted on the request)"
  ok "line 2 (per-writer reporting; the blanket 'Saved …' string is asserted ABSENT)"
  ok "line 3 (members on a system group still save)"
  ok "line 4 (non-system group still writes permissions + members + ceiling)"
  note "$(grep -aE '^ +Tests +' "$LOG" | tail -1 | sed 's/^ *//')"
else
  bad "α′ specs FAILED"; sed -n '1,60p' "$LOG"
fi
rm -f "$LOG"

# ── Lines 5-7 — β′ ──────────────────────────────────────────────────────────
hdr "LINES 5-7 — β′ route-change interception (navigation-guard.test.tsx)"
LOG=$(mktemp)
if vitest src/__tests__/navigation-guard.test.tsx >"$LOG" 2>&1; then
  ok "line 5 (nav click warns; declining preserves the edit; confirming discards)"
  ok "line 6 (new-group path — sheet step 10's exact failure)"
  ok "line 7 (clean form never warns)"
  note "$(grep -aE '^ +Tests +' "$LOG" | tail -1 | sed 's/^ *//')"
else
  bad "β′ specs FAILED"; sed -n '1,60p' "$LOG"
fi
rm -f "$LOG"

# ── Line 8 — every site inherits it ────────────────────────────────────────
hdr "LINE 8 — all six sites inherit interception via the hook (dirty-state.test.tsx)"
LOG=$(mktemp)
if vitest src/__tests__/dirty-state.test.tsx >"$LOG" 2>&1; then
  ok "line 8 (the HOOK registers the blocker, so no site wires it per-screen)"
  note "$(grep -aE '^ +Tests +' "$LOG" | tail -1 | sed 's/^ *//')"
else
  bad "β′ inheritance specs FAILED"; sed -n '1,60p' "$LOG"
fi
rm -f "$LOG"
note "Prompt Library itself holds NO unsaved-able state (filters + preview only)."
note "The screen reached FROM it — the Prompt Builder — is site 2 and is covered."
note "See WP-UX2.1a-1_Assumptions_Confirmed.md §8.4 (correction to F2's 2nd bullet)."

# ── Line 9 — the negative control, run for real ────────────────────────────
hdr "LINE 9 — NEGATIVE CONTROL: remove the interception, β′ must go red"
HOOK="$UI/src/lib/useDirtyState.ts"
BAK=$(mktemp)
cp "$HOOK" "$BAK"
restore_hook(){ cp "$BAK" "$HOOK"; rm -f "$BAK"; }
trap restore_hook EXIT

if ! grep -q 'return register(() => confirmDiscard());' "$HOOK"; then
  bad "cannot run the negative control — the registration line is not where expected"
else
  python3 - "$HOOK" <<'PY'
import sys
p = sys.argv[1]
s = open(p).read()
s = s.replace("    return register(() => confirmDiscard());",
              "    return undefined; // NEGATIVE CONTROL")
open(p, "w").write(s)
PY
  LOG=$(mktemp)
  if vitest src/__tests__/navigation-guard.test.tsx >"$LOG" 2>&1; then
    bad "β′ specs still PASS with interception removed — THEY ARE VACUOUS"
  else
    NRED=$(grep -acE '^\s+×' "$LOG")
    ok "β′ specs go red without the interception ($NRED failed) — not vacuous"
    grep -aE '^\s+×' "$LOG" | sed 's/^/        /' | head -5
  fi
  rm -f "$LOG"
  restore_hook
  trap - EXIT
  # Prove the restore worked, or every later run is testing a sabotaged file.
  grep -q 'return register(() => confirmDiscard());' "$HOOK" \
    && ok "hook restored after the negative control" \
    || bad "HOOK NOT RESTORED — fix ui/src/lib/useDirtyState.ts before committing"
  LOG=$(mktemp)
  vitest src/__tests__/navigation-guard.test.tsx >"$LOG" 2>&1 \
    && ok "β′ specs green again after restore" || bad "β′ specs red after restore"
  rm -f "$LOG"
fi

# ── Line 10 — γ′ ────────────────────────────────────────────────────────────
hdr "LINE 10 — γ′ no-content is already automated (checkpoint_wp_ux1.sh)"
CP="$ROOT/docs/checkpoint_wp_ux1.sh"
for pat in \
  "register row status is 'no-content'" \
  "No extractable text — this document won't be searchable." \
  "no-content warning treatment missing"; do
  grep -qF "$pat" "$CP" && ok "checkpoint_wp_ux1.sh still asserts: $pat" \
    || bad "checkpoint_wp_ux1.sh no longer asserts: $pat"
done
note "F4's gap is RENDERED PIXELS, not automation. Hand check Part C."
note "To make a valid text-free file for the tester, reuse ux1's own generator:"
note "  sed -n '114,127p' docs/checkpoint_wp_ux1.sh   # full-page raster, image-only"
note "Do NOT reuse ScrabbleJo.pdf or C3 Handcheck.pdf — both yield text."

hdr "RESULT"
if [ "$FAIL" -eq 0 ]; then
  printf '  \033[32mRESULT: PASSED\033[0m — §6 lines 1-10 accounted for. Line 11 is the full §4 sweep.\n'
else
  printf '  \033[31mRESULT: FAILED (%d)\033[0m\n' "$FAIL"
fi
exit "$FAIL"
