# Kuloko Appliance — Reference Architecture & Requirements
### What I would recommend if we were starting from scratch, knowing everything we know now

**Date:** July 4, 2026
**Written for:** Mub Rogers — deliberately plain-language, minimal jargon
**Purpose:** A yardstick. Not a proposal to rebuild anything — a clean statement of the target so every future decision ("should we add X?") can be checked against it. Where the current build already matches, I say so. Where it doesn't, I say that too.

---

## 1. What the product actually is (the sentence that governs everything)

Kuloko is a **single physical box** a regulated organization plugs into its own network, so that a **small team (roughly 1 to 10 concurrent users)** can ask questions of their own sensitive documents and data, with cited answers, **without any of that data ever leaving the building**.

Every architecture decision below follows from that sentence. The failures of the last few months came from designing for a different sentence — "a cluster platform that scales to many nodes" — which is a fine product, but not this one. When in doubt, re-read the sentence.

**The governing design test:** *Does a 5-user appliance need this?* If the answer is no, it doesn't go in — no matter how good the engineering is.

---

## 2. Design principles (five of them, in priority order)

**P1 — Sovereignty is the product.** Data never leaves the box; the box works with no internet connection at all (updates arrive as signed bundles). Any feature that requires calling out — cloud APIs, telemetry, license phone-home — is disqualified by default.

**P2 — One box, boring parts.** Every component must be justifiable to a police IT manager in one sentence, installable by `docker compose up`, and recoverable by one person following a printed runbook. Complexity is the enemy: each moving part is something a customer's under-resourced IT department must keep alive for five years.

**P3 — One front door.** Exactly one component decides who may do what. Every request — from the browser, from a scheduled job, from a future agent — passes through it, gets identity-checked, permission-checked, and written to the audit log. Nothing else is reachable. Security features are meaningless without this; it is the foundation everything sits on.

**P4 — The GPU is the scarcest resource; manage it explicitly.** One 24 GB GPU serves everyone. The system must arbitrate it deliberately (as the mode-lock already does) rather than letting services fight over it.

**P5 — Ship value, not infrastructure.** Engineering time goes to things a customer can see in a demo: login, cited answers, access control, reports. Infrastructure work is only justified when it unblocks one of those.

---

## 3. The reference architecture — nine boxes

Think of the appliance as nine boxes on one machine. Seven are off-the-shelf; only two are ours to write.

```
                        ┌─────────────────────────────┐
  User's browser ─────► │  1. CADDY (web front door)  │
                        └──────────────┬──────────────┘
                                       │  everything goes through here
                        ┌──────────────▼──────────────┐
                        │  2. KULOKO API (our code)   │◄── the ONE enforcement point:
                        │  identity · permissions ·   │    login, roles, audit,
                        │  audit · pipeline logic     │    and the RAG pipeline itself
                        └──┬──────┬──────┬──────┬─────┘
                           │      │      │      │
                ┌──────────▼─┐ ┌──▼───┐ ┌▼────┐ ┌▼──────────┐
                │ 3. POSTGRES│ │4.REDIS│ │5.MIN│ │ 6. OLLAMA │
                │ system of  │ │sessions│ │ IO │ │ runs the  │
                │ record     │ │+ queue │ │files│ │ AI models │
                └────────────┘ └───────┘ └─────┘ └─────┬─────┘
                           ┌────────────┐  ┌───────────▼───┐
                           │ 7. QDRANT  │  │ 8. DOCLING    │
                           │ vector     │  │ document      │
                           │ search     │  │ reader/OCR    │
                           └────────────┘  └───────────────┘
                        ┌─────────────────────────────┐
                        │  9. KULOKO UI (our code)    │  the web app users see
                        └─────────────────────────────┘
```

**Box by box, and why:**

1. **Caddy** (web server / TLS). Terminates HTTPS, routes every request to the API or the UI, and nothing else. One config file. *(Mandated by your own specs; currently in place.)*

