es — once, in Admin → Connections, after a deploy that created the inventory database.

Field	Value
Host
kuloko-db
Port
5432
Database
inventory
Username
inventory_reader
Password
from secret (below)
SSL
disable
Allowed tables
file_inventory (or leave empty)
Password on the appliance:


kubectl -n rag get secret kuloko-secrets \
  -o jsonpath='{.data.KULOKO_INVENTORY_READER_PASSWORD}' | base64 -d; echo
Paste Ask context notes:


Table file_inventory: one row per file (no contents).
file_type: pdf|word|excel|powerpoint|text|image|video|archive|email|other
folder: relative parent (e.g. Marketing/…)
modified_at: filesystem mtime