# Inventory database on appliance kuloko-db.
# Sourced from kuloko-control-plane.sh. Creates DB "inventory",
# roles inventory_reader / inventory_loader, and table file_inventory.

kuloko_ensure_inventory_db() {
  echo "  Ensuring appliance inventory database on kuloko-db..."
  local rp lp sql schema_file exists pod
  schema_file="$REPO_ROOT/scripts/inventory/02_schema.sql"
  if [[ ! -f "$schema_file" ]]; then
    echo "  ERROR: $schema_file missing."
    return 1
  fi

  rp="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_INVENTORY_READER_PASSWORD)"
  lp="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_INVENTORY_LOADER_PASSWORD)"
  if [[ -z "$rp" || -z "$lp" ]]; then
    echo "  ERROR: ${KULOKO_SECRET} is missing inventory role passwords (run kuloko_ensure_secrets)."
    return 1
  fi

  pod="$(_kuloko_live_pod kuloko-db)"
  if [[ -z "$pod" ]]; then
    echo "  ERROR: no Running kuloko-db pod."
    return 1
  fi
  exists="$(kubectl -n "$KULOKO_NS" exec "$pod" -- \
    psql -U kuloko_admin -d kuloko -tAc \
    "SELECT 1 FROM pg_database WHERE datname = 'inventory'" 2>/dev/null | tr -d '[:space:]' || true)"
  if [[ "$exists" != "1" ]]; then
    if ! _kuloko_exec_retry kuloko-db "" \
        psql -U kuloko_admin -d kuloko -v ON_ERROR_STOP=1 \
        -c "CREATE DATABASE inventory WITH OWNER = kuloko_admin ENCODING = 'UTF8' TEMPLATE = template0;"; then
      echo "  ERROR: CREATE DATABASE inventory failed."
      return 1
    fi
    echo "  created database inventory"
  else
    echo "  database inventory already present"
  fi

  sql="\\set reader_pw '${rp//\'/\'\'}'
\\set loader_pw '${lp//\'/\'\'}'
SELECT format('CREATE ROLE inventory_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'reader_pw')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'inventory_reader') \\gexec
SELECT format('ALTER ROLE inventory_reader WITH LOGIN PASSWORD %L', :'reader_pw') \\gexec
SELECT format('CREATE ROLE inventory_loader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'loader_pw')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'inventory_loader') \\gexec
SELECT format('ALTER ROLE inventory_loader WITH LOGIN PASSWORD %L', :'loader_pw') \\gexec
"
  if ! _kuloko_exec_retry kuloko-db "$sql" \
      psql -U kuloko_admin -d kuloko -v ON_ERROR_STOP=1 -q >/dev/null; then
    echo "  ERROR: could not sync inventory_reader / inventory_loader roles."
    return 1
  fi

  # Idempotent: CREATE TABLE IF NOT EXISTS + ALTER … ADD COLUMN IF NOT EXISTS
  # so every deploy converges on the current column set (no row deletes).
  # Strip CR in case the checkout was from Windows (*.sql is not forced LF).
  if ! _kuloko_exec_retry kuloko-db "$(tr -d '\r' < "$schema_file")" \
      psql -U kuloko_admin -d inventory -v ON_ERROR_STOP=1 -q >/dev/null; then
    echo "  ERROR: could not apply inventory schema ($schema_file)."
    return 1
  fi
  echo "  OK: inventory DB schema reconciled (file_inventory columns + reader/loader roles)."
}