2. **Kuloko API** — *ours, in Python/FastAPI.* The brain and the bouncer in one. It knows who you are (login, TOTP), what you're allowed to do (groups and permissions), records everything (audit log), **and contains the pipeline logic**: receive a document → send it to Docling → chunk it → embed it via Ollama → store it in the right Qdrant collection; receive a question → search Qdrant → assemble context → ask Ollama → return a cited answer. Greenfield, this pipeline is a few hundred lines of ordinary, testable Python living here — not in a separate visual-flow tool. *(This is the biggest divergence from the current build — see Section 6.)*

3. **PostgreSQL** — the system of record. Users, groups, permissions, audit log, prompt templates, report metadata, and — for the BI feature — the imported crime/tariff datasets themselves. One database technology for everything structured. *(A MUST in your specs; absent from the current build.)*

4. **Redis** — login sessions (so a deactivated user is cut off instantly) and the job queue for background work like ingestion. Tiny, boring, reliable. *(A MUST in your specs; absent.)*

5. **MinIO** — file storage that behaves like a filing cabinet with permissions: original uploaded documents, generated reports and PDFs. *(A MUST in your specs; absent.)*

6. **Ollama** — runs the AI models locally: one embedding model, plus a small admin-curated catalog of chat models the user can pick from. *(In place today.)*

7. **Qdrant** — the vector search engine. **One instance, one collection per security classification** (Unclassified, Protected A, B, C). The API decides which collections a user's search may touch, based on their clearance. Separate collections rather than tags-inside-one-collection, because a routing bug then fails safe. *(Qdrant is in place; the per-classification split is Phase 1a.)*

8. **Docling** — turns PDFs and Office documents into clean text, including OCR of scans, fronted by the pre-ingest router your team built (born-digital PDFs skip the heavy path). *(In place, and genuinely good work.)*

9. **Kuloko UI** — *ours.* The web application in the v2.1 wireframe: login, query with citations, prompt library, ingestion, admin. Talks only to the Kuloko API. *(A UI exists; it needs login and the admin screens — this is Phase 0.)*

That's the whole thing. Nine containers plus a couple of one-shot setup jobs. Everything on one encrypted disk (ZFS on the shipping hardware), backed up by one script to one external target the customer controls.

---

## 4. What is deliberately NOT in the architecture (and why)

This list matters as much as the boxes, because each item is a place drift can re-enter.

**Kubernetes / K3s.** Kubernetes answers "how do I run software across many machines that might fail independently?" The appliance is one machine. On one box, Kubernetes adds a networking layer, a scheduling layer, a storage abstraction, and an upgrade treadmill — while solving nothing. Your team lived this: weeks on device plugins, CNI modes, and runaway pods, all invisible to customers. The specs never asked for it; the June migration to Compose was the correction. *A future rackmount/cluster tier can revisit this — as its own product decision, not a default.*

**A monitoring stack (Prometheus, Grafana, Loki).** That's tooling for teams operating fleets. The appliance needs: a health check per container, the Admin Dashboard status badges from the wireframe, and logs on disk that support can read. If a service is down, Docker restarts it; if the box is sick, the dashboard shows red. That's the appliance-grade answer.

**A visual flow engine as the application core.** Covered in Section 6 — the pipeline belongs in reviewable, testable code inside the API.

