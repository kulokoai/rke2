# Kuloko — Repository Explanation (for AI ingest)

**Audience:** a separate AI system that will generate or fix code against this repo.
**Authority order when this file conflicts with live docs:**
1. `CLAUDE.md` + `AGENTS.md` (how to work)
2. `docs/Kuloko_Project_State_Handoff.md` (current branch, WP, gates, open findings)
3. Locked WP briefs under `docs/WP-*`
4. `KULOKO-ARCHITECTURE-OVERVIEW.md` (runtime architecture + diagrams)
5. This file (repo map / where-to-edit; may lag handoff state)

Use **`KULOKO-ARCHITECTURE-OVERVIEW.md`** for how the running system fits together; use **this file** for directory map, request cheatsheets, and codegen constraints.

---

## 1. What this product is

Kuloko is a **sovereign, on-premise RAG appliance** for police and public-sector customers:

- One box, one GPU, roughly 1–10 concurrent users.
- **Air-gap capable:** local self-hosted models only; **no external API calls**.
- Differentiator: trustworthy access control on classified material — hierarchical **clearance** (Protected A/B/C today) plus orthogonal **need-to-know compartments**, with strict **no-oracle (D4)** behaviour: a refusal must be indistinguishable from “does not exist.”
- Design test for every addition: **“Does a 5-user appliance need this?”** If no, do not add it.

**This repo IS the appliance.** Production deploy is only `auto/deploy.sh` on Ubuntu with k3s. `compose/` is a workstation stack and is a different product path (see §3).

---

## 2. Mental model (one paragraph)

Users hit **Traefik** at `https://query.rag.local` (or site domain). Static UI comes from **rag-ui** (Next.js). All authenticated control-plane traffic goes to **kuloko-api** under `/api/*`. kuloko-api owns auth, RBAC, clearance/compartments, document metadata, conversations, agents, faces/video APIs, and the **query/ingest gateway**. The gateway calls **Node-RED** (pipeline in `appliance/ragtiny.json`) for document conversion, embedding, Qdrant upsert, and (historically) generation; **classified retrieval** for chat increasingly runs in **kuloko-api** (`retrieval.py`) against **Qdrant**, with **Ollama** for embeddings/LLM, **sparse-embed** for BM25, **Docling** for PDF/OCR, optional **reranker**, **opencv-face**, **pre-ingest**, **kuloko-video**. State lives in **Postgres** (`kuloko-db`) + **Redis** (sessions) + **Qdrant** (vectors) + shared disk under `/mnt/data`.

```
Browser / Desktop client
        │
        ▼
   Traefik (only published ports)
        │
        ├── /*        → rag-ui (Next.js static + thin BFF leftovers)
        ├── /api/*    → kuloko-api :8000
        ├── /install  → kuloko-api (desktop installer)
        └── /grafana  → grafana (optional)
                │
                ├── Postgres (kuloko-db)  Redis  Qdrant  Ollama
                ├── Node-RED (ingest + legacy /query proxy target)
                ├── Docling (+ docling-cpu)  sparse-embed  reranker
                ├── opencv-face  pre-ingest  kuloko-video
                └── shared volume: pending/ processed/ failed/ faces/ …
```

**Critical security rule:** Node-RED `/query` and `/upload` are **not** exposed on the public ingress for end users. Traefik routes only `/api` to kuloko-api. Direct Node-RED host (`nodered.rag.local`) is operator-facing and must not become the login bypass.

---

## 3. Two deploy paths (never confuse them)

| Path | When | How | Do not |
|------|------|-----|--------|
| **Appliance** (default) | Production / server / “the box” | Source + manifests under `auto/`; run `auto/deploy.sh` on Ubuntu; `sudo k3s kubectl -n rag …` | Edit `compose/` “for parity”; deploy from Windows; install k3s on the workstation |
| **Compose workstation** | Local docker stack only when user says so | `compose/deploy.sh`, `compose/docker-compose.yml` | Retag Compose because `auto/*.yaml` changed |

**Agents / codegen:** default every change to the **appliance** path (`backend/`, `ui/`, sidecars, `auto/`). Touch `compose/` only when explicitly asked for the workstation stack.

**Git:** commit locally; **never push**. Remote is private Synciant org; humans push.

---

## 4. Repository map

