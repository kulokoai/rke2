# Kuloko control-plane Postgres

The control-plane database is **`kuloko`** on the **`kuloko-db`** service
(Postgres 16, namespace `rag`). It holds accounts, access control, document
metadata, chat, and audit. It does not hold chunk text or vectors. Those
live in Qdrant. A document row and its chunks meet on the file-name string
`document_name` / payload `source`.

Tables are owned by **`kuloko_admin`**. The application connects as
**`kuloko_api`**, which has only the grants each migration issued. Schema
changes are the Alembic chain under `backend/alembic/versions/`, current
head **`0040`**. The same Postgres server also has a separate database
named **`inventory`** (file-share scan metadata). This document is the
`kuloko` database only.

`alembic_version.version_num` is the revision currently applied.

Two older tables are frozen. Nothing reads them for access anymore:

| Table | Replaced by |
|---|---|
| `group_classifications` | `group_levels` (a role holds a set of levels, not one ceiling) |
| `document_compartments` | `document_labels` (a document holds zero or more labels) |

---

## 1. Schema

Types below are the Postgres types. `uuid` columns default to
`gen_random_uuid()` unless noted. `timestamptz` columns named `created_at`,
`updated_at`, `granted_at`, `tagged_at`, `added_at`, `assigned_at`,
`recorded_at`, or `occurred_at` default to `now()` unless noted.

### Accounts and permissions

**`users`**

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `username` | text | unique, and unique on `lower(username)` |
| `display_name` | text | |
| `email` | text | |
| `password_hash` | text | argon2id hash. Not a password |
| `totp_secret` | text | encrypted at rest. Null when TOTP is off |
| `totp_enabled` | boolean | default false |
| `is_active` | boolean | default true |
| `must_change_password` | boolean | default false |
| `created_at` | timestamptz | |
| `last_login_at` | timestamptz | |

**`groups`** — a role.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `name` | text | unique |
| `description` | text | |
| `is_system` | boolean | default false. System roles are not deleted |

**`group_members`** — `(group_id, user_id)` primary key. Both foreign keys
cascade on delete.

**`permissions`** — `slug` text primary key, `description` text,
`admin_only` boolean. Seeded from `kuloko_api/seeds.py`. The app role can
select, not insert.

**`group_permissions`** — `(group_id, permission_slug)` primary key.

### Audit

**`audit_log`** is append-only. `kuloko_api` has `INSERT` and `SELECT` only.

| Column | Type | Notes |
|---|---|---|
| `id` | bigint | identity, primary key |
| `ts` | timestamptz | application-stamped. Do not window queries on it |
| `actor_user_id` | uuid | `users.id`, `ON DELETE SET NULL` |
| `action` | text | |
| `target_type` | text | |
| `target_id` | text | |
| `ip` | text | |
| `user_agent` | text | |
| `detail` | jsonb | default `{}` |
| `success` | boolean | default true |
| `scope_case_ids` | uuid[] | set when the action is inside a restricted case |

### Levels

**`classifications`** — the level ladder. Rank and collection mapping are
install-time. The app may update only `display_label` and `description`.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `code` | text | unique. `UNCLASSIFIED`, `PROTECTED_A`, `PROTECTED_B`, `PROTECTED_C` |
| `display_label` | text | the name shown in the UI |
| `rank` | integer | unique. Higher is more sensitive. 0 = unclassified |
| `description` | text | |
| `collection_name` | text | unique. Qdrant collection new uploads at this level are written to |
| `legacy_collections` | text[] | extra collections still searched at this level. Unclassified includes `rag-docs` |
| `hidden` | boolean | default false. A hidden level is not offered in the UI |

**`group_levels`** — the levels a role holds. Primary key
`(group_id, classification_id)`. `granted_by` → `users.id` (`SET NULL`),
`granted_at` timestamptz. The lowest level is implicit and is not stored.
`group_classifications` is the frozen one-ceiling predecessor: primary key
`group_id`, plus `classification_id`.

**`document_classifications`** — one level per document. Primary key
`document_name` (the appliance file name). `classification_id` →
`classifications.id` (`RESTRICT`). `classified_by` → `users.id`
(`SET NULL`). `created_at`, `updated_at`.

### Labels

