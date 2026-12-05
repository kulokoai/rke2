#!/usr/bin/env bash
# WP-S0 — structured connection registry smoke (appliance or compose).
# Exit 0 = green. Does not require a live external DB.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/backend"

python -m pytest tests/test_structured_db.py -q

# Migration file present and revises 0029
grep -q 'down_revision = "0029"' alembic/versions/0030_structured_connections.py
grep -q 'structured.manage' kuloko_api/seeds.py
grep -q 'structured_connections' kuloko_api/routers/structured_connections.py
grep -q 'structured.manage' ../ui/src/components/layout/AppSidebar.tsx

echo "WP-S0 checkpoint GREEN"
