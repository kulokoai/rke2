# Kuloko Phase 0 Workplan — Control Plane Build (for Claude Code)

**Date:** July 4, 2026
**Objective:** Build the authenticated application control plane the ratified architecture mandates — FastAPI backend (`kuloko-api`), PostgreSQL, Redis, MinIO, local accounts + TOTP, Groups & Permissions, audit log — and make it the single enforcement point in front of Node-RED / Qdrant / Ollama. UI gains real login, User Management, Groups & Permissions, and Audit Log screens per wireframe v2.1.
**Environment:** `~/kuloko/compose/` on MUBAI (WSL2 Ubuntu 24.04). All work deploys in **alongside mode** (`:8443`) until acceptance; serve-mode cutover is the final step. The single-GPU mode-lock (`mode.sh`) is untouched by this phase.
**Out of scope (Phase 1):** classification collections, model catalog, prompt library, SQL reports, sharing. The Phase 0 schema is designed so those bolt on without migration pain.

---

## Operating principles (these go in CLAUDE.md, verbatim intent)

1. **Additive, never destructive.** No edits to Mike's flow JSONs except via idempotent patch scripts (`scripts/patch-flows-*.cjs` pattern) that take a timestamped backup first (`appliance/ragtiny.json.bak-<name>-<ts>`). No deleting or renaming existing services, volumes, or the `rag-docs` collection. When Mike re-engages, everything he built still runs exactly as he left it.
2. **The pre-ingest sidecar is the template.** New services enter Compose the way `pre-ingest/` did: own directory, own Dockerfile, healthcheck, `depends_on` with `condition: service_healthy`, named volume.
3. **Alongside mode until proven.** Demo and test at `https://query.rag.local:8443/`. Serve-mode Caddy config changes only in WP7 after the acceptance suite passes.
4. **Git discipline even with push on hold.** All Phase 0 work on a local branch `phase0-control-plane`; commit at the end of every work package with the WP number in the message. This is the audit trail for the Mike conversation.
5. **Every work package ends with its smoke test passing and the previous ones re-run.** Claude Code should maintain `tests/smoke_phase0.sh` cumulatively.
6. **Secrets in `.env`, never in compose files or code.** Generate on first setup (`openssl rand`), file mode 600, `.gitignore`d.
7. **WSL hygiene:** all file work on ext4 (`~/`), never `/mnt/c` / `/mnt/d`; K3s stays disabled.

---

## Work packages

### WP0 — Scaffolding and ground rules (½ session)

