# Kuloko — Functional Architecture Overview

**Current as of 2026-11.** Describes the **appliance** (k3s / `auto/deploy.sh`), not the older NextAuth + SQLite BFF era.

| Companion doc | Use for |
|---------------|---------|
| `explanation.md` | AI-ingest map: repo layout, where to change code, standing prohibitions |
| `CLAUDE.md` / `AGENTS.md` | How to work in this repo |
| `docs/Kuloko_Project_State_Handoff.md` | Branch, WP progress, gate numbers, open findings |
| `docs/WP-AC0_AccessControl_Design.md` | Locked access-control redesign |

---

## 1. System summary

Kuloko is a **sovereign, on-premise RAG appliance** for police and public-sector customers: one box, one GPU, ~1–10 users, **air-gap capable** (local models only; no cloud APIs).

Its product differentiator is **trustworthy access control** on classified material:

- Hierarchical **clearance** (Protected A/B/C today)
- Orthogonal **need-to-know compartments**
- Strict **no-oracle (D4)** behaviour — a refusal must look like “does not exist”

**Design test for every addition:** “Does a 5-user appliance need this?” Explicitly out of scope: cloud telemetry, microservices sprawl, brokers beyond Redis, heavyweight observability stacks as the product answer (healthchecks + dashboard badges are preferred).

**This repo is the appliance.** Production path: `auto/deploy.sh` on Ubuntu → k3s namespace `rag`. `compose/` is a separate workstation stack; do not treat it as production parity.

---

## 2. Architecture diagram

```mermaid
flowchart TB
  user([Browser / Desktop client])

  subgraph edge["Traefik — only published ports"]
    ig_ui["query.rag.local /* → rag-ui"]
    ig_api["query.rag.local /api/* → kuloko-api"]
    ig_install["/install → kuloko-api"]
    ig_graf["/grafana → grafana"]
    ig_ollama["ollama.rag.local → ollama + edge auth MW"]
  end

  user -->|HTTPS| edge

  UI["rag-ui<br/>Next.js UI"]
  API["kuloko-api<br/>FastAPI control plane"]

  ig_ui --> UI
  ig_api --> API
  ig_install --> API

  UI -->|cookie session /api| API

  subgraph control["Control plane data"]
    PG[("kuloko-db Postgres")]
    RD[("Redis sessions")]
  end

  API --> PG
  API --> RD

  subgraph pipeline["Ingest / ML plane"]
    NR["node-red<br/>ragtiny.json"]
    DOC["docling + docling-cpu"]
    OLL["ollama<br/>embed + LLM"]
    SP["sparse-embed BM25"]
    RR["reranker"]
    FACE["opencv-face"]
    VID["kuloko-video"]
    PRE["pre-ingest"]
    QD[("Qdrant<br/>docs + faces + classified")]
    DISK[("shared volume<br/>/mnt/data")]
  end

  API -->|gateway / callbacks| NR
  API -->|classified_retrieve| QD
  API --> OLL
  API --> SP
  API --> RR
  API --> FACE
  API --> VID

  NR --> DOC
  NR --> OLL
  NR --> SP
  NR --> QD
  NR --> DISK
  DOC --> DISK
  PRE --> DISK
```

**Security boundary:** end users never call Node-RED `/query` or `/upload` on the public ingress. Traefik sends `/api` only to **kuloko-api**. Node-RED remains the ingest engine and an internal query target; clearance and compartment enforcement for chat belong in the API (`retrieval.py` / gateway).

---

## 3. Deploy topology

| Stack | Orchestrator | Entry | When to use |
|-------|--------------|-------|-------------|
| **Appliance** | k3s | `auto/deploy.sh` on the Ubuntu server | Production / the box — **default for all code changes** |
| **Workstation** | Docker Compose | `compose/deploy.sh` | Local/dev when explicitly named |

Agents and humans: edit source + `auto/` for appliance work. Do **not** retag Compose because an `auto/*.yaml` changed. Do not deploy the appliance from a Windows checkout.

