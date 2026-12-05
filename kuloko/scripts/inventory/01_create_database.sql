-- Appliance path: prefer deploy (kuloko_ensure_inventory_db).
-- Manual (as kuloko_admin on kuloko-db, connected to database kuloko):
--
--   kubectl -n rag exec -i deploy/kuloko-db -- \
--     psql -U kuloko_admin -d kuloko -f - < scripts/inventory/01_create_database.sql
--
-- CREATE DATABASE cannot run inside a transaction block.

CREATE DATABASE inventory
  WITH OWNER = kuloko_admin
       ENCODING = 'UTF8'
       TEMPLATE = template0;
