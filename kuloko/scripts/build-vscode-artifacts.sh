#!/usr/bin/env bash
# Build-only wrapper — deploy.sh [2h/8] also packages TLS and Windows setup files.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../auto/lib/vscode-artifacts.sh
source "$SCRIPT_DIR/../auto/lib/vscode-artifacts.sh"
build_vscode_artifacts "$(cd "$SCRIPT_DIR/.." && pwd)"
