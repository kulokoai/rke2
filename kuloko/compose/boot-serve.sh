#!/usr/bin/env bash
# =============================================================================
# Boot hook for the systemd unit: always bring the box up in SERVE mode.
#
# The mode-lock is a runtime choice, but a reboot must land in a known-good,
# query-ready state — never half-switched into ingest. This reads the recorded
# placement (clean/alongside) and forces MODE=serve, so however the box was left,
# it boots serving queries with the GPU on Ollama and Docling on CPU.
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")"

PLACEMENT=clean
[[ -f .mode.state ]] && PLACEMENT="$(sed -n 's/^PLACEMENT=//p' .mode.state | head -1)"
[[ -z "$PLACEMENT" ]] && PLACEMENT=clean

exec ./deploy.sh "$PLACEMENT" serve
