# RAGTiny UI (Next.js)

This app is a local-first UI layer for the Node-RED RAG backend.

## Prerequisites (Windows)

Install these first:

- Node.js LTS 22.x
- npm (comes with Node)
- pnpm via Corepack
- Git for Windows

## Local Setup (No Docker)

1. Install package manager support:
   - `corepack enable`
   - `corepack prepare pnpm@latest --activate`
2. Copy environment file:
   - `copy .env.example .env.local`
3. Edit `.env.local`:
   - `NEXT_PUBLIC_API_BASE_URL=http://localhost:1880`
   - `KULOKO_API_URL=http://localhost:8000`
4. Install dependencies:
   - `pnpm install`
5. Start dev server:
   - `pnpm dev`
6. Open:
   - `http://localhost:3000`
7. Optional health check:
   - `http://localhost:3000/api/health`

**There is no local database step.** B4 removed Prisma and next-auth, and WP6
retired SQLite — this app owns no persistence at all. Anything that used to be
`pnpm db:migrate` / `db:seed` now lives in `kuloko-api` against the
control-plane Postgres (`backend/alembic/`).

## Backend Expectation

Node-RED should run locally and expose:

- `POST /query` at `http://localhost:1880/query`
- `POST /upload` at `http://localhost:1880/upload`

The Next.js app uses proxy routes as a wrapper/BFF layer:

- `/api/query` -> Node-RED `/query`
- `/api/upload` -> Node-RED `/upload`
- `/api/health` -> environment/reachability info

## Authentication

Authentication is **not implemented in this app**. Sign-in, sessions, RBAC and
audit all live in `kuloko-api`; the UI calls it at `KULOKO_API_URL` and Caddy
routes `/api/*` there in a deployed stack. Running this app standalone gives
you no login unless a `kuloko-api` is reachable.

- Login page: `http://localhost:3000/login`
- Sessions are opaque tokens in Redis, issued by `kuloko-api` (not JWTs, not
  next-auth — both were removed in B4).

### Security Note

**There are no default credentials, by design.** The first administrator is
created once, explicitly:

```bash
docker compose -p kuloko run --rm kuloko-api python -m kuloko_api.bootstrap
```

That prints a one-time password and forces a change (plus TOTP enrolment) at
first login. Earlier revisions of this file documented a seeded `admin/password`
account; that seed no longer exists and shipping one would violate the
no-default-credentials rule.

## Scripts

- `pnpm dev` - start Next.js dev server
- `pnpm build` - production build
- `pnpm start` - run production server
- `pnpm test` - run smoke tests
