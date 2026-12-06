#!/usr/bin/env bash
# Compatibility shim: Ollama was replaced by llama.cpp. Prefer lib/llamacpp-models.sh.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=llamacpp-models.sh
source "$SCRIPT_DIR/llamacpp-models.sh"