| Path | Role |
|------|------|
| `auto/` | k3s manifests + `deploy.sh` + `DEPLOY.md` + `custom.conf` / profiles. **Source of truth for appliance deploy.** |
| `appliance/` | Node-RED flow JSON (`ragtiny.json`). **Do not hand-edit in place for features** — change via idempotent `scripts/patch-flows-*.cjs` that backup first. Never modify `mode.sh`, `boot-serve.sh`, `kuloko.service`, or flow JSON directly per standing rules. |
| `backend/` | **kuloko-api** — FastAPI control plane + retrieval + agents + faces/video workers. |
| `ui/` | Next.js CXO UI (Search/chat, Documents, Admin, Agents, Workflows, Faces, Prompts). Talks to `/api/*`. Use **npm** on Windows (not pnpm). |
| `scripts/` | Flow patch scripts, deploy helpers. |
| `sparse-embed/` | BM25 sparse embedding FastAPI sidecar. |
| `docling/` | Custom Docling image bits (if present beyond upstream). |
| `pre-ingest/` | Prep/runtime sidecar for workstation-prepared uploads. |
| `face-recognition/` / `auto/17c-opencv-face.yaml` | Face embedding service (OpenCV SFace path). |
| `reranker/` | Cross-encoder / rerank sidecar. |
| `video-worker/` + `auto/18d-kuloko-video.yaml` | Video moment fallback worker (optional, gated by env). |
| `compose/` | Workstation Docker Compose stack (lags appliance; separate). |
| `windows-client/` | Desktop Electron/Tauri-style client + sidecar + appliance contract docs. |
| `tests/` | Smoke, acceptance, retrieval-eval, checkpoints, k3s helpers. |
| `docs/` | **Tracked change-management record** — WP briefs, assumptions, findings, handoff. `docs/run-logs/` is gitignored evidence. |
| `knowledge-repo/` | Test fixtures / sample data. |
| `offline/` | Optional offline image mirror (~large). |
| `ci/` | Optional local checks (e..g. shell integrity); do not add SH integrity GitHub Actions. |
| `integrations/`, `connect/`, `infra/`, `release/` | Ancillary packaging / VS Code artifacts / infra notes. |

---

## 5. Appliance runtime inventory (`auto/`)

Applied by `deploy.sh` into namespace **`rag`** (unless noted).

| Manifest | Workload | Purpose |
|----------|----------|---------|
| `00-namespace.yaml` | ns `rag` | Isolation |
| `01-storage.yaml` | PVs/PVCs | `/mnt/data/*` local-path storage |
| `02-secrets.yaml` | secrets | Legacy postgres secrets (site file, often gitignored); `kuloko-secrets` managed separately |
| `03-configmaps.yaml` | config | static-files nginx, etc. |
| `05/06-nvidia-*` | GPU | RuntimeClass + device plugin (time-slicing) |
| `10-postgres.yaml` | postgres | Legacy/shared PG (Mike-era services may still use it) |
| `18-kuloko-data.yaml` | kuloko-db + redis | **Control-plane Postgres + Redis** |
| `18b-kuloko-api.yaml` | kuloko-api | Control plane API |
| `11-qdrant.yaml` | qdrant | Vector DB |
| `19-job-qdrant-init.yaml` | Job | `rag-docs` collection (dense 768 + sparse) |
| `19b-job-qdrant-classified-init.yaml` | Job | Clearance-partitioned collections |
| `19d-job-qdrant-faces-init.yaml` | Job | Face collections |
| `19c-job-kuloko-migrate.yaml` | Job | Alembic as kuloko_admin |
| `12-ollama.yaml` | ollama | Embed + chat (+ vision models as configured) |
| `21-job-ollama-pull.yaml` | Job | Pull models |
| `13-docling.yaml` / `13b-docling-cpu.yaml` | docling | GPU OCR/convert + CPU fast-pass replica |
| `14-static-files.yaml` | nginx | Serve extracted assets from shared volume |
| `15-rag-ui-deploy.yaml` | rag-ui | Next.js UI image (`ragtiny-ui` / local build, `imagePullPolicy: Never`) |
| `16-node-red.yaml` | node-red | Ingest + query flow engine |
| `17-sparse-embed.yaml` | sparse-embed | BM25 |
| `17b-pre-ingest.yaml` | pre-ingest | Prep path |
| `17c-opencv-face.yaml` | opencv-face | Face embeddings (GPU contention with ollama/docling) |
| `18c-reranker.yaml` | reranker | Optional second-stage ranking |
| `18d-kuloko-video.yaml` | kuloko-video | Video fallback when enabled |
| `30-ingress.yaml` | Ingress + Middleware + ServersTransport | Traefik routes; **cors** middleware; **query-long-timeout** ServersTransport |
| `30b-ollama-edge-auth.yaml` | Middleware + Ingress | `ollama.rag.local` behind shared secret |
| `31-gitops.yaml` | CronJob | Optional (`ENABLE_GITOPS=true`) |
| `40-monitoring.yaml` | prometheus/grafana/… | Optional (`ENABLE_MONITORING`, default on) — appliance prefers light health; do not expand into a cloud observability stack |