**Config precedence:** CLI env → `auto/custom.conf` → `RAG_PROFILE` (`auto/profiles/*.conf`) → `deploy.sh` defaults.

**Traefik CRDs:** Middleware (`cors`) and ServersTransport (`query-long-timeout`) live in `auto/30-ingress.yaml`. Deploy applies them **before** Services that annotate them; smoke test checks `/api/auth/me` → 401 and `/login` → 200.

---

## 4. Component inventory

| Service | Role | Manifest |
|---------|------|----------|
| **Traefik** (k3s) | TLS edge; only host ports | `30-ingress.yaml`, `30b-ollama-edge-auth.yaml` |
| **rag-ui** | Next.js CXO UI | `15-rag-ui-deploy.yaml` |
| **kuloko-api** | Auth, RBAC, documents, gateway, agents, faces/video workers | `18b-kuloko-api.yaml` |
| **kuloko-db** | Control-plane Postgres | `18-kuloko-data.yaml` |
| **redis** | Opaque sessions, rate limits | `18-kuloko-data.yaml` |
| **node-red** | Ingest (+ internal query) flow | `16-node-red.yaml` ← `appliance/ragtiny.json` + patches |
| **qdrant** | Dense + sparse vectors; classified collections; faces | `11-qdrant.yaml` + init Jobs `19` / `19b` / `19d` |
| **ollama** | Embeddings + chat (+ vision as configured) | `12-ollama.yaml` + pull Job `21` |
| **docling** / **docling-cpu** | PDF/OCR convert (GPU + CPU fast-pass) | `13-docling.yaml`, `13b-docling-cpu.yaml` |
| **sparse-embed** | BM25 sparse vectors | `17-sparse-embed.yaml` |
| **reranker** | Optional second-stage ranking | `18c-reranker.yaml` |
| **opencv-face** | Face embeddings (SFace) | `17c-opencv-face.yaml` |
| **pre-ingest** | Prep/runtime for prepared uploads | `17b-pre-ingest.yaml` |
| **kuloko-video** | Video moment fallback (optional) | `18d-kuloko-video.yaml` |
| **static-files** | nginx over shared extracted assets | `14-static-files.yaml` |
| **postgres** (legacy) | Older shared PG where still present | `10-postgres.yaml` |
| **grafana / prometheus / …** | Optional monitoring | `40-monitoring.yaml` |

Images for control-plane and UI are typically built locally and loaded into k3s (`imagePullPolicy: Never`). One physical GPU is **time-sliced**; Ollama, Docling, and face services contend — the mode-lock (`mode.sh`) arbitrates serve vs ingest.

---

## 5. Control plane (kuloko-api)

**Stack:** FastAPI, SQLAlchemy, Alembic, Redis sessions, argon2id, TOTP.

**Privilege split:**

- Migrate Job runs as **kuloko_admin**
- Runtime API runs as **kuloko_api** with per-table grants
- `audit_log` is **INSERT/SELECT only** (append-only at the DB)

**Auth (locked decisions):**

- Opaque Redis session tokens; HttpOnly + Secure + SameSite=Strict cookies — **not JWTs**
- No default credentials; first admin via `python -m kuloko_api.bootstrap` (deploy runs once)
- Permission slugs seeded from `kuloko_api/seeds.py` (wireframe is the slug spec)

**Major responsibilities:**

| Area | Modules / routers |
|------|-------------------|
| Auth / users / groups | `routers/auth.py`, `users.py`, `groups.py`, `security.py`, `sessions.py` |
| Clearance / compartments | `classifications.py`, `compartments.py`, `rbac.py` |
| Documents / ingest / finalize | `documents.py`, `ingestion.py`, `finalize.py`, `governance.py`, `legal_holds.py`, `purge.py` |
| Query gateway + ACL retrieval | `routers/gateway.py`, `retrieval.py` (`classified_retrieve`), `query_filters.py` |
| Chat history | `routers/conversations.py` (archive/soft-delete) |
| Agents / workflows / prompts | `agent.py`, `routers/agents.py`, `workflows.py`, `prompts.py` |
| Faces / video | `faces.py`, `face_queue.py`, `video_*` |
| Audit / dashboard | `audit.py`, `routers/audit_log.py`, `dashboard.py` |