**Cloud anything.** No cloud LLM fallback, no SaaS auth, no hosted analytics. (Microsoft Entra ID SSO is a legitimate *later* integration because it runs on the customer's network — but local accounts + TOTP ship first, since some target customers run air-gapped.)

**Microservices for our own code.** Two pieces of our code — API and UI — not eight. Splitting further multiplies deployment surface without benefit at this scale.

**70B-class models on this hardware tier.** A 70B model needs ~40 GB of VRAM; the box has 24. The appliance ships with excellent small models (7–8B class) and the marketing must match. Bigger models are the upsell for a bigger-GPU tier, not a promise on this one.

---

## 5. Requirements, restated plainly, mapped to phases

**Phase 0 — the foundation (in flight, workplan drafted).** Named user accounts with password + TOTP. Groups carrying permissions. Every action audit-logged, unauditable-by-anyone. One authenticated front door in front of the whole pipeline; no side entrances. Postgres/Redis/MinIO deployed. *Exit: nothing on the box responds to anyone the system can't name, and there's a screen proving it.*

**Phase 1a — the trust story.** Data classified at ingestion (Protected A/B/C); searches physically restricted to collections at or below the user's clearance; a failed attempt leaves an audit trail. Model picker with an admin-curated catalog. *Exit: a Protected-A-only user demonstrably cannot retrieve Protected-B content.*

**Phase 1b — the value story (completes POC Release 1).** Prompt Library and Builder per wireframe. Structured-data reports: import a PRIME RMS extract into Postgres, run curated, human-verified report templates (free-form natural-language-to-SQL as a labelled beta), get narrative + charts. Save and share reports inside the organization, classification-respected, with PDF export. *Exit: the small-police-agency demo end to end.*

**Phase 2 — Release 2.** A purpose-built lightweight workflow engine inside the API (steps in Postgres, a worker loop, human-checkpoint states), the Workflow Builder and Checkpoints screens on top, Agent Studio packaging. Customs-broker flow as the anchor, ending at *human*-initiated send. *Node-RED is not the vehicle for customer-facing workflows.*

**Non-functional requirements, the short honest list:** 1–10 concurrent users; first response token inside a few seconds on the curated models; ingestion is background work that never blocks querying (the mode-lock governs this); nightly encrypted backup with a tested restore runbook; update = load signed bundle, `docker compose up`; a fresh box reaches first-login in under an hour from the printed runbook; survives power loss without corruption.

---

## 6. The honest comparison: current build vs. this reference

| Area | Reference says | Current build | Verdict |
|---|---|---|---|
| Orchestration | Docker Compose | Compose (K3s disabled June 30) | ✅ Matches — after an expensive detour, corrected |
| Front door / TLS | Caddy | Caddy | ✅ Matches |
| Models | Ollama, curated small models | Ollama (single model wired) | ✅ Base matches; catalog is Phase 1a |
| Vector search | Qdrant, per-classification collections | Qdrant, one collection | ⚠️ Split is Phase 1a |
| Document reading | Docling + pre-ingest router | Same | ✅ Matches — keep as-is |
| Retrieval quality | Hybrid search, dual indexing, citations | Mike's pipeline does all of this | ✅ The *logic* is genuinely good |
| **Pipeline home** | **Inside the API, as code** | **Node-RED visual flows** | ❌ The one structural divergence left |
| System of record | PostgreSQL | UI on SQLite; no Postgres | ❌ Phase 0 fixes |
| Sessions/queue | Redis | Absent | ❌ Phase 0 fixes |
| File storage | MinIO | Absent | ❌ Phase 0 fixes |
| Identity/RBAC/audit | Core requirement | Entirely absent | ❌ Phase 0 fixes |
| Monitoring | Health checks + dashboard badges | (nothing heavier crept in) | ✅ Hold this line |

Read the verdict column and the picture is clear: **the destination is the current direction.** Phase 0 closes four of the five red rows. The remaining one — where the pipeline lives — gets handled the gradual way:

**The Node-RED plan, in one paragraph.** Node-RED was the right rapid-prototyping tool and the pipeline inside it is sound engineering. But as a permanent core it can't be code-reviewed, unit-tested, or exposed to customers, and every change needs the patch-script ritual. We don't rip it out; Phase 0's gateway step quietly makes it an internal detail behind a stable interface (`/api/query`, `/api/ingest`). From there, pipeline logic migrates into the API **one piece at a time, only when a Phase 1 feature touches it anyway** — starting with the cross-classification search routing, which must be new code regardless. Each migrated piece is verified against the working Node-RED behavior before the old path is retired. No big bang, no confrontation, and Mike's logic is *ported with credit*, not discarded.

---

## 7. So what do you do with this document?

Three things. **First**, use Section 4 and the design test (*does a 5-user appliance need this?*) as your veto when anyone — Mike, Paul, or Claude Code — proposes adding a component. **Second**, use Section 6's table with Mike: it shows his pipeline engineering praised and preserved, the specs he co-signed being honored, and exactly one structural question on the table, with a gradual answer already designed. **Third**, proceed with the Phase 0 workplan unchanged — this document doesn't alter a line of it; it explains *why* it's the right work. The architecture you'd get from a blank sheet today is the one Phase 0 is building toward.
