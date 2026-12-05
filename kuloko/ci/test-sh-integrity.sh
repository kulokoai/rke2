#!/usr/bin/env bash
# ci/test-sh-integrity.sh
#
# Manual/local check only (not run in GitHub Actions — see AGENTS.md).
#
# Verifies that every .sh file tracked by git:
#   1. Has the executable bit set (100755) in the git index
#   2. Has a proper shebang line
#   3. Has LF-only line endings (no CRLF)
#   4. Passes a shell syntax check (bash -n or sh -n)
#
# Exit code: 0 = all pass, 1 = one or more failures.

set -euo pipefail

PASS=0
FAIL=0
ERRORS=()

pass() { PASS=$((PASS + 1)); echo "  [PASS] $1"; }
fail() { FAIL=$((FAIL + 1)); ERRORS+=("$1"); echo "  [FAIL] $1"; }

# Collect all .sh files tracked by git
mapfile -t SH_FILES < <(git ls-files '*.sh')

if [[ ${#SH_FILES[@]} -eq 0 ]]; then
  echo "ERROR: No .sh files found in the git index." >&2
  exit 1
fi

echo "=== Shell File Integrity Checks ==="
echo "Checking ${#SH_FILES[@]} file(s): ${SH_FILES[*]}"
echo ""

for f in "${SH_FILES[@]}"; do
  echo "--- $f ---"

  # 1. Executable bit in git index (must be 100755, not 100644)
  mode="$(git ls-files -s "$f" | awk '{print $1}')"
  if [[ "$mode" == "100755" ]]; then
    pass "git mode 100755 (executable)"
  else
    fail "$f: git mode is '$mode', expected 100755"
  fi

  # 2. Shebang line
  shebang="$(head -n 1 "$f")"
  if [[ "$shebang" == "#!/"* ]]; then
    pass "shebang: $shebang"
  else
    fail "$f: missing or malformed shebang (got: '$shebang')"
  fi

  # 3. LF-only line endings — no carriage returns
  if grep -Pq '\r' "$f"; then
    fail "$f: CRLF line endings detected (must be LF only)"
  else
    pass "LF line endings"
  fi

  # 4. Shell syntax check
  case "$shebang" in
    "#!/usr/bin/env bash"|"#!/bin/bash")
      if bash -n "$f"; then
        pass "bash -n syntax OK"
      else
        fail "$f: bash syntax error"
      fi
      ;;
    *)
      if sh -n "$f"; then
        pass "sh -n syntax OK"
      else
        fail "$f: sh syntax error"
      fi
      ;;
  esac

  echo ""
done

echo "=== Results: $PASS passed, $FAIL failed ==="

if [[ $FAIL -gt 0 ]]; then
  echo ""
  echo "Failures:"
  for e in "${ERRORS[@]}"; do
    echo "  - $e"
  done
  exit 1
fi

echo "All checks passed."