**Ingress:** `query.rag.local/api/*` → Service `kuloko-api:8000`.

---

## 6. UI (rag-ui)

**Stack:** Next.js App Router, React. Talks to **kuloko-api** under `/api/*` (session cookie). It is **not** the system of record for users/documents/RBAC anymore.

**Primary surfaces:**

| Route area | Function |
|------------|----------|
| `/` / `/chat` | Search / RAG chat (`KulokoChatShell`), streaming answers, sources, history sidebar |
| `/chat?history=1` | Full Conversations sheet (rename / archive / delete) — “All searches →” |
| `/login` | Credentials (+ TOTP / forced password change) |
| `/documents` | Upload hub, ingest status, document details / hold / governance |
| `/faces` | Face search / ingest UI |
| `/agents` | Agent Studio |
| `/workflows` | Workflow Builder (deploy may be stubbed per WP) |
| `/prompts` | Prompt library / builder |
| `/admin/*` | Users, groups, compartments, audit, models |
| `/dashboard/*` | Usage / system metrics (permission-gated) |
| `/profile` | Preferences |

History requires `query.history.view`; without it chat runs in memory-only mode.

**Deliberate anti-oracle UX** (do not “fix” as polish): locked wordings and omitted cues in `docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ.

---

## 7. Ingest pipeline (Node-RED)

Durable flow source: **`appliance/ragtiny.json`**, mutated at deploy by idempotent **`scripts/patch-flows-*.cjs`**. Do not hand-edit production behaviour into the JSON as the change vehicle; add a patch script and wire it in `deploy.sh`.

**Conceptual path:**

1. UI/API accepts upload → bytes land on shared volume (`pending/` and related queues).
2. Node-RED poller rate-limits → **Docling** convert (GPU and/or CPU share; OCR retry paths).
3. Extract + chunk (dual full + fragment representation).
4. **Ollama** dense embed + **sparse-embed** BM25 → **Qdrant** upsert with ACL/document payload fields (as patched).
5. Move to `processed/` or `failed/`; emit callbacks so kuloko-api / Documents UI stay honest.

Optional legs: image ingestion, classified collection routing, document versioning/tracking, finalize/reconcile, pre-ingest prep, video worker when enabled.

**Node-RED sandbox:** function nodes have no global `fetch` / `AbortController` — use `http request` nodes.

---

## 8. Query / retrieval path

```mermaid
sequenceDiagram
  participant U as UI / Desktop
  participant A as kuloko-api
  participant Q as Qdrant
  participant S as sparse-embed
  participant O as Ollama
  participant R as reranker

  U->>A: POST /api/... (authenticated query)
  A->>A: session + clearance + compartments
  A->>O: embed question
  A->>S: sparse embed (hybrid)
  A->>Q: classified_retrieve (pushdown filters)
  opt rerank
    A->>R: rerank candidates
  end
  A->>O: generate (or stream)
  A-->>U: answer + sources (no-oracle filtered)
