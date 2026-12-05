# backend/ — kuloko-api (Phase 0 control plane)

FastAPI control plane, built WP2. Follows the pre-ingest sidecar pattern:
slim image, compose healthcheck, `depends_on: service_healthy`, internal
network only — Caddy is the only service that publishes ports (it will front
`/api/*` in WP5).

## Layout

- `kuloko_api/config.py` — pydantic-settings; everything from `KULOKO_*` env
  vars injected by Compose from `compose/.env`. No secrets in code or images.
- `kuloko_api/models.py` — SQLAlchemy 2 models; `alembic/versions/0001_*` is
  the authoritative DDL (keep in sync by hand).
- `kuloko_api/seeds.py` — **single source of truth for permission slugs**
  (extracted from `docs/Kuloko_UI_Prototype_v2_1.html`), system groups, and
  classification stubs. Migration 0001 seeds from here. Never add slugs
  anywhere else.
- `kuloko_api/audit.py` — `audit()` helper. Own short transaction per row;
  never fails the request. Append-only is enforced by DB grants, not by code.
- `kuloko_api/sessions.py` — Redis opaque-token session store groundwork
  (WP3 wires it to `/api/auth/*`). Not JWTs — decided, do not relitigate.
- `kuloko_api/main.py` — app entrypoint; `/healthz` (PG + Redis checks);
  OpenAPI docs only when `KULOKO_ENV=dev`.

## Privilege split (matters)

Two containers, one image:

- `kuloko-api-migrate` (one-shot) runs `alembic upgrade head` as
  **kuloko_admin** — tables are owned by the admin role.
- `kuloko-api` (long-running) runs as the **kuloko_api** DB role and never
  receives the admin password. It holds per-table grants only; on
  `audit_log` that is INSERT/SELECT — no UPDATE/DELETE — so the audit trail
  is append-only at the database layer.

## Auth (WP3)

- `routers/auth.py` — `/api/auth/login` (→ `totp_required` challenge when
  enabled), `/totp`, `/logout`, `/me`, `/password` (enforces
  `must_change_password`, revokes all sessions, re-issues), `/totp/enroll` +
  `/totp/enroll/verify` (secret encrypted at rest with KULOKO_TOTP_ENC_KEY).
- `security.py` — argon2id hashing (timing-safe dummy verify for unknown
  users), Fernet TOTP-secret encryption, password policy (min 12 chars).
- `ratelimit.py` — Redis lockout: 5 failures/15 min per user (20 per IP),
  15 min lock doubling to 1 h. Counters reset on success.
- Every auth event is audited: auth.login.success/.failure, auth.lockout,
  auth.logout, auth.totp.enrolled, user.password.changed.

## First admin (no default credentials, ever)

    docker compose -p kuloko -f docker-compose.yml -f docker-compose.alongside.yml \
      run --rm kuloko-api python -m kuloko_api.bootstrap [--username NAME]

Refuses if an Administrators member exists. Password comes from
KULOKO_BOOTSTRAP_PASSWORD (min 12 chars) or is generated and printed once;
either way the first login forces a change.

## Operating notes

- Migrations re-run on every `up` via the one-shot; at head it is a no-op
  (idempotence is a smoke-test assertion).
- Smoke test users (`smoketest*`, non-admin, reset each run) are created by
  `tests/wp3_auth.py`.