**`compartments`** — a label definition. `key` is stable. `label` is the
display name.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `key` | text | unique |
| `label` | text | |
| `active` | boolean | default true |
| `visibility` | text | `open` or `need_to_know`. Default `need_to_know`. Controls who may see and assign the name, not who may see a document |
| `created_by` | uuid | `users.id`, `SET NULL` |
| `created_at` | timestamptz | |
| `retired_at` | timestamptz | set when the label is retired |
| `retired_by` | uuid | `users.id`, `SET NULL` |

**`group_compartments`** — labels a role holds. Primary key
`(group_id, compartment_id)`. `granted_by`, `granted_at`.

**`document_labels`** — labels on a document. Primary key
`(document_name, compartment_id)`. `compartment_id` → `compartments.id`
(`RESTRICT`). `tagged_by`, `tagged_at`. A reader must hold every label on
the document and on its parent. This is the live table. The SQL that lists
documents for one label joins `document_labels` to `compartments.key`.

**`document_tags`** — view created by migration `0040`, which `auto/deploy.sh`
applies. One row per tag. `document_name` is the appliance file name.
`tag_kind` is `governance` (`document_governance.tags`) or `label`
(`compartments.key`). `tag` is the word itself. A document with no
governance tags and no labels has no row. `SELECT document_name FROM
document_tags WHERE tag = '…'` is the name list for a purge.

**`document_compartments`** — frozen. One label per document. Primary key
`document_name`, plus `compartment_id`, `tagged_by`, `tagged_at`.

**`role_upload_profiles`** — default labels applied on upload. Primary key
`group_id`. `default_label_ids` uuid[]. `updated_by`, `updated_at`.

### Documents and ingest

There is no chunk table. One document is one name, reused by the tables
below.

**`documents`** — identity for uploads from WP-AC2 on. Older documents have
no row. Primary key `document_name` (`<stem>__<12 hex>.<ext>`).
`display_name` is the original file name. `first_uploaded_by` → `users.id`
(`SET NULL`). `first_uploaded_at`, `created_at`. The app role cannot
`DELETE` this table. A purge leaves the row.

**`document_governance`** — optional. Primary key `document_name`. No foreign
key to `document_classifications` (legacy `rag-docs` files can be governed
without a level row).

| Column | Type | Notes |
|---|---|---|
| `owner_user_id` | uuid | `users.id`, `SET NULL`. No default |
| `review_date` | date | |
| `review_interval_days` | integer | must be > 0 when set |
| `expiry_date` | date | |
| `department` | text | |
| `source_system` | text | |
| `tags` | text[] | default `{}`. Free-text governance tags, not access labels |
| `updated_at` | timestamptz | |
| `updated_by` | uuid | `users.id`, `SET NULL` |

**`document_origins`** — where an upload came from.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `document_name` | text | |
| `document_id` | text | pipeline run id (`ingestion_events.document_id`) |
| `location` | text | null when `location_kind` is `none`. Max 1024 characters |
| `location_kind` | text | `local`, `network`, `typed`, `none` |
| `sha256` | char(64) | |
| `size_bytes` | bigint | |
| `original_kept` | boolean | |
| `recorded_by` | uuid | `users.id`, `SET NULL` |
| `recorded_at` | timestamptz | |

**`media_assets`** — capture metadata for a photo or video. Primary key
`document_name`.

| Column | Type | Notes |
|---|---|---|
| `sha256` | text | |
| `media_kind` | text | `image` or `video` |
| `width`, `height` | integer | |
| `capture_local` | timestamp | no time zone |
| `capture_utc_offset_min` | integer | required when `capture_ts` is set |
| `capture_ts` | timestamptz | |
| `capture_time_source` | text | `exif`, `operator`, `unknown` |
| `capture_offset_source` | text | `exif`, `operator`, or null |
| `camera_make`, `camera_model` | text | |
| `gps_lat`, `gps_lon` | float | |
| `case_number`, `camera_label`, `timezone` | text | |
| `clock_offset_s` | integer | |
| `captured_at` | text | |
| `updated_at` | timestamptz | |
| `updated_by` | uuid | `users.id`, `SET NULL` |

**`ingest_files`** — one row per file in the ingest pipeline.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `filepath` | text | unique |
| `processed_path` | text | |
| `source_file` | text | the name Qdrant stores as payload `source` |
| `document_id` | text | shared by a document and its split pages |
| `collection` | text | Qdrant collection written |
| `chunk_count` | integer | |
| `status` | text | `accumulating`, `finalized`, `skipped_empty`, `failed`, `stalled` |
| `attempts` | integer | default 0 |
| `last_error` | text | |
| `first_seen_at`, `updated_at`, `finalized_at` | timestamptz | |