```

- **Hybrid default:** dense + sparse with Qdrant **server-side RRF**.
- **ACL:** clearance partitions / pushdown + compartment post-checks; one enforcement predicate reused across surfaces (see WP-AC0 / AC1).
- **Research agent** (`agent.py`): top-k classified RAG loop — **not** a full-corpus scan/aggregation engine.
- Node-RED `/query` may still participate as an internal generation/proxy target depending on gateway wiring; **user auth and ACL must not depend on exposing it publicly.**

---

## 9. Data stores

| Store | Contents |
|-------|----------|
| **kuloko-db (Postgres)** | Users, groups, permissions, clearance, compartments, documents metadata, conversations, agents, workflows, audit_log, holds, … |
| **Redis** | Sessions, lockouts, short-lived coordination |
| **Qdrant** | Document chunks (hybrid vectors), clearance collections, face collections |
| **Shared disk** `/mnt/data/...` | pending / processed / failed, assets, face images, Ollama model store |
| **Audit** | Append-only; assert with `id` watermarks, not `ts` windows |

Schema evolution: `backend/alembic/versions/`. Soft-deactivate preferred over hard-delete.

---

## 10. Access control (product architecture)

**Shipped baseline (C-series):** groups bundle permission slugs + clearance ceiling + compartment grants. Documents carry clearance and optional compartments. Unauthorized reads refuse without leaking existence (D4).

**Redesign in progress (WP-AC\*):** levels/labels through roles + **restricted cases**; design locked in WP-AC0. Implementation order and open gaps: handoff §0 and `WP-AC0_Assumptions_Confirmed.md`.

**Hand-check pattern:** Cassie (entitled) must **see**; Alba (outside) must see **nothing** she is not entitled to — including identical empty/refusal bodies.

---

## 11. Faces, video, desktop, Ollama edge

| Capability | How it fits |
|------------|-------------|
| **Faces** | kuloko-api queues → opencv-face → Qdrant faces; UI Faces + chat photo turns; GPU scheduling is the usual ops failure mode |
| **Video** | Gated by `KULOKO_VIDEO_*`; kuloko-video prepares moments when enabled |
| **Windows client** | `windows-client/` — same HTTPS `/api` contract; installer via `/install`; see `APPLIANCE-CONTRACT.md` |
| **Ollama edge** | `ollama.rag.local` + Traefik middleware + `ollama-edge` secret for local coding harnesses |

---

## 12. Configuration & ops surfaces

- Site tuning: `auto/custom.conf` (+ example), hardware profiles `auto/profiles/`
- Nightly backup/retention cron installed by deploy (see `auto/DEPLOY.md`)
- Operator access to internal services: temporary localhost forwards (socat pattern in `CLAUDE.md`) — do not re-add LAN routes for Qdrant/Ollama/Docling/Node-RED on the public gateway
- Logs: `kubectl -n rag logs deploy/<name>`; DB: `kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko`

---

## 13. Verification gates (architecture relevance)

Gates prove the security story and regression surface. Numbers live in handoff **§9a**, not in this file.

| Gate | Role |
|------|------|
| `tests/smoke_phase0.sh` | Foundation smoke |
| `tests/acceptance_phase1.sh` | Broader acceptance (Part 1 vs parts 2–19 tallies) |
| `tests/retrieval-eval/run_eval.py --gate` | Retrieval leak/quality; trust `GATE: GREEN` |
| UI `tsc` + `vitest` | Front-end; one known pre-existing failure in query-workspace |
| `docs/checkpoint_wp_*.sh` | Per-WP security/UX checkpoints |

Compose-oriented scripts use `docker exec`; appliance verification needs kubectl / `tests/k3s` helpers.

---

## 14. Evolution rules (keep the architecture coherent)

1. **Additive and reversible** — soft-deactivate; one ACL predicate reused everywhere.
2. **Node-RED stays** until logic is migrated into kuloko-api incrementally; flow changes only via patch scripts.
3. **New appliance services:** own `auto/` manifest, Dockerfile, healthcheck, named volume, resource limits, **internal network only**.
4. **Never push** from agent sessions; never rewrite git history that docs cite by SHA.
5. **Locked no-oracle UX and deliberate omissions** are load-bearing — not bugs to tidy.

---

## 15. Where logic lives (quick index)

| Concern | Primary location |
|---------|------------------|
| HTTP API / ACL / retrieval | `backend/kuloko_api/` |
| UI screens | `ui/src/app/`, `ui/src/components/` |
| Ingest orchestration | `appliance/ragtiny.json` + `scripts/patch-flows-*.cjs` |
| k8s wiring | `auto/*.yaml`, `auto/deploy.sh` |
| BM25 / faces / video / prep / rerank | sibling service dirs + matching `auto/17*`–`18*` manifests |
| Desktop | `windows-client/` |
| Security design record | `docs/WP-AC0_*`, `docs/Kuloko_Security_Audit_*.md` |

For an AI coding against this tree, prefer **`explanation.md`** for “where to edit” and this file for “how the runtime fits together.”
