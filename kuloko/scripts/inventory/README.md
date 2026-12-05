# File-share inventory (appliance Postgres)

**Where:** same Postgres as the control plane — Deployment `kuloko-db` — **new database** `inventory` (not the `kuloko` DB, not a remote host).

**Table:** `file_inventory`  
**Roles:** `inventory_reader` (Kuloko Ask SELECT), `inventory_loader` (crawl INSERT/TRUNCATE)

Created/kept in sync by `./auto/deploy.sh` (`kuloko_ensure_inventory_db`):
idempotent — creates DB/roles/table if missing, and `ALTER … ADD COLUMN IF NOT EXISTS`
for new columns (e.g. `tags`). Deploy never truncates inventory rows.

## Workflow

1. Deploy so `inventory` exists on the appliance (`kuloko_ensure_inventory_db` + loader secret on kuloko-api).
2. **Web UI → Inventory** (needs `source.upload`): Choose folder…, optional share path label, Run inventory.
   Or crawl via `scripts/crawl_fileshare_inventory.py` (port-forward below) for very large shares.
3. Kuloko **Connections**: host `kuloko-db`, db `inventory`, user `inventory_reader`, password from secret.
4. **Data → Ask** on that connection → export path list → Prep/Documents for OCR/ingest of selected files.

## Passwords

Stored in `kuloko-secrets` (never rotated once set):

- `KULOKO_INVENTORY_READER_PASSWORD`
- `KULOKO_INVENTORY_LOADER_PASSWORD`

Read on the appliance:

```bash
kubectl -n rag get secret kuloko-secrets \
  -o jsonpath='{.data.KULOKO_INVENTORY_READER_PASSWORD}' | base64 -d; echo
```

## Kuloko Connection (Admin → Connections)

| Field | Value |
|---|---|
| Host | `kuloko-db` |
| Port | `5432` |
| Database | `inventory` |
| Username | `inventory_reader` |
| Password | from secret above |
| SSL | `disable` (in-cluster) |
| Allowed tables | `file_inventory` (or empty) |

Ask context (paste):

```text
Table file_inventory: one row per file (no contents).
file_type: pdf|word|excel|powerpoint|text|image|video|archive|email|other
folder: relative parent (e.g. Marketing/…)
modified_at: filesystem mtime
tags: operator labels from the scan (comma-separated). Filter: tags ILIKE '%sps%'
Duplicate filenames (different folders): GROUP BY file_name HAVING COUNT(*) > 1,
then join back for folder/full_path. Do NOT group by folder or full_path.
Example:
  SELECT f.file_name, f.folder, f.full_path
  FROM file_inventory f
  JOIN (SELECT file_name FROM file_inventory GROUP BY file_name HAVING COUNT(*) > 1) d
    ON f.file_name = d.file_name
  ORDER BY f.file_name, f.folder
```

## Crawl + load

Port-forward appliance Postgres, then:

```powershell
kubectl -n rag port-forward deploy/kuloko-db 15432:5432
$env:PGPASSWORD = "<loader password from secret>"
python scripts/crawl_fileshare_inventory.py `
  --root "D:\shares\records" `
  -o inventory.csv `
  --pg "host=127.0.0.1 port=15432 dbname=inventory user=inventory_loader sslmode=disable" `
  --replace
```

## After Ask

Export `full_path` list → open those files in the **Prep** workstation client for OCR → submit to appliance RAG.