**Deploy ordering note (load-bearing):** Services annotate Traefik `ServersTransport` / Ingress references Middleware. `deploy.sh` must apply `30-ingress.yaml` **before** annotated Services (rag-ui, node-red, kuloko-api), then re-apply after workloads and run `kuloko_smoke_test` (API 401 + UI `/login` 200). Applying Services first yields Traefik “middleware does not exist” / “no available server.”

**GPU:** One physical GPU, time-sliced. Mode-lock (`mode.sh`) arbitrates serve vs ingest; do not invent per-service GPU schedulers. Competing consumers: ollama, docling, compreface/opencv-face, etc.

---

## 6. Control plane: kuloko-api (`backend/`)

### 6.1 Role

Single FastAPI app that is the **security boundary** for the product:

- Authentication / sessions / TOTP / password policy
- Users, groups, permission slugs, clearance, compartments
- Document registry, governance, legal hold, purge
- Conversations / chat history
- Query and ingest **gateway** (proxies/orchestrates Node-RED + classified retrieval)
- Agents, workflows, prompts, dashboard APIs
- Faces and video job queues (in-process workers)
- Audit log writes
- Desktop installer endpoints

Entry: `backend/kuloko_api/main.py`. Config: `KULOKO_*` env via `config.py`.

### 6.2 Privilege split (DB)

- **kuloko_admin** — migrate Job only (`alembic upgrade head`).
- **kuloko_api** — runtime role; table grants only.
- **`audit_log`:** INSERT/SELECT only (append-only at DB layer). Fixture cleanup of audit rows goes through `psql`, not the app.
- Soft-deactivate only; never hard-delete security-relevant rows in app code (conversations use `archived_at` / `deleted_at`).

### 6.3 Auth model (locked)

- Opaque session tokens in **Redis**, HttpOnly + Secure + SameSite=Strict cookies — **not JWTs**.
- Passwords: **argon2id**.
- TOTP: `pyotp`, secret encrypted at rest (`KULOKO_TOTP_ENC_KEY`).
- Rate limit / lockout via Redis.
- **No default credentials.** First admin via `python -m kuloko_api.bootstrap` (deploy runs this once).

### 6.4 Permission slugs

**Single source of truth:** `backend/kuloko_api/seeds.py`, originally extracted from `docs/Kuloko_UI_Prototype_v2_1.html`. UI and DB must never invent slugs elsewhere. Examples: `query.run`, `query.history.view`, `documents.*`, `compartments.manage`, `groups.manage`, …

### 6.5 Important modules

| Module | Responsibility |
|--------|----------------|
| `routers/auth.py` | login, totp, logout, me, password |
| `routers/gateway.py` | authenticated query/ingest bridge |
| `retrieval.py` | **classified_retrieve** — clearance collections + compartment filters; used by chat/agents |
| `compartments.py` / `rbac.py` | membership, effective clearance, guards |
| `agent.py` | research agent loop (top-k RAG; **not** full-corpus scan/aggregation) |
| `faces.py` + `routers/faces.py` + `face_queue.py` | face ingest/search jobs |
| `video_*` | optional video moments path |
| `audit.py` | append-only audit helper |
| `sessions.py` | Redis sessions |
| `document_identity.py` | per-upload identity (WP-AC2) |
| `query_filters.py` | filter pushdown helpers (WP-AC1) |
| Alembic `backend/alembic/versions/` | schema evolution; prefer idempotent column/table guards on re-deploy |

### 6.6 Router surface (illustrative)

Mounted under `/api/…` (exact paths in each router): auth, users, groups, classifications, compartments, documents, ingestion, finalize, gateway/query, conversations, agents, workflows, prompts, faces, legal_holds, purge, audit_log, dashboard, preferences, policies, models, prep, installer, ollama_edge.