**`ingest_file_chunks`** — receipts. Primary key `(file_id, chunk_index)`.
`file_id` → `ingest_files.id` (cascade).

**`ingestion_events`** — pipeline callbacks. Insert/select only.

| Column | Type | Notes |
|---|---|---|
| `id` | bigint | identity, primary key |
| `ts` | timestamptz | |
| `document_id` | text | |
| `display_name` | text | |
| `stage` | text | |
| `attempt_number` | integer | |
| `chunk_count` | integer | |
| `detail` | jsonb | default `{}` |

**`legal_holds`** — append-only. Insert/select only. The open hold is the
latest row (`occurred_at`, then `id`) whose `event` is `applied`.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `artifact_type` | text | `document` or `agent_brief` |
| `artifact_id` | text | for a document, the parent `document_name` |
| `event` | text | `applied` or `released` |
| `reason` | text | |
| `actor_user_id` | uuid | `users.id`, `SET NULL` |
| `occurred_at` | timestamptz | |

### Restricted cases

**`case_types`** — `id` uuid, `name` text unique, `restricted` boolean,
`review_interval_days` integer, `active` boolean default true.

**`case_type_roles`** — primary key `(case_type_id, group_id)`.

**`cases`**

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `case_type_id` | uuid | `RESTRICT` |
| `handle` | text | unique |
| `name` | text | |
| `restricted` | boolean | |
| `state` | text | `open`, `closed`, `archived`, `retired`. Default `open` |
| `owner_user_id`, `deputy_user_id`, `created_by` | uuid | `users.id`, `SET NULL` |
| `created_at` | timestamptz | |
| `review_due` | timestamptz | |

**`case_members`** — `id`, `case_id` (`RESTRICT`), `user_id` (`RESTRICT`),
`added_by`, `added_at`, `added_reason`, `emergency` boolean default false,
`removed_at`, `removed_by`. One active row per `(case_id, user_id)`.

**`case_subjects`** — `id`, `case_id`, `user_id` (both `RESTRICT`),
`added_by`, `added_at`, `removed_at`, `removed_by`. One active row per
`(case_id, user_id)`.

**`case_documents`** — `id`, `case_id` (`RESTRICT`), `document_name`,
`mode` (`native`, `copy`, `moved`), `source_document_name`, `source_sha256`,
`assigned_by`, `assigned_at`, `removed_at`, `removed_by`. One active row per
`(case_id, document_name)`.

**`notices`** — `id`, `recipient_user_id` (cascade), `kind`, `case_id`
(`SET NULL`), `body` jsonb default `{}`, `created_at`, `read_at`.

### Chat, prompts, agents, workflows

**`conversations`** — `id`, `user_id` (cascade), `title` default
`New conversation`, `created_at`, `updated_at`, `archived_at`, `deleted_at`.

**`conversation_messages`** — `id` bigint identity, `conversation_id`
(cascade), `role` (`user` or `assistant`), `content`, `metadata` jsonb,
`created_at`.

**`user_preferences`** — primary key `user_id`. `prefs` jsonb default `{}`.
`updated_at`.

**`prompts`** — `id`, `name`, `description`, `body`, `scope`
(`personal`, `org`, `system`; a personal prompt must have an owner),
`owner_user_id` (`SET NULL`), `classification_id` (required), `category`,
`tags` text[] default `{}`, `pack_label`, `variables` jsonb default `[]`,
`used_count` integer default 0, `last_used_at`, `created_at`, `updated_at`,
`archived_at`, `archived_by`.

**`prompt_versions`** — immutable. `id`, `prompt_id` (cascade), `version_no`,
`body`, `variables` jsonb, `saved_by`, `saved_at`. Unique
`(prompt_id, version_no)`. The app role has select, insert, and delete, not
update.

**`agents`** — `id`, `name` unique, `description`, `clearance_id` (required;
the most sensitive level, for display), `model_tag`, `bounds` jsonb default
`{}`, `created_by`, `enabled` boolean default true, `created_at`,
`updated_at`.

