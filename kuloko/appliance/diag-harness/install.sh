#!/usr/bin/env bash
# Copy this harness out of the kuloko checkout into /home/rag/diag-harness.
# Run on the appliance from the repo copy:
#   bash appliance/diag-harness/install.sh
# Or from this directory:
#   bash install.sh
set -euo pipefail

DEST="${DIAG_HARNESS_HOME:-/home/rag/diag-harness}"
SRC="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SRC/../.." && pwd)"

if [[ ! -f "$SRC/diag.py" ]]; then
  echo "diag.py not found next to install.sh ($SRC)" >&2
  exit 1
fi

mkdir -p "$DEST"
install -m 0755 "$SRC/diag.py" "$DEST/diag.py"
install -m 0755 "$SRC/diag.sh" "$DEST/diag.sh"
install -m 0644 "$SRC/README.md" "$DEST/README.md"
install -m 0644 "$SRC/CONTEXT.md" "$DEST/CONTEXT.md"
install -m 0644 "$SRC/HARNESS.md" "$DEST/HARNESS.md"
install -m 0644 "$SRC/COMMANDS.md" "$DEST/COMMANDS.md"

# Standing docs: copy (not symlink) so the harness does not depend on the repo path.
copy_doc() {
  local rel="$1"
  local from="$REPO_ROOT/$rel"
  local name
  name="$(basename "$rel")"
  if [[ -f "$from" ]]; then
    install -m 0644 "$from" "$DEST/$name"
    echo "  + $name"
  else
    echo "  ! missing $from" >&2
  fi
}

echo "Installing harness → $DEST"
echo "Core docs:"
# HARNESS.md / CONTEXT.md already installed from SRC above
copy_doc "CLAUDE.md"
copy_doc "AGENTS.md"
copy_doc "KULOKO-ARCHITECTURE-OVERVIEW.md"
copy_doc "docs/Kuloko_Project_State_Handoff.md"
copy_doc "auto/DEPLOY.md"
copy_doc "auto/GPU-TROUBLESHOOTING.md"
copy_doc "auto/QUERY-LLM-AND-TIMEOUTS.md"
copy_doc "auto/custom.conf"
copy_doc "appliance/ubuntu.md"

echo
echo "Done. 16 GB profile defaults (q4 14B, num_ctx 4096)."
echo "  cd $DEST && ./diag.sh"
echo "Confirm GPU: kubectl -n rag exec deploy/ollama -- ollama ps"
echo "  → PROCESSOR should be ~100% GPU (not CPU/GPU split)."
