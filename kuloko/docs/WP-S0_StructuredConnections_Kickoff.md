# WP-S0 — Structured DB connection registry

**Status:** LOCKED — path **both** (live query + ingest-then-query) chosen 2026-11-05.
**Branch:** `database`. Local commits only, never push.
**Depends on:** nothing blocked; Phase D D-δ rails reused from the thin live-query slice.
**Follow-ons:** WP-S1 live multi-connection query polish · WP-S2 ingest · WP-S3 query ingested · WP-S4 templates.

---

## 1. Why

The appliance must connect to **one or more** external Postgres databases, later **ingest**
selected tables into Kuloko, and **query** either live or ingested data. Today there is at most
one env-wired connection. S0 puts an admin-managed registry in the product.

## 2. Objective

1. Admin can create, edit, test, enable/disable, and soft-deactivate named Postgres connections.
2. Passwords are encrypted at rest (Fernet, existing `KULOKO_TOTP_ENC_KEY`); never returned by the API.
3. `query.run` holders see enabled connections (id + name only) and can target them for live query.
4. Soft-deactivate only — never hard-delete connection rows.

## 3. Locked decisions

| # | Decision |
|---|---|
| α | Path = **both** (live + ingest). S0 is connections only; ingest is S2. |
| β | Slug `structured.manage` (admin_only) for CRUD/test; `query.run` for list + query. |
| γ | Password Fernet with the existing TOTP enc key (one appliance key). |
| δ | Soft-deactivate via `deactivated_at`; `enabled` is the operational switch. |
| ε | Env/custom.conf single-connection remains a **legacy fallback** until empty; registry wins when rows exist. |

## 4. Build

1. Migration `0030_structured_connections` + seed `structured.manage` → Administrators.
2. `structured_db.py` resolves a connection row (or legacy env).
3. Admin API `/api/admin/structured/connections` + querier list `/api/structured/connections`.
4. UI `/admin/connections` + `/data` connection picker.
5. Unit tests for password redaction / validate_select unchanged.

## 5. Exit

- Create + test against `reader@appdb` succeeds; password never in GET.
- Deactivate hides from querier list; admin still sees it.
- Checkpoint / unit tests green. Deploy not required for local verification of rails.