**`agent_levels`** — the levels an agent holds. Primary key
`(agent_id, classification_id)`.

**`agent_group_members`** — primary key `(group_id, agent_id)`. `added_by`,
`added_at`. Membership is used for labels only. A group's levels and
permission slugs do not apply to an agent.

**`agent_runs`** — `id`, `agent_id` (`RESTRICT`), `invoked_by`,
`effective_clearance_id`, `effective_level_ids` uuid[] (null on older rows),
`question`, `plan` jsonb, `status` (`running`, `completed`, `partial`,
`failed`), `sub_questions_used` integer, `retrievals_used` integer,
`bounds_hit` jsonb, `error`, `started_at`, `finished_at`.

**`agent_run_briefs`** — primary key `run_id` (cascade). `classification_id`,
`level_ids` uuid[], `findings` jsonb, `html`, `created_at`.

**`workflows`** — `id`, `name`, `status` (`draft`, `deployed`, `disabled`),
`description`, `definition` jsonb, `classification_id`, `created_by`,
`created_at`, `updated_at`, `deleted_at`.

**`workflow_versions`** — `id`, `workflow_id` (cascade), `version` integer,
`name`, `description`, `definition` jsonb, `classification_id`, `created_by`,
`created_at`. Unique `(workflow_id, version)`.

### Models, policy, connections

**`model_catalog`** — `id`, `name` unique, `tag` unique and required,
`purpose`, `vram_mb`, `num_ctx` integer default 4096, `ctx_char_budget`,
`provenance`, `license`, `enabled` boolean, `is_default` boolean (at most
one true), `updated_at`, `retired_at`, `updated_by`.

**`model_catalog_groups`** — which roles may use a model. Primary key
`(model_id, group_id)`.

**`appliance_policies`** — primary key `key` text. `value` jsonb,
`updated_at`, `updated_by`. The app role can select and update, not insert
or delete. Known keys include `retrieval.exclude_expired` and
`appliance.profile` (organisation name, industry, restricted-cases switch,
first-run state).

**`data_sources`** — `id`, `name` unique, `kind`, `config` jsonb default
`{}`, `created_at`. An early stub. The live connection registry is
`structured_connections`.

**`structured_connections`** — a saved Data connection. The password is
Fernet ciphertext in `password_enc` and is never returned by the API.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | primary key |
| `name` | text | unique |
| `host` | text | |
| `port` | integer | 1–65535, default 5432 |
| `dbname` | text | |
| `username` | text | |
| `password_enc` | text | ciphertext |
| `sslmode` | text | `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full` |
| `allowed_tables` | text | comma-separated. Empty means every table the role can `SELECT` |
| `ask_notes` | text | glossary given to Ask |
| `enabled` | boolean | default true |
| `deactivated_at` | timestamptz | soft-delete |
| `last_tested_at` | timestamptz | |
| `last_test_ok` | boolean | |
| `last_test_detail` | text | |
| `created_by` | uuid | `users.id`, `SET NULL` |
| `created_at`, `updated_at` | timestamptz | |

---

## 2. Read-only account

Create a dedicated login. Do not reuse `kuloko_admin` or `kuloko_api`.
Those roles can write, and `kuloko_admin` owns the tables.

The role below can `SELECT` every current table except the secret columns
on `users` (`password_hash`, `totp_secret`) and `structured_connections`
(`password_enc`). Data → Ask runs as this role, not as the person who is
logged into Kuloko. Clearance and labels are not applied. Anyone who can
open Data can read every row this role can read, and those rows are sent
to the local model. Set **Allowed tables** in section 3 to the tables that
audience may see.

Run this on the appliance whose screen you are using, as `kuloko_admin`.
Two boxes are easy to mix up. The Connections form resolves `kuloko-db`
inside the cluster that served the page. On `cxop01` (`192.168.50.201`,
the host behind the current UI) that address is `10.43.6.173`. On
`cxolab2` (`192.168.50.160`) it is `10.43.98.103`. A password set on one
box is not the password on the other. `password authentication failed`
is also what Postgres says when the role does not exist on that box.

Replace the password before pasting. Do not commit the password and do
not put it in a shell command that is logged.

```bash
sudo k3s kubectl -n rag exec -it deploy/kuloko-db -- psql -U kuloko_admin -d kuloko
```