Internal/callback paths used by Node-RED must remain **cluster-internal** (not Traefik-published) where designed that way.

---

## 7. UI (`ui/`)

- **Next.js App Router** + React. Product shell: sidebar chrome, Search/chat (`KulokoChatShell`), Documents, Admin (users/groups/compartments/audit/models), Agents, Workflows, Faces, Prompts, Dashboard.
- Auth: session cookie against kuloko-api; permission-gated nav (`query.history.view` for saved chat history, etc.).
- Chat history: sidebar list + **All searches →** (`/chat?history=1`) opens Conversations sheet (rename / archive / delete). No bulk “clear all.”
- Build: Docker image imported into k3s; `imagePullPolicy: Never`.
- Tests: `npx tsc --noEmit`, `npx vitest run` in `ui/`. Known pre-existing failure: `ui/src/__tests__/query-workspace.test.tsx` — do not “fix” it as part of unrelated work unless asked.
- **Deliberate anti-oracle UX** (do not “tidy”): absent upload cues, compartment picker omissions, identical refusal bodies, “No compartment change,” etc. Locked in `docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ.

---

## 8. Node-RED pipeline (`appliance/ragtiny.json`)

Node-RED remains the **ingest orchestration engine**. Logic migrates into kuloko-api **incrementally**, never as a big-bang rewrite.

### 8.1 Ingest (conceptual hop list)

1. Upload / landing → shared volume `pending/` (and related queues).
2. Poller → rate limits → Docling convert (GPU and/or CPU share).
3. Extract + chunk (full + fragment dual representation).
4. Dense embed via Ollama `/api/embed`; sparse via sparse-embed; upsert Qdrant with payload (`text`, `source`, `document_name`, clearance/compartment fields as patched).
5. Move to `processed/` or `failed/`; emit ingestion callbacks toward control plane / UI tracking.

Flow behaviour is heavily mutated by **`scripts/patch-flows-*.cjs`** at deploy (hybrid sparse, classified ingest/query, document tracking, chat history, timeouts, Docling routing, image ingestion, finalize, etc.). When changing pipeline behaviour:

1. Prefer a new idempotent patch script (backup timestamped JSON).
2. Wire it into `deploy.sh` patch order.
3. Do not hand-edit production flow JSON as the durable source of change.

**Sandbox gotcha:** function nodes have **no** global `fetch` / `AbortController`. Use core `http request` nodes.

### 8.2 Query path (split brain — important for codegen)

- **User-facing chat** should go **UI → kuloko-api gateway/retrieval** with clearance + compartment enforcement (no-oracle).
- Node-RED still hosts `/query` for internal/proxied use and legacy generation assembly depending on patches.
- Hybrid retrieval default: dense + BM25 sparse with Qdrant **server-side RRF**.
- Research **agent** (`agent.py`) uses classified retrieve top-k (~60); it does **not** full-scan Qdrant for counts/sums. Product asks for flexible full-corpus analytics are a **separate feature** (not implemented unless briefed).

---

## 9. Data stores

| Store | Holds |
|-------|--------|
| **kuloko-db (Postgres)** | users, groups, permissions, clearance, compartments, documents metadata, conversations, agents, workflows, audit_log, holds, … |
| **Redis** | sessions, rate limits, ephemeral locks |
| **Qdrant** | `rag-docs` and/or **classified collections** by clearance; face collections; payloads include text + ACL fields |
| **Shared disk** `/mnt/data/...` | pending/processed/failed, extracted assets, face images, models volume for Ollama |
| **rag-ui** | Mostly static UI now; do not assume Prisma/SQLite is the control plane (that era ended) |

Migrations: Alembic under `backend/alembic/`. Deploy runs migrate Job then API. Prefer idempotent migrations when columns may already exist on drifted appliances.

---

## 10. Security model (summary for codegen)

Full design: `docs/WP-AC0_AccessControl_Design.md`. Assumptions/gaps: `docs/WP-AC0_Assumptions_Confirmed.md`.

**Today (shipped C-series + AC1 pushdown direction):**

- Hierarchical clearance (Protected A/B/C) + orthogonal compartments.
- **One enforcement predicate**, reused everywhere — not one ad-hoc check per route.
- **D4 no-oracle:** unauthorized → same response as missing (typically 404 body/timing discipline on sensitive paths). Clearance 403 vs compartment 404 distinctions are documented decisions — do not “normalize” them casually.
- System groups / dangerous grants are guarded (UX2.1a-0 history).
- Hand checks use Cassie (inside) vs Alba (outside) accounts.

**Access-control redesign (WP-AC\* series, in progress on branches):** levels/labels through roles + restricted cases. Order and open gaps live in the handoff §0 — **read it before changing ACL code.**

**Audit assertions:** use an `id` watermark, never a `ts` window (`audit_log.ts` can lag DB clock).

---

## 11. Faces and video

- Face ingest/search: API in kuloko-api; embeddings via opencv-face service; Qdrant face collections; UI Faces panel + chat face photo turns (face turns often excluded from model history).
- GPU contention: if compreface/ollama/docling hold slices, opencv-face may stay Pending — operational, not “code broken.”
- Video: gated by `KULOKO_VIDEO_*` env / `custom.conf`; kuloko-video worker prepares moments when enabled.

---

## 12. Windows desktop client (`windows-client/`)

- Separate app that talks to the appliance over the same HTTPS contract (`docs` / `APPLIANCE-CONTRACT.md` in that tree).
- Sidecar boundary ADRs under `windows-client/docs/`.
- Installer download served from kuloko-api `/install`.
- Rebuild/redeploy of the desktop app is a **human** step after API-level bumps (`build_info.API_LEVEL`).

---

## 13. Ollama edge / coding tools

- Optional host `ollama.rag.local` protected by Traefik middleware + Kubernetes secret `ollama-edge` (Bearer).
- Used by external coding harnesses (e.g. VS Code / LM Studio-style clients) against appliance models — still local, not cloud.

---

## 14. Configuration surface

Precedence (highest first): **CLI env** → **`auto/custom.conf`** → **`RAG_PROFILE`** (`auto/profiles/*.conf`) → **`deploy.sh` defaults**.

Groups of knobs: Ollama parallelism/models, query timeouts/top-k, chunking, ingest inflight, Docling CPU share, chat history limits, UI memory, video flags, monitoring, backup roots. Documented in `auto/DEPLOY.md` and `auto/custom.conf.example`.

Secrets: never commit `.env` / populated secrets; never print secrets into logs.

---

## 15. Tests and gates

Compare runs to the **latest §9a record** in `docs/Kuloko_Project_State_Handoff.md`, not stale numbers in CLAUDE.md.

| Gate | Notes |
|------|--------|
| `tests/smoke_phase0.sh` | Part 1 |
| `tests/acceptance_phase1.sh` | Part 1 separate from cumulative parts 2–19 |
| `python3 tests/retrieval-eval/run_eval.py --gate` | Signal is `GATE: GREEN`, not raw count |
| `npx tsc --noEmit` / `npx vitest run` in `ui/` | One known vitest failure (query-workspace) |
| `docs/checkpoint_wp_*.sh` | Per-WP; C0 has **expected** failures by design |

**Compose vs k3s:** classic smoke/acceptance scripts use `docker exec`. Appliance verification needs kubectl/`tests/k3s` helpers — do not assume Compose counts equal k3s health.

**Discipline:** positive control before negative leak tests; trust `docs/run-logs/` tees; re-seed fixtures after Part 1 teardown; do not run checkpoints concurrent with the suite.

---

## 16. Working rhythm for codegen / fixes

1. Read brief / handoff; **locked decisions stay locked**.
2. Confirm assumptions; write `docs/WP-*_Assumptions_Confirmed.md` when doing a WP.
3. Build only locked scope.
4. Checkpoint or extend existing tests.
5. Full regression per §15.
6. Commit locally with the brief’s exact message when asked; **never push**.
7. Stop and report before the next WP.

**If a locked brief is incoherent (impossible as written): REPORT — do not invent a third design.**

**Additive only:** do not delete/rename existing services, volumes, networks, or the `rag-docs` collection without explicit human decision. Soft-deactivate > hard-delete.

**New appliance services:** own `auto/*.yaml`, Dockerfile, healthcheck, named volume, resource limits, **internal network only — no host ports**. Only Traefik publishes.

---

## 17. Request flows (cheat sheet)

### Login

`GET /login` (rag-ui) → `POST /api/auth/login` (kuloko-api) → Redis session cookie → subsequent `/api/*` authorized.

### Chat question

UI → `POST /api/...` (gateway) → classified retrieve (Qdrant + sparse + optional rerank) under user’s clearance/compartments → LLM (Ollama) → SSE/JSON answer + sources; conversation persisted if `query.history.view`.

### Document upload

UI → `/api` ingest/documents path → landing on shared volume → Node-RED poller → Docling → embed → Qdrant → document row / callbacks → Documents UI status.

### Admin RBAC change

UI Admin → `/api/groups|users|compartments|…` → audited → effective permissions on next request (session/perm resolution as implemented).

### Face search

UI Faces / chat photo → `/api/faces…` → queue worker → opencv-face → Qdrant faces collection → results filtered by ACL rules.

---

## 18. Common failure modes (for diagnosis)

| Symptom | Likely cause |
|---------|----------------|
| Traefik “no available server” / middleware missing | Ingress/Middleware/ServersTransport applied after Services, or Traefik restart race; UI backends not Ready |
| `/api/auth/me` 404 HTML | Traefik still sending `/api` to rag-ui |
| `/api/auth/me` 401 | Correct routing to kuloko-api (unauthenticated) |
| Face “recognition unavailable” | opencv-face Pending (GPU) |
| Alembic DuplicateColumn | Migration not idempotent / image not rebuilt with new migration files |
| Eval count floats | Fixture-dependent questions skipped; trust `GATE: GREEN` |
| Checkpoint “flaky” | Usually deterministic fixture/auth state |

---

## 19. What NOT to generate unless explicitly asked

- Full-corpus Qdrant scan / NL→SQL/aggregation “analytics agent” product
- Prometheus/Grafana expansion or cloud telemetry
- Message brokers beyond Redis; microservices splits
- JWT session redesign
- Hard-deletes of security objects
- Compose parity edits after appliance changes
- GitHub Actions shell-integrity workflow
- Re-wording of locked no-oracle UI strings
- Direct edits to `appliance/*.json` without patch scripts
- Push to `origin`

---

## 20. Pointer index (read these next for deep work)

| Topic | File |
|-------|------|
| How to operate in this repo | `CLAUDE.md`, `AGENTS.md` |
| Current WP / branch / gates | `docs/Kuloko_Project_State_Handoff.md` |
| Runtime architecture + diagrams | `KULOKO-ARCHITECTURE-OVERVIEW.md` |
| Deploy | `auto/DEPLOY.md`, `auto/deploy.sh` |
| Access control design | `docs/WP-AC0_AccessControl_Design.md` |
| Security audit | `docs/Kuloko_Security_Audit_2026-10-02.md` |
| UX anti-oracles | `docs/WP-UX2_DesignAudit_Kickoff.md` |
| Control plane README | `backend/README.md` |
| UI | `ui/README.md` |
| Desktop contract | `windows-client/docs/APPLIANCE-CONTRACT.md` |
| Retrieval eval | `docs/retrieval-evaluation.md` |
| GPU issues | `auto/GPU-TROUBLESHOOTING.md` |

---

## 21. One-line “where do I change X?”

| Want to change… | Start here |
|-----------------|------------|
| Auth / RBAC / compartments API | `backend/kuloko_api/routers/*`, `rbac.py`, `compartments.py` |
| Search ACL / retrieval | `backend/kuloko_api/retrieval.py`, `query_filters.py`, gateway |
| Chat UI / history | `ui/src/components/chat/*`, `ui/src/components/chrome/SidebarHistory.tsx` |
| Ingest pipeline stages | `scripts/patch-flows-*.cjs` + deploy patch order; Node-RED env in `deploy.sh` |
| k8s service / probe / resources | `auto/<nn>-*.yaml` + `deploy.sh` set env/resources |
| Traefik routes / timeouts | `auto/30-ingress.yaml`, `30b-ollama-edge-auth.yaml` |
| DB schema | `backend/alembic/versions/`, models in `models.py` |
| Permission slugs | `backend/kuloko_api/seeds.py` only |
| Face pipeline | `faces.py`, `routers/faces.py`, `auto/17c-opencv-face.yaml` |
| Agent behaviour | `backend/kuloko_api/agent.py`, `routers/agents.py`, UI agents screens |
| Workstation-only stack | `compose/` **only if user asked** |

---

*Generated as a durable AI-ingest map of the Kuloko appliance repository. Prefer handoff + locked briefs for “what is true this week.” Prefer this file for “how the parts fit.”*
