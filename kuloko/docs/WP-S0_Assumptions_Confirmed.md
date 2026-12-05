# WP-S0 — Assumptions confirmed

**Date:** 2026-11-05 · **Branch:** `database`

| ID | Assumption | Evidence | Result |
|---|---|---|---|
| A-1 | User locked path **both** (live + ingest) | Chat 2026-11-05 | OK — S0 = registry only |
| A-2 | Fernet key `KULOKO_TOTP_ENC_KEY` already on appliance for TOTP | `security.py`, kuloko-secrets | OK — reuse for connection passwords |
| A-3 | Soft-deactivate is standing rule | CLAUDE.md §6 | OK — `deactivated_at` |
| A-4 | Permission catalog is DB-driven; new slug appears under Other until categorized | GroupsScreen UX4 | OK — also file under Administration |
| A-5 | `reader` / SELECT grants on appdb tables work from this LAN | Live psql 2026-11-05 | OK — S0 test target |
| A-6 | Wireframe has no Connections screen; slug is product-mandated (models.manage idiom) | seeds.py comment pattern | OK |
| A-7 | No STOP — proceed to build | — | GO |

No failed assumptions.