```sql
CREATE ROLE kuloko_reader
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  PASSWORD 'choose-a-password';

GRANT CONNECT ON DATABASE kuloko TO kuloko_reader;
GRANT USAGE ON SCHEMA public TO kuloko_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO kuloko_reader;

REVOKE SELECT ON TABLE users FROM kuloko_reader;
GRANT SELECT (
  id, username, display_name, email, totp_enabled, is_active,
  must_change_password, created_at, last_login_at
) ON users TO kuloko_reader;

REVOKE SELECT ON TABLE structured_connections FROM kuloko_reader;
GRANT SELECT (
  id, name, host, port, dbname, username, sslmode, allowed_tables,
  ask_notes, enabled, deactivated_at, last_tested_at, last_test_ok,
  last_test_detail, created_by, created_at, updated_at
) ON structured_connections TO kuloko_reader;

ALTER DEFAULT PRIVILEGES FOR ROLE kuloko_admin IN SCHEMA public
  GRANT SELECT ON TABLES TO kuloko_reader;
```

Check it, still in that session:

```sql
SET ROLE kuloko_reader;
SELECT count(*) FROM document_labels;          -- succeeds
SELECT password_hash FROM users;               -- permission denied
SELECT password_enc FROM structured_connections; -- permission denied
RESET ROLE;
```

`ALTER DEFAULT PRIVILEGES` covers tables created later by `kuloko_admin`.
It does not add newly created secret columns to the column lists above.
After a migration that adds a secret column, repeat the `REVOKE` / column
`GRANT` for that table.

To change the password later:

```sql
ALTER ROLE kuloko_reader WITH LOGIN PASSWORD 'choose-a-new-password';
```

`psql` inside the pod, with no `-h`, connects over the local socket and
does not check the password. `SET ROLE` does not check it either. A change
can look successful while the Connections form still gets `password
authentication failed`. Prove the password the way kuloko-api connects,
over TCP, before typing it into the form. Use the same string in both
places, with no extra space. Exit `psql` first (`\q`), then from the pod
shell:

```sh
PGPASSWORD='choose-a-new-password' psql -h 127.0.0.1 -U kuloko_reader -d kuloko -c 'SELECT current_user'
```

That must print `kuloko_reader`. If it prints `password authentication
failed`, the role does not have the password you think it has. If it
succeeds, type that same password into Admin → Connections and test again.
The screen never shows a saved password, so a later change has to be typed
into the form again.

---

## 3. Connection for the Data section

Admin → **Connections** (`/admin/connections`) is where the connection is
saved. That screen needs `structured.manage`. Data (`/data`) then queries
the saved connection. Opening Data needs `query.run`.

The form has no single connection-string field. Enter:

| Field | Value |
|---|---|
| Name | `Kuloko control plane` |
| Host | `kuloko-db` |
| Port | `5432` |
| Database | `kuloko` |
| Username | `kuloko_reader` |
| Password | the password set on the role |
| SSL mode | `disable` |
| Allowed tables | see below |
| Ask context | optional glossary |

The host is the Kubernetes service name **`kuloko-db`**, with a hyphen.
`kuloko_db` (underscore) does not exist. A connection attempt to that name
fails with `failed to resolve host 'kuloko_db': [Errno -2] Name or service
not known`. The username `kuloko_reader` keeps its underscore. Only the
host uses a hyphen.

`kuloko-db` resolves inside the cluster, which is where kuloko-api runs
the test. A browser or a laptop does not resolve it. The server is not
published on a host port, and it has no TLS certificate, so `require`
fails. `disable` matches the server.

The same target as a libpq URI, for a client that takes one string:

```text
postgresql://kuloko_reader:PASSWORD@kuloko-db:5432/kuloko?sslmode=disable
```

Leave **Allowed tables** empty only if everyone who can open Data may read
every non-secret column, including `audit_log` and chat. For document
questions, set it to:

```text
classifications,compartments,document_classifications,document_governance,document_labels,document_origins,documents,ingest_files,media_assets
```

Use **Test without saving**, then save. A successful test is a connection
and a `SELECT 1`. It does not grant any privilege the role does not
already have.

## In Ask Context
```
label → compartments.key, joined through document_labels.compartment_id
document file name → documents.document_name
original file name → documents.display_name
level → classifications.code, joined through document_classifications.classification_id
governance tag → document_governance.tags
page file → ingest_files.source_file, same document_id as the parent
```