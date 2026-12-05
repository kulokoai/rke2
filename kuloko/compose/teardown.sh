#!/usr/bin/env bash
# =============================================================================
# Kuloko Compose — one-command teardown.
#
#   ./teardown.sh            stop + remove containers/networks (KEEP volumes/data)
#   ./teardown.sh --volumes  also delete all named volumes (Qdrant, Ollama models,
#                            SQLite, shared rag-files — DESTRUCTIVE)
#
# Tears down ONLY the Compose stack (project "kuloko"). It never touches the
# K3s deployment, the overlay, or /var/lib/rancher.
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")"
export COMPOSE_PROJECT_NAME=kuloko

# Use every override so compose can resolve all services regardless of how it
# was brought up; that doesn't start anything, just lets `down` find them.
FILES=(-f docker-compose.yml -f docker-compose.alongside.yml -f docker-compose.ingest.yml)

if [[ "${1:-}" == "--volumes" ]]; then
  echo "==> Stopping stack AND deleting all data volumes (irreversible)..."
  docker compose "${FILES[@]}" down --volumes --remove-orphans
else
  echo "==> Stopping stack (data volumes preserved)..."
  docker compose "${FILES[@]}" down --remove-orphans
fi
echo "==> Done."
