#!/bin/sh
# =============================================================================
# kuloko-db first-boot init (docker-entrypoint-initdb.d) — WP1.
# Runs ONCE, only when the pgdata volume is empty.
#
# Creates the non-superuser application role `kuloko_api`. Schema objects are
# NOT created here: WP2's Alembic migrations run as kuloko_admin (the instance
# superuser) so that tables — in particular the append-only audit_log — are
# owned by kuloko_admin and kuloko_api receives only the grants it is given
# (audit_log: INSERT/SELECT only, no UPDATE/DELETE).
# =============================================================================
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<EOSQL
  CREATE ROLE kuloko_api LOGIN PASSWORD '${KULOKO_PG_APP_PASSWORD}'
    NOSUPERUSER NOCREATEDB NOCREATEROLE;
  GRANT CONNECT ON DATABASE "$POSTGRES_DB" TO kuloko_api;
  GRANT USAGE ON SCHEMA public TO kuloko_api;
EOSQL

echo "kuloko-db init: role kuloko_api created (login, non-superuser)."
