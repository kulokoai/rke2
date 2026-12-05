# Permission-slug audit (Bucket B1, 2026-07-12)

The authoritative slug inventory: every permission slug, whether it is
seeded, and where it is enforced. Produced after two slugs
(`models.manage`, `documents.purge`) were found referenced-but-unseeded
and fixed reactively; the acceptance suite now pins **referenced ⊆
seeded** (Part 11) so that drift class cannot silently return.

## How drift happened (and how it is prevented)

Migration `0001` seeds the `permissions` table by importing the **live**
`kuloko_api/seeds.py::PERMISSIONS` list. A slug added to `seeds.py`
therefore appears automatically on a *fresh* install but **not** on an
already-migrated box — an upgraded appliance only gets it if a later
migration inserts it idempotently (the `0005`/`0006`/`0010` idiom).

Rules:

1. New slug → add to `seeds.py::PERMISSIONS` **and** ship an idempotent
   `INSERT ... WHERE NOT EXISTS` in the same migration that introduces
   the feature (copy the `0005` idiom, including the Administrators
   grant).
2. Never reference a slug in `require()` / a membership check / a UI
   `hasPerm()` that is not in `seeds.py`.
3. The suite's Part 11 drift pin greps the code for referenced slugs
   and asserts every one exists in the live `permissions` table. It
   fails the suite if a slug is enforced anywhere but seeded nowhere.

## Inventory (24 slugs, as of migration head 0010)

### Enforced server-side (14)

| Slug | Seeded by | Enforced at | UI gating (convenience only) |
|---|---|---|---|
| `query.run` | 0001 | `gateway.py` `require()` on `/api/query` | — |
| `query.history.view` | 0001 | `conversations.py` `require()` ×6 (list/create/get/rename/delete/append) | — |
| `source.view` | 0001 | `ingestion.py` events, `documents.py` register + download (`require()` ×3) | `IngestPanel` |
| `source.upload` | 0001 | `gateway.py` `require()` on `/api/ingest/upload` | `IngestPanel` |
| `users.manage` | 0001 | `users.py` `require()` ×7 | admin nav, `AuthSessionProvider` role, `ProfileSecurityPanel` |
| `groups.manage` | 0001 | `groups.py` `require()` ×7 | admin nav |
| `audit.view` | 0001 | `audit_log.py` `require()` | admin nav |
| `classification.downgrade` | 0001 + 0005 (idempotent) | `gateway.py` membership check (below-clearance uploads), `classifications.py` `can_downgrade` | classification picker |
| `models.manage` | 0001 + 0006 (idempotent) | `models.py` `require()` ×4 | admin nav |
| `documents.purge` | 0001 + 0010 (idempotent) | `purge.py` `require()` on `/api/documents/{name}/purge` | `IngestPanel` purge button |
| `documents.govern` | 0013 (Phase A WPA-1; granted to Administrators + holders of `documents.purge`) | `documents.py` `require()` on PATCH `/api/documents/{name}/governance`, POST `.../reviewed`, GET `.../governance/owner-candidates` | `IngestPanel` Govern button + editor, owner picker |
| `policies.manage` | 0014 (Phase A WPA-3; admin_only, granted to Administrators) | `policies.py` `require()` on GET/PUT `/api/admin/policies*` | `ModelsScreen` Appliance policies card |
| `agent.create` | 0001 (activated Phase B WP-B1) | `agents.py` `require()` on POST/PATCH `/api/agents*` + ceiling ≤ creator | Agent Studio (WP-B3) |
| `agent.run` | 0001 (activated Phase B WP-B1) | `agents.py` `require()` on list/run/run-status; run = min(ceiling, invoker) | Agent Studio (WP-B3) |

UI gating is a **convenience layer only** — hides controls the server
would refuse. Enforcement is always the server-side `require()` /
membership check; Parts 2–10 of the suite re-prove that every run.

### Seeded but deliberately unenforced (14) — NOT gaps

Wireframe capabilities seeded in 0001 (the wireframe is the spec; UI
and DB must never drift) whose features are Bucket C / future phases.
They are intentionally present so group-permission assignments survive
the features landing later.

| Slug | Awaiting |
|---|---|
| `query.history.export` | conversation export (future) |
| `query.feedback` | thumbs up/down feedback (future) |
| `query.history.admin` | admin view of any user's history (future) |
| `prompt.use`, `prompt.create.personal`, `prompt.create.org`, `prompt.create.system`, `prompt.test` | Prompt Library / Builder (Bucket C) |
| `source.upload.delete` | wireframe stub; the shipped capability became `documents.purge` (Phase 1a D5, stricter: audited + clearance-gated). Revisit when Bucket C touches sources — either enforce or retire *via wireframe update first*. |
| `source.upload.reindex` | re-index trigger (future) |
| `agent.checkpoint.resolve`, `agent.deploy` | Checkpoints / deployed action-agents (future phase; Phase B activated only the read-only pair) |

### Referenced but unseeded (0)

None — pinned by suite Part 11.
