-- Idempotent schema for database "inventory" on appliance kuloko-db.
-- Re-applied every ./auto/deploy.sh via kuloko_ensure_inventory_db.
-- Creates the table (all columns) on a fresh DB; on an existing DB only adds
-- missing columns. Never truncates or deletes inventory rows.

CREATE TABLE IF NOT EXISTS file_inventory (
  id              bigserial PRIMARY KEY,
  share_root      text NOT NULL,
  full_path       text NOT NULL,
  relative_path   text NOT NULL,
  file_name       text NOT NULL,
  extension       text NOT NULL DEFAULT '',
  file_type       text NOT NULL DEFAULT 'other',
  size_bytes      bigint NOT NULL DEFAULT 0,
  modified_at     timestamptz,
  created_at      timestamptz,
  folder          text NOT NULL DEFAULT '',
  depth           integer NOT NULL DEFAULT 0,
  scanned_at      timestamptz NOT NULL,
  tags            text NOT NULL DEFAULT '',
  UNIQUE (share_root, relative_path)
);

-- CREATE TABLE IF NOT EXISTS does not evolve an older table — add any column
-- that may be missing so deploy always converges on the shape above.
ALTER TABLE file_inventory ADD COLUMN IF NOT EXISTS tags text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS ix_file_inventory_type ON file_inventory (file_type);
CREATE INDEX IF NOT EXISTS ix_file_inventory_ext ON file_inventory (extension);
CREATE INDEX IF NOT EXISTS ix_file_inventory_folder ON file_inventory (folder);
CREATE INDEX IF NOT EXISTS ix_file_inventory_mtime ON file_inventory (modified_at);
CREATE INDEX IF NOT EXISTS ix_file_inventory_name ON file_inventory (file_name);
CREATE INDEX IF NOT EXISTS ix_file_inventory_tags ON file_inventory (tags);

COMMENT ON TABLE file_inventory IS
  'File-share metadata for Kuloko Ask (paths/types/sizes/dates only — no file bytes).';
COMMENT ON COLUMN file_inventory.tags IS
  'Operator-supplied scan labels (comma-separated). Filter in Ask: tags ILIKE ''%label%''.';

GRANT CONNECT ON DATABASE inventory TO inventory_reader;
GRANT CONNECT ON DATABASE inventory TO inventory_loader;
GRANT USAGE ON SCHEMA public TO inventory_reader;
GRANT USAGE ON SCHEMA public TO inventory_loader;
GRANT SELECT ON file_inventory TO inventory_reader;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON file_inventory TO inventory_loader;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO inventory_loader;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO inventory_reader;