Create the branch; write `CLAUDE.md` at repo root containing the operating principles above plus a one-page map of the stack (container names, ports, flow file in use, mode-lock explanation, "never touch" list: `mode.sh`, `boot-serve.sh`, `kuloko.service`, Mike's flow JSONs directly). Create `backend/` directory skeleton and `tests/smoke_phase0.sh` stub. Capture a baseline: `docker compose ps` output and a successful end-to-end query via the existing UI, saved to `tests/baseline.md` — this is the "we didn't break anything" reference.

**Exit test:** existing stack still healthy; baseline recorded; branch exists.

### WP1 — Data services into Compose (1 session)

Add three services to `docker-compose.yml`:

| Service | Image | Volume | Notes |
|---|---|---|---|
| `postgres` | `postgres:16-alpine` | `pgdata` | DB `kuloko`, app role `kuloko_api` (not superuser). Internal network only — **no host port mapping** (Adminer/psql via `docker compose exec` when needed). |
| `redis` | `redis:7-alpine` | `redisdata` | `requirepass` from `.env`; internal only. |
| `minio` | `minio/minio` | `miniodata` | Console not exposed to LAN in Phase 0; bucket bootstrap job creates `reports`, `exports`, `uploads`, `system` (the four-bucket plan from the March architecture work). |

All with healthchecks, restart policies, and resource limits consistent with the existing stack's sizing style. Nothing consumes them yet.

**Exit test:** `docker compose ps` shows 14 healthy containers; `pg_isready`, `redis-cli -a ... ping`, and `mc ls` succeed from inside the network; **no** new ports answer on the LAN IP.

### WP2 — `kuloko-api` skeleton (1–2 sessions)

FastAPI service in `backend/`, built on the pre-ingest sidecar pattern. Contents: settings via pydantic-settings from `.env`; SQLAlchemy 2 + Alembic with migration 0001 (schema below); structured JSON logging; `/healthz` (checks PG + Redis reachability); an `audit()` helper that writes append-only rows; OpenAPI docs enabled only when `KULOKO_ENV=dev`.

**Schema (migration 0001)** — designed forward-compatible with Phase 1:

- `users` — id (uuid), username, display_name, email, password_hash (argon2id), totp_secret (encrypted at rest with a key from `.env`), totp_enabled, is_active, must_change_password, created_at, last_login_at
- `groups` — id, name, description, is_system (protects `All Users`, `Administrators`)
- `group_members` — group_id, user_id
- `permissions` — slug (pk), description, admin_only — **seeded from the wireframe's permission-slug list** (e.g., `query.run`, `query.history.admin`, `ingest.upload`, `users.manage`, `groups.manage`, `audit.view`, …; Claude Code extracts the full set of ~28 from `Kuloko_UI_Prototype_v2_1.html` so UI and DB never drift)
- `group_permissions` — group_id, permission_slug
- `audit_log` — id (bigserial), ts, actor_user_id (nullable for anonymous/failed logins), action, target_type, target_id, ip, user_agent, detail (jsonb), success. Append-only: the app role gets INSERT/SELECT, **no** UPDATE/DELETE grants.
- Forward-compat stubs (empty tables, no logic): `classifications` (seeded `UNCLASSIFIED`, `PROTECTED_A/B/C`), `group_classifications`, `data_sources`, `model_catalog`. Costs nothing now; saves Phase 1 migrations.

Sessions live in **Redis** (opaque token in an HttpOnly, Secure, SameSite=Strict cookie; server-side session record with user_id, created, expiry, idle timeout), not in Postgres and not JWTs — instant revocation matters more than statelessness on an appliance.

**Exit test:** container healthy in Compose; `alembic upgrade head` idempotent; `/healthz` green; seed script creates system groups + permission slugs.

### WP3 — Identity: login, TOTP, sessions, bootstrap (1–2 sessions)

Endpoints: `POST /api/auth/login` (username+password → if TOTP enabled, returns challenge state; `POST /api/auth/totp` completes it), `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/password` (self-service change; enforces `must_change_password`). TOTP via `pyotp`, provisioning URI + QR delivered once at enrolment (`POST /api/auth/totp/enroll`). Rate limiting on login (Redis counters: per-user and per-IP lockout with backoff). A CLI (`python -m kuloko_api.bootstrap`) creates the first admin with a forced password change — no default credentials, ever.

Audit events: `auth.login.success`, `auth.login.failure`, `auth.lockout`, `auth.logout`, `auth.totp.enrolled`, `user.password.changed`.

**Exit test (scripted):** bad password → 401 + audit row; 6 rapid failures → lockout + audit row; good login without TOTP where required → challenge, not session; full login → cookie works on `/api/auth/me`; logout revokes immediately.

### WP4 — RBAC and admin CRUD (1–2 sessions)

A `require(permission_slug)` FastAPI dependency resolving the user's effective permission set (union across groups, Redis-cached, cache invalidated on any group/membership change). Admin endpoints, all audited:

- `GET/POST/PATCH /api/users`, `POST /api/users/{id}/deactivate`, `POST /api/users/{id}/reset-totp`, `POST /api/users/{id}/reset-password` (issues temp password + `must_change_password`)
- `GET/POST/PATCH/DELETE /api/groups` (system groups undeletable), `PUT /api/groups/{id}/members`, `PUT /api/groups/{id}/permissions` (admin_only slugs grantable only to `Administrators` — mirrors the wireframe's greyed-out checkbox)
- `GET /api/audit` — filterable (actor, action, date range, success), paginated, read-only, behind `audit.view`

**Exit test:** a `standard` user hitting `/api/users` → 403 **plus** an `authz.denied` audit row (the wireframe's "unauthorised access attempt" event, now real); deactivated user's live session dies on next request.

### WP5 — Gateway enforcement: put the pipeline behind auth (2–3 sessions, the fiddly one)

This is where the control plane becomes real. Two sub-steps:

**5a — Proxy the pipeline.** `kuloko-api` gains `POST /api/query` (requires `query.run`) and `POST /api/ingest/upload` (requires `ingest.upload`), which validate, audit (`query.run` with question-hash + latency; `ingest.upload` with filename/size/checksum), and forward to the existing Node-RED HTTP endpoints internally, streaming responses back. Node-RED flows are **not modified** for this — the backend calls the same endpoints the UI calls today. Timeouts and error mapping (Node-RED down → clean 503, audited).

**5b — Close the side doors.** In alongside-mode Caddy: route `/*` → UI and `/api/*` → `kuloko-api` **only**; remove/disable direct LAN routes to Qdrant, Ollama, Docling, pre-ingest, and the Node-RED admin UI from the alongside listener (Node-RED admin remains reachable for Mub/Mike via `docker compose exec`/SSH tunnel, documented in CLAUDE.md — don't strand the operators). Verify no container publishes a host port except Caddy. This is the R1 prerequisite: segregation later is only as strong as this step.

**Exit test:** unauthenticated `POST :8443/api/query` → 401; authenticated user without `query.run` → 403 + audit; with permission → grounded cited answer identical to baseline; `curl` from the Mac to Qdrant/Ollama/Node-RED via `:8443` and via any host port → connection refused / 404. Baseline end-to-end from WP0 re-run **through the new path**.

### WP6 — UI: login + admin screens, off SQLite (3–4 sessions, largest)

Work in `ui/` (pnpm). Scope: *(Correction, WP7: the `warpnotes.md` referenced here never existed on the box — `ui/Dockerfile` + `ui/README.md` are the build reference; the pnpm version is pinned in the Dockerfile via corepack.)*

1. **Login screen** per wireframe (password → TOTP step), session cookie handling, idle-timeout redirect, "Sign out".
2. **Session-aware chrome:** user chip (name/role) from `/api/auth/me`; nav items hidden without the matching permission slug.
3. **User Management, Groups & Permissions, Audit Log screens** built to the v2.1 wireframe against the WP4 APIs. The wireframe is the spec — Claude Code builds to the mock, including the permission-slug checklist with admin-only entries disabled.
4. **Query and ingestion screens rewired** to `/api/query` and `/api/ingest/upload` (the WP5 gateway) instead of Node-RED-direct.
5. **SQLite retirement:** whatever the UI persists locally today (conversation history, settings — Claude Code inventories this first) moves behind `kuloko-api` endpoints into Postgres, keyed to the authenticated user. Inventory first, migrate second — this is the step most likely to surface surprises, so it's sequenced last within WP6.

**Exit test:** full click-through in alongside mode: login (with TOTP) → query with citations → admin creates a user in a limited group → that user logs in, sees only permitted nav, gets 403-styled denial on an admin URL → both actions visible in the Audit Log screen. UI container has no SQLite file in use.

### WP7 — Hardening, acceptance suite, demo, cutover (1–2 sessions)

Consolidate all exit tests into `tests/acceptance_phase0.sh` (runnable in one command — this becomes the regression gate for Phase 1). Add: security headers at Caddy, CSRF posture check (SameSite=Strict + custom-header requirement on state-changing calls), dependency audit (`pip-audit`, `pnpm audit`), backup/restore drill for `pgdata` (document in `compose/BACKUP.md`), and a **demo script** (`DEMO.md`) — the 10-minute walkthrough for Mike and Paul: login → TOTP → cited query → user/group admin → live audit trail → side-door curl failing. Then serve-mode cutover: apply the same Caddy routing to the primary listener, reboot, confirm `kuloko.service`/`boot-serve.sh` bring everything up healthy.

**Exit criterion (Phase 0 done):** acceptance suite green on serve mode after a full reboot; no service reachable without an authenticated, role-checked request; Login / Users / Groups / Audit live per wireframe.

---

## Sequencing, effort, and session budget

| WP | Deliverable | Claude Code sessions (est.) | Risk |
|---|---|---|---|
| 0 | Scaffolding, CLAUDE.md, baseline | 0.5 | Low |
| 1 | PG + Redis + MinIO in Compose | 1 | Low |
| 2 | kuloko-api skeleton + schema + audit | 1–2 | Low |
| 3 | Login/TOTP/sessions/bootstrap | 1–2 | Low-Med |
| 4 | RBAC + admin CRUD | 1–2 | Low-Med |
| 5 | Gateway enforcement + side-door closure | 2–3 | **Med-High** — Caddy routing + streaming proxy + not breaking the working pipeline |
| 6 | UI login/admin screens + SQLite retirement | 3–4 | **Med-High** — unknowns in the existing UI's persistence |
| 7 | Acceptance suite + demo + cutover | 1–2 | Low-Med |

Total ≈ **11–16 Claude Code sessions**. At your working pace that's roughly **2–3 weeks part-time**. WP1→2→3→4 are strictly sequential; WP6 items 1–3 can start once WP4 is done (parallel to WP5); WP6 item 4 needs WP5.

The two checkpoints where you should personally verify before proceeding: end of **WP5** (the pipeline works through the gate and the side doors are closed — this is the security claim) and end of **WP6** (the demo click-through). Everything else Claude Code can self-verify against the smoke tests.

---

## The kickoff prompt for Claude Code (session 1)

> Read CLAUDE.md, then `~/gbox2/compose/docker-compose.yml`, `COMPARISON.md`, and `kuloko-project-state.md`. We are executing Phase 0 of the attached workplan (WP0 and WP1 this session). Rules: additive only; no edits to Mike's flow JSONs or mode.sh; all new services follow the pre-ingest sidecar pattern (healthcheck, depends_on, named volume, internal-only); work on branch `phase0-control-plane`; secrets to `.env` (mode 600, gitignored); finish by running `tests/smoke_phase0.sh` and re-verifying the WP0 baseline query still works. Commit with message "WP1: data services".

(You'll adapt this per WP; the constant part is the rules sentence.)

---

## The Mike-and-Paul framing (since velocity is the point)

Position this exactly as the Compose migration was positioned: **closing documented drift to the co-signed architecture** — FastAPI, PostgreSQL, Redis, MinIO are all MUSTs in Backend Requirements v1.0 / Platform Requirements v2.x that the build never delivered. Nothing of Mike's is modified; his pipeline runs unchanged behind the new gate, and the branch history shows every change. Paul gets a demo asset out of WP7: a login-to-audit-trail walkthrough is the first thing that looks like a *product* to a police-agency prospect rather than a pipeline. That's the meeting where Phase 1a (Protected A/B/C segregation) gets ratified — with the enforcement point already built and demonstrable.
