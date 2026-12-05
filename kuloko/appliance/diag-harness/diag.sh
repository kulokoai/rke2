#!/usr/bin/env bash
# 16 GB GPU profile — keep the runner on-GPU (check: ollama ps → 100% GPU).
set -euo pipefail
cd "$(dirname "$0")"
exec python3 diag.py \
  --model "${DIAG_OLLAMA_MODEL:-qwen2.5:14b-instruct-q4_K_M}" \
  --num-ctx "${DIAG_NUM_CTX:-4096}" \
  "$@"
