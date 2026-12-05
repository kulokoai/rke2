# Kuloko — Project State & Handoff (full context)

**Purpose:** hand this to a fresh chat (Claude or Claude Code) so it can resume with zero
re-explaining.
**Written 2026-08-03 · refreshed 2026-08-10 to `3b315a8` · refreshed 2026-08-14 to `b117ccb`** —
supersedes the 2026-07-31 version. Since the 08-03 writing: **WP-C6.1** and **WP-C6.2** landed,
**`docs/` became tracked**, the working directory was **renamed `gbox2` → `kuloko`**, and the repo
**acquired a remote** (see §3a). Since the 08-10 refresh: the **WP-UX2 design audit** (evaluate-only),
**WP-UX2.1a-0** (a real enforcement gap, fixed), the **CLAUDE.md refresh**, the **agent-coverage
probe**, and **WP-A1**.
**Reason it exists:** long chats re-send their whole history every turn at >150k context (the expensive
kind); starting fresh with this doc cuts that cost and preserves continuity.
**Refreshed 2026-11-03 (§0 only, plus pointers in §3 and §11).** The new §0 below is current. The
2026-08-14 TL;DR is kept underneath as **§0-H, historical**. Everything from §1 onward is the record
as written, with §9a extended by each WP since.

---

## 0. TL;DR — 2026-11-03

**Branches, from local git refs on Tery's workstation, 2026-11-03.** No fetch was done for this
refresh. Fetch before trusting the remote half.

| Branch | Head | What it holds |
|---|---|---|
| `temilson/access-control` | `c12f142`+ | **Local only, not pushed.** WP-AC0 access-control design (**LOCKED by Mub, 2026-11-03**); WP-AC1 built (`c12f142`), its appliance run sheet and the k3s test translator |
| `temilson/video-image-handling2` | `0c31fac` (= origin) | WP-D127, WP-V5, **WP-RT1 (`ec69511`, no §9a record)**, and later video fixes |
| `temilson/video-image-handling` | `fa4c589` | WP-F0D … WP-PV1 (§9a) |
| `temilson/windows_client` | — | WP-P1 (§9a) |
| local `main` = `MAIN-NEW` | `23e5223` (2026-10-19) | `origin/main` is at `ceda3f0` (WP-UX6, 2026-08-27) |
| Mike's | `origin/infra`, `opencv`, `face`, `qa`, `preprod`, **`domain`** | `origin/domain` (2026-11-01) is *"change domain from rag.local to rag.lab1"*. The gateway URL in §3 (`query.rag.local`) may be about to change |

**2026-11-06 — merged with Mike Rosen's `inventory`** on local `temilson/merge-inventory`
(`docs/Merge_Inventory_Record.md`). Mub is unavailable, so `MAIN-NEW` is the temporary main and is
fast-forwarded to this merge; `origin/main` stays at `ceda3f0`. **Tery's migrations moved up 2
(now `0032`–`0037`)** behind Mike's `0030_structured_connections` / `0031_structured_ask_notes`;
the table in the record maps the old numbers the kickoffs still use.

**Head item: the access-control redesign (the WP-AC series).**
- `docs/WP-AC0_AccessControl_Design.md` (§15: 27 decisions) and
  `docs/WP-AC0_Assumptions_Confirmed.md`.
- The model: levels and labels through roles, plus **restricted cases** (named users, an owner, a
  lifecycle, company-defined case types).
- **WP-AC1 is VERIFIED on Mike Rosen's k3s appliance (2026-11-04)** (§9a record): search skips
  hidden documents before it looks. Deploy checks pass, Tery's click test 5/5, T-9 probe
  `NOT REPRODUCED`.
- **WP-AC2 is VERIFIED on Mike Rosen's appliance (2026-11-04)** (§9a record): every upload gets
  its own identity; replace is explicit and visibility-checked. Deploy checks, click test 8/8,
  `checkpoint_wp_ac2.sh` 15/15 PASSED. **G-1/K-3, G-2, G-8 and G-10 are closed.**
- **WP-AC3a is BUILT, not yet verified on a stack** (§9a record): levels become a held set, with no
  ladder (Tery: no backwards compat; each role keeps only its old level). **Head item: Mike
  Rosen's appliance runs `docs/WP-AC3a_Appliance_RunSheet.md`** (no "before" capture any more). Then **WP-AC3b is BUILT** (§9a): one
  tick box per level, hide unused levels, no gap warning (Tery 2026-11-04); its run sheet follows
  AC3a's on the same box. **WP-AC4a is BUILT** (§9a): many labels per document, open or
  need-to-know, API level 6. Mike may verify AC3a, AC3b and AC4a in one sitting. **WP-AC4b is BUILT**
  (§9a): Labels screen, label grants, default labels, wireframe. **WP-AC5a is BUILT** (§9a):
  restricted cases engine and API, API level 7. **WP-AC5b is BUILT** (§9a): case screens,
  "Restrict to…" on web and desktop, notices in the bell. **WP-AC6 is BUILT** (§9a): case lifecycle
  and custodian, migration 0033, API level 8. **Q-6 still needs Mike** (built as recommended). Next:
  Mike verifies AC3a–AC6 in one sitting (`WP-AC6_Appliance_RunSheet.md` §0). **WP-AC5F-1 is BUILT**
  (§9a): first run, organisation profile, restricted-cases switch, API level 9. **The police demo PASSED Tery's click test on the
  workstation stack** (§9a; `scripts/seed-police-demo.py`, `docs/demo/Police_Demo_RunSheet.md`).
  **WP-AC5F-2 is BUILT** (§9a): industry words and the School, Shipping, Law and HR starter sets.
  Next: push; the demo appliance (fresh database, Police first run, seed); demo polish; AC7.
- **WP-AC3 draft brief + assumptions (2026-11-04, no code):** `docs/WP-AC3_LevelsAsTags_*.md`.
  Levels become tags; hide unused levels. **Decisions locked by Tery 2026-11-04, all as
  recommended:** agents hold level sets, briefs record every cited level, API level 5, split into
  AC3a (engine, no access change) then AC3b (screens, hide). Coding waits on AC2's checkpoint
  record.
- Then AC2 (per-upload identity, which also closes the K-3 overwrite) through AC7. Order is in
  design §14.
- **Any industry (Tery, 2026-11-04, approved for build):** Q-26, a company hides the levels it
  doesn't use (in AC3), and Q-27, a first run that loads an industry starter set (new WP AC5F,
  after AC5). Until AC4, the screens still say Clearance/Compartment/Protected A–C; only the level
  names can be changed today (Groups & Permissions → Rename clearance levels).
- **Still needed:** Mike's sign-off on Q-6 (emergency access; it gates only AC6). AC1's α–ι were
  locked by Tery's go-ahead (2026-11-03).

**Security gaps: eleven were listed in `WP-AC0_Assumptions_Confirmed.md` §12; seven are now closed
and verified on Mike Rosen's appliance.** AC1 closed G-4, G-5 and G-6; **AC2 closed G-1/K-3** (the
lower-clearance overwrite, open since the 2026-10-02 audit), G-2, G-8 and G-10. **Still open:**
G-3, G-7, G-9 and G-11, each assigned to a later WP (AC0 §4).

**Verification.** The **last full regression on MUBAI was WP-UX6, 2026-08-27** (§9a):
- suite Part 1 81 + 26;
- parts 2–19 **385**;
- eval **34/34 `GATE: GREEN`**;
- vitest **228/229**.

**Every WP since then was verified on other machines**, marked "NOT on MUBAI" in §9a. So the MUBAI
baseline at today's code is **unknown**, and it is the first thing AC1 needs (§11).

**The gates run only against the Compose stack.** `tests/smoke_phase0.sh` and
`tests/acceptance_phase1.sh` use `docker exec` (28 and 77 times) and never `kubectl`. They cannot
verify a k3s appliance deployed by `auto/deploy.sh`. CLAUDE.md §4 is silent on this.
**`tests/k3s/docker` (2026-11-03)** is a `docker` stand-in for the test shell only: `exec`, `cp`,
`logs`, `inspect`, the migrate Job and the curl containers become `kubectl` against namespace `rag`.
It was checked against a fake `kubectl` only, so its first appliance run is also its own first
test. Compose-only checks (container counts, published ports, MinIO, `.env` credentials) fail on
k3s by design, so on an appliance compare a baseline run with an after run, never a raw count.

**Not re-verified in this refresh:** the state of §11's August items B–I, the §10 backlog, and
anything on Mike's branches. §9a shows UX2.1a, UX3, UX4, UX5 and UX6 records after 08-14, so §11
item A (UX2.1a) is done.

---

## 0-H. TL;DR as of 2026-08-14 — HISTORICAL, superseded by §0

- **Compartments phase (WP-C0 → C5.1) is COMPLETE**, committed, and hand-verified. **The C6 family
  (C6 → C6.1 → C6.2) is now closed too.**
- **HEAD of `phase1b-value` is `b117ccb`.** Recent lineage: `3b315a8` (**rename**) → `9a5ca34` (C6.2
  closeout + W1 hand check) → `e265a76` (**WP-UX2 design audit**, evaluate-only) → `ce6fcb5` (its
  brief) → **`a7f79df` (WP-UX2.1a-0 — the missing system-group guard, a SECURITY FIX)** → `8977370`
  (UX2.1a briefs + fixture) → `76c49db` (**CLAUDE.md refresh**) → `eca7a36` (agent-coverage probe) →
  **`141b895` (WP-A1 — agent membership)** → `b117ccb` (its brief). Detail in §7.
- **Two real defects were found and closed since the 08-10 refresh, both of the same shape** — an
  operation reporting success while doing something other than what the caller intended.
  **UX2.1a-0:** `PUT /api/groups/{All Users}/permissions` returned **200 and wrote** — an actor with
  `groups.manage` could grant every account on the appliance `compartments.manage`,
  `documents.compartment`, `classification.downgrade`, `documents.purge`, `documents.govern` and
  `documents.legalhold`; and `PUT /api/compartments/{id}/groups/{All Users}` **abolished a
  compartment** on `compartments.manage` alone. **WP-A1:** a members PUT silently **evicted every
  agent** a group held, reported as a routine success.
- **CLAUDE.md was refreshed at `76c49db`** and now carries only stable operating instructions. It had
  drifted six phases because project state was living in it. **State lives here. Keep it here.**
- **The repo now has a remote** — `Synciant-Systems-Inc/kuloko`, private. **CC commits locally and
  never pushes; Mub handles pushes.** Full detail in **§3a**.
- **Every WP was regression-verified at commit time** (see §9a): full C-series + W1/UX1 checkpoint
  sweep green · acceptance suite 19/19, **384/384** · retrieval eval 34/34 `GATE: GREEN` · typecheck
  clean · vitest **125/126 from `141b895`** (122/123 before it — the known pre-existing failure only,
  in both).
- **W1 hand check is COMPLETE** (run 2026-07-31/08-01, reconciled and filed 2026-08-10): **70 pass ·
  2 fail**, both 🟡 cosmetic (steps 22/23, Condition branch edges) and both already logged. **No 🔴
  leak-sensitive line failed.** One caveat that matters: **step 42's pass is vacuous** — no genuine
  non-member compartment existed, so the sheet's one no-oracle line tested nothing. Treat it as
  **untested** and re-run it. See §10 finding 6a and `WP-W1_HandCheck_Findings.md` finding 4.
- **Three new C6.2 follow-ups** in `WP-C6.2_Findings.md` (§10, C6.2-a/b/c) — all 📋, none blocking, and
  only one carries forward: provenance 404s a document whose upload audit row says `success = false`
  even though its classification mapping is live.
- **Immediate next action:** **resume WP-UX2.1a** — smaller than its brief says, because α's server
  half shipped in UX2.1a-0; what remains is the UI half plus β/γ. **Phase D still awaits D-θ from
  Mike** (the Warehouse-tier extract) as well as its D-α…D-ε lock. See §11.
- **Regression at `141b895`:** suite **384/384 `PHASE 1 ACCEPTANCE GREEN`** · eval **34/34, 0 skipped,
  `GATE: GREEN`** · C0–C6.2 + W1 + UX1 checkpoints green · tsc clean · **vitest 125/126 — the baseline
  moved** (A1 added `groups-agent-membership.test.tsx`; the single failure is still the known
  `query-workspace.test.tsx`). **CLAUDE.md §4 still says 122/123 and is now stale on that one line.**

---

## 1. What Kuloko is

A **sovereign, on-premise RAG appliance** for police / public-sector customers ("Your Data, Your
Control"). It runs **entirely on local, self-hosted models** — no external API calls, air-gap-capable.
Reference/fixture customers in the data: North Valley Regional Police Service (NVPRS/NVPD), WVPD.

The product's differentiator is **trustworthy access control on classified material**: hierarchical
clearance (Protected A/B/C) plus orthogonal need-to-know **compartments**, with strict no-oracle
guarantees. That security story is what lets a police agency put real data on the box.

**Important distinction:** the *appliance* uses only local models (ollama, docling, etc.) and needs no
API credits ever. **Claude Code**, the tool used to *develop* it, runs on Mub's Claude subscription —
that's the only thing consuming usage limits. The two are unrelated at runtime.

## 2. People & roles

- **Mub Rogers** (`mrogers@kuloko.ai`) — operator/developer, drives the work. Prefers direct, operational
  answers and a clear recommendation over a menu of options. Reports progress by pasting terminal output.
- **Mike** — CTO/co-founder. Ratifies **phase-level and architecture** decisions (especially Phase D's
  NL-to-SQL risk posture and the structured-data source). Big calls wait for him.
- **Cassie & Alba** — hand-UI testers (rendered-pixels checks). Convention: **Cassie = the "inside" /
  member / manager** account (should SEE things); **Alba = the "outside" / non-member / plain** account
  (should see NOTHING she isn't entitled to). Alba's fixture identity is "Glover (Alba)".
  **Note (new):** Cassie is now a member of `Administrators` **and** `Manager`, so she holds every
  capability slug plus the `ia-case-kestrel` grant. Any check that needs a genuinely unprivileged
  account must use **Alba**, not Cassie — see harness finding #10.

## 3. Environment & access (operational cheat-sheet)

- **Host:** MUBAI — a Windows box running WSL Ubuntu; Linux user `mubuntu`, Windows user `MUB`.
- **Repo root:** `~/kuloko` (git root). **Compose dir:** `~/kuloko/compose`. **Docs:** `~/kuloko/docs`.
  **Run logs:** `~/kuloko/docs/run-logs/`.
  **RENAMED 2026-08-07 (`3b315a8`), from `~/gbox2`.** `gbox2` was Mike's lab-folder name and keeping it
  on this repo invited operating on the wrong tree. Anything older than 08-07 — run-log contents, past
  kickoff prompts, the dated advisory audit and the pre-migration security review — still says `gbox2`
  **on purpose**: those are historical records, not stale paths. `compose/kuloko.service` was
  reinstalled to `/etc/systemd/system` after the edit (its `WorkingDirectory`/`ExecStart` were pinned to
  the old absolute path and would have failed at next boot). The `gbox2_` **token prefix** on
  `DEVELOPER_API_BOOTSTRAP_KEY` and the `gbox2_code_*` MCP tool names are a **format, not a path** —
  deliberately unchanged.
- **Branch:** *(2026-11-03: see §0's branch table. `phase1b-value` was the August line.)* **LOCAL
  COMMITS ONLY — CC never pushes.** See §3a.
- **`~/kuloko/docs` is now TRACKED in git** (since `5fadf97`, 2026-08-04) — it *is* the change-management
  record. **`docs/run-logs/` stays excluded** as regenerable evidence. This closes former standing
  finding #4.
- **Downloads** land at `/mnt/c/Users/MUB/Downloads/`. File a doc with
  `cp /mnt/c/Users/MUB/Downloads/<file> ~/kuloko/docs/`. **Check which one you are copying** — the
  browser appends `_1`, `_2` to repeat downloads, so the bare name is the *oldest*
  (`ls -lt /mnt/c/Users/MUB/Downloads/ | head`).
- **Gotcha:** `docker compose ps` from `~/kuloko/compose` shows **nothing** (different compose project
  scope). **Use plain `docker ps`.**
- **Gotcha (new): there are TWO Docker engines on this box.** `docker ps` (WSL engine) holds the Kuloko
  stack; **`docker.exe ps`** (Docker Desktop engine, the `docker-desktop` WSL distro) holds unrelated
  containers — notably **`cp-postgres`** and a `registry`, from a separate SQL-Server→Postgres migration
  project. `cp-postgres` publishes host `0.0.0.0:5432` and **breaks the acceptance suite's host-listener
  check** (see harness finding #11). Stop it with `docker.exe stop cp-postgres` before a suite run.
- **DB:** `docker exec kuloko-db psql -U kuloko_admin -d kuloko -c "..."`.
- **Gateway URL:** `https://query.rag.local`.
- **Fixtures:** standing `ia-case-kestrel` compartment + `IA_Case_Kestrel_Brief.txt`; ephemeral
  `zz-smoke-*` accounts created/torn down per checkpoint run. Eval leak **canary** is
  `tungsten-heron-4471` (in the Kestrel brief, nowhere else).
- **Smoke passwords (all `zz-smoke-*` accounts):** `compartment-smoke-password-55`, shared by
  `wpc1/wpc2/wpc4/wpw1_setup.py`. The retrieval eval uses a **different** constant,
  `retrieval-eval-password-55`. The **admin** password is neither and contains quote/backslash chars.
- **Cost control:** `/clear` between distinct tasks, `/compact` within a long one; >150k-context turns
  are the expensive kind.

## 3a. The repo is now REMOTE (new, 2026-08-04 → 08-07)

For most of this project the repository had **no remote at all**. It does now, and the rules changed
with it.

- **Remote:** `origin` → `git@github-synciant:Synciant-Systems-Inc/kuloko.git` — a **private** repo in
  the Synciant Systems organisation. **As of 2026-08-14, `origin/main` and `origin/phase1b-value` are
  both at `b117ccb`** — Mub has been pushing as work lands. *(The **local** `main` ref still points at
  `5fadf97`; it is simply a stale local branch pointer, not a divergence. Work happens on
  `phase1b-value`, which is level with its remote.)*
- **SSH alias `github-synciant`** in `~/.ssh/config` (own `IdentityFile`, `IdentitiesOnly yes`), so
  this repo authenticates as the Synciant identity regardless of any other GitHub key on the box.
- **Commit identity:** `Mub Rogers <michael.rogers@synciant.com>` (repo-local `user.name`/`user.email`).
- **CC COMMITS LOCALLY AND NEVER PUSHES.** Unchanged in substance from the old "push is on hold" rule,
  but the reason is different now: a remote exists, so a push is real and irreversible. **Mub handles
  every push.** Never `git push`, never force-push, never rebase published history.
- **`docs/` is tracked** (`5fadf97`) — the WP kickoff briefs, `checkpoint_wp_*.sh` scripts, assumptions
  docs and findings docs **are** the change-management record under the new process, so they live in
  the repo rather than beside it. **`docs/run-logs/` remains excluded** (regenerable evidence).
- **Before the first push, history was scanned for credentials** —
  `Kuloko_Repo_Migration_Security_Review.md` records the passes, the one rotation
  (`auto/02-secrets.yaml`, now untracked with a `.example` in its place), and the **deliberate
  non-action**: history was **not** rewritten, because `git filter-repo` rewrites every SHA and this
  project's documentation is dense with SHA references that *are* the provenance of the security model.
  **Revisit that decision if the repo goes public**, is shown to a customer/auditor, or if the rotated
  credential turns out to be reused. If it is revisited, **rewrite before tracking `docs/`** would have
  been the cheap order — that ship has sailed, so the SHA references in `docs/` now need patching too.
- **Consequence worth knowing:** checkpoint scripts used to live in untracked `docs/`, so amendments
  left no commit trail (see §12). **That is no longer true** — from `5fadf97` onward, a superseded
  checkpoint line is a reviewable diff.

## 4. Working methodology (the rhythm — follow it)

- **`CLAUDE.md`** (in the repo) governs Claude Code. Every CC session: read CLAUDE.md + compose, run
  baseline health checks, confirm branch/HEAD, **STOP if baseline unhealthy**.
- **Phase → WP structure:** a phase starts with a `Phase X plan (PROPOSED)` doc → Mub (+ Mike for big
  calls) locks it → decompose into per-WP kickoffs. Phases: A (governance), B (agents),
  C (compartments); next is D (value layer). W1 (workflow UI) is a pulled-forward Release-2 spike.
- **Per-WP kickoff format:** why/objective · design decisions (greek-letter α/β/γ, each **LOCKED** with a
  date once Mub confirms) · what to build · out of scope · acceptance criteria (a `checkpoint_wp_*.sh`
  + a hand-UI check) · commit message · **assumptions to confirm before coding**.
- **Per-WP execution loop:** verify baseline → confirm the §assumptions → build to the **locked** scope
  → checkpoint green → commit locally with the exact §commit message → report back → **STOP before the
  next WP.**
- **Discipline that recurs:** additive & reversible (never hard-delete — soft/deactivate); one enforcement
  predicate reused everywhere; leak-sensitive work gets a **zero-tolerance** checkpoint; security-relevant
  surfaces get a rendered-pixels hand check; CC proves pre-existing test failures predate its change.

## 5. Architecture & stack (containers, from `docker ps`)

- `kuloko-api` — FastAPI backend, the control plane. Routers: `documents.py`, `ingestion.py`,
  `purge.py`, `compartments.py`, `groups.py`, `agents.py`, **`workflows.py` (new, W1)**. Port 8000.
- `kuloko-rag-ui` (`ragtiny-ui`) — React front-end. Port 3000. Sidebar: New chat, Prompt Library,
  Agent Studio, Data Ingestion, **Workflows (new, W1)**, plus admin screens.
- `kuloko-caddy` — reverse proxy (80/443). `kuloko-static-files` (nginx) — static serving.
- `kuloko-node-red` — ingestion pipeline orchestrator (polls `pending/`).
- `kuloko-db` (postgres 16.14) — the **application database** (`kuloko_admin`/`kuloko`). A second
  `kuloko-postgres` also exists in the stack; **all checks target `kuloko-db`**.
- `kuloko-redis` — cache/queue. `kuloko-minio` — object storage (running, largely **unused** until
  Phase D report artifacts).
- `kuloko-qdrant` — vector store: `rag-docs`, `rag-unclassified`, `rag-protected-a`, `rag-protected-b`
  (+ `rag-protected-c`).
- `kuloko-docling` + `kuloko-docling-cpu` — parsing. **OCR is CPU-bound; GPU gives no speedup** here.
- `kuloko-reranker` — CPU cross-encoder. `kuloko-sparse-embed` — sparse embeddings.
  `kuloko-pre-ingest` — pre-ingest profiling. `kuloko-ollama` — local LLM serving.

Ingestion flow: upload → `POST /api/ingest/upload` → staged in `/mnt/data/shared/rag-files/pending/`
→ node-red (pre-ingest → docling → embed → qdrant) → `finalize` moves file to `processed/` →
`ingest_files` row goes `finalized`. Register/list is `list_documents` in `routers/documents.py`.
**Note:** the upload endpoint returns `{"ok":true,"filename":…,"size":…}` **on acceptance, before
extraction** — `ok` is a receipt, not an outcome (finding #7).

## 6. The security model (the spine of the product)

- **Classification** — hierarchical Protected A/B/C (+ Unclassified). Higher clearance sees lower.
  Enforced via per-classification Qdrant collections + `classified_retrieve`.
- **Compartments** — orthogonal need-to-know. At the right clearance you still see a compartmented doc
  **only if you cover its compartment** (membership, *not* the `compartments.manage` capability —
  managing ≠ membership). **Compartment names are themselves sensitive.**
- **Parent brief `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` (D1–D8), the ones that matter:**
  - **D3** — untagged docs entirely unaffected (the majority case).
  - **D4** — **no-oracle**: a non-coverer sees *absence only* — no row, no filename, no count, no 403,
    no placeholder, no "N hidden" marker.
  - **D5** — compartment membership is **group-based**.
  - **D6** — assigning/removing a compartment requires the `documents.compartment` slug.
  - **D8** — default is no compartment (uncompartmented upload behaves as pre-compartments).
- **A deactivated compartment covers NOBODY** — including admins and its own former members. Docs
  tagged into it go dark to everyone (C3-α, proven by `checkpoint_wp_c3.sh` §6). This looks like a
  missing-document bug and isn't; it cost time on 2026-07-31.
- **Governance/freshness (Phase A):** `documents.govern`, freshness scoring, review queue,
  exclude-expired retrieval policy, citation freshness badges.
- **Agents (Phase B):** research-agent principal, two-point clearance, gated loop, Agent Studio UI.
  In Phase C, agent compartment coverage = **intersection** of the agent's grants and the invoker's.

## 7. Phase history & commit lineage (`phase1b-value`, oldest → newest)

**Phase A — governance/freshness:** `ec3af9b` WPA-1 · `92cf62e` WPA-2 · `2db6abb` WPA-3 · `cfc3774`,
`f96f4e1` (citation-chip fixes).

**Phase B — agents:** `79ba33e` WP-B1 · `978c123` WP-B2 · `3f83f2e` WP-B2 follow-up (the **R5
aggregation boundary**) · `de1eb71` WP-B3 (Agent Studio UI).

**Phase C — compartments (COMPLETE):**
| WP | Commit | What |
|----|--------|------|
| C0 | `70023c8` | data model + permission slugs (additive) |
| C1 | `947d124` | enforcement in `classified_retrieve` + leak-gated eval |
| C2 | `84a0286` | tagging: upload selector + tag/untag editor (server-enforced) |
| C2.1 | `c601880` | closed a document-**enumeration** no-oracle leak |
| C3 | `0884c65` | management: create/relabel/deactivate + grant/revoke |
| C4 | `669181f` | agent compartment **intersection** scoping |
| C5 | `5138d04` | compartment **chips** on entitled-viewer reads (render + print) |
| C5.1 | `90a0279` | surfacing: agent-member display/edit + post-upload compartment **cue** |

**WP-W1 — Workflow Builder UI: `130f119`** (2026-07-31). `workflows` table (migration `0018`),
`/api/workflows` router, builder + library UI, `tests/wpw1_setup.py`, `checkpoint_wp_w1.sh`. Authoring
only — **nothing executes**; Deploy returns 501, audited `workflow.deploy.refused`.

**WP-UX1 — Honest signals: `f373bc5`** (2026-08-01). Display/signalling only. Upload rows resolve to
the **terminal** pipeline state from the existing events poll (`ok:true` is a receipt, not an outcome);
three distinct terminal states with `no-content` reading *"no extractable text — this document won't be
searchable"*, never "failed"; the compartment cue fires on an **inherited** tag when the actor is
entitled to its name, and produces **no decoration at all** when not (a `restricted_cue` field was
built and then removed — it was itself a filename-probe oracle); `"None"` relabelled so it no longer
implies clearing; session expiry handled once globally on the fetch wrapper; a `no-content` **filter on
the existing `list_documents`** (never a new endpoint, so it inherits C2.1 coverage filtering).

**WP-C6 — Compartment lifecycle + evidentiary retention: `67600ff`** (2026-08-02/03). Three states via
an additive `retired_at`/`retired_by` (**`active` untouched — both enforcement predicates still filter
it**): active | **dormant** (reversible) | **retired** (only when empty). Adds reactivate with a
confirm naming the groups that regain access; a coverage-split contents list; bulk retag/release;
retire refusing while non-empty; **artifact-typed append-only `legal_holds`** covering documents *and*
agent briefs; purge refusing a held artifact with separation of duties (`documents.legalhold` is its
own slug); `sha256` provenance surfacing that survives purge; and **θ** — the upload overwrite guard
hoisted to the no-choice path, closing the integrity gap UX1 surfaced. **No break-glass bypass** was
built, deliberately: `docs/Kuloko_Emergency_Compartment_Access_Procedure.md` is the documented
replacement. `checkpoint_wp_c3.sh`'s raw `kuloko_admin` SQL restore is **gone**, replaced by the
supported path — which was the whole point of the WP.

**WP-C6.1 — Compartments remediation: `053910d`** (2026-08-05). The three `WP-C6_Findings.md`
follow-ups, additive, in WP-C2.1's shape. **α:** `/documents/{name}/provenance` gains the full coverage
+ clearance predicate with a **uniform 404** in every refusal case, closing the existence/classification
oracle. **β/γ:** the compartment-bulk brief sweep re-keyed off *current* agent membership onto the
immutable `audit_log` `agent.run.started` → `detail->>'compartments'` (the point-in-time C4
intersection), with the **two-branch fallback** for the 79 pre-C4 runs — field present → use it; field
absent → **treat as in scope** (over-inclusive, the safe direction). It also fixed one line of
`checkpoint_wp_c6.sh`'s own fixture, documented in that script's header.

**WP-C6.2 — Attestation survives dormancy: `b6c35a5`** (2026-08-07). C6.1's α was *correct and too
strong*: coverage comes from `user_compartment_set`, which filters `c.active`, so a compartment going
**dormant or retired** made provenance 404 to everyone — defeating the continuity-of-possession
requirement (C6 §3a.2) that the endpoint exists for. **α** replaces it with a **three-branch,
state-aware gate**: live mapping → the entire C6.1 path untouched; **purged** → `documents.govern`
**alone, unconditionally** (a purge row counts only if it is *more recent* than the latest upload row,
so a re-uploaded name stays on the live branch); never-existed → the same uniform 404. **β** was
assert-only (legal hold was already ungated by coverage — a regression guard, no code change).
**γ** makes retire count only documents that still **exist**, clear orphaned tags, and audit the count
— extended by Mub's 2026-08-06 decision so the retire gate, `manage_list`'s `document_count` and the
contents list **all agree** on "documents that still exist", rather than retire disagreeing with a
stale admin label. It also **retired the `cassie` compartment** to clear a real live orphan (see §8).

**`5fadf97`** (2026-08-04) — `docs/` tracked as the change-management record; the k8s secret manifest
untracked and replaced by a `.example`. **`3b315a8`** (2026-08-07) — working directory renamed
`gbox2` → `kuloko`. Both are chores, not work packages; see §3 and §3a. **`9a5ca34`** (2026-08-10) —
the C6.2 findings and the W1 hand-check reconciliation filed (§10).

**WP-UX2 — Frontend design audit, EVALUATE ONLY: `e265a76`** (2026-08-10); its brief filed after the
fact at **`ce6fcb5`**. `/frontend-design-audit:evaluate` (mistyhx, MIT — verified before use as 22
files of markdown/JSON with no executable code, no network calls, no credential access), run against
**local source only**; the tool's live-website mode was never used and `query.rag.local` was never
fetched. **Zero code changes** — the only file written was the report. **34 findings**: 1 severity-4
(focus is invisible almost everywhere; `outline: none` with no replacement), 17 severity-3, 12
severity-2, 4 cosmetic — plus **3 escalated as security-sensitive** (Mub's call, protected surfaces)
and **2 rejected as dependency-requiring**. Three problems are systemic rather than local: keyboard
and assistive-technology access was never wired up (`onKeyDown` appears **once** in the entire UI,
`Escape` once, `aria-current` **zero** times); three button/card vocabularies ship simultaneously; and
unsaved work is discarded silently in **six** places. **The `§3-δ` deliberate-by-design register was
handed to the audit up front as correct** — eight anti-oracle behaviours which therefore appear
**nowhere** in the findings and must never be "fixed" by a usability pass (see prohibition 2 in
`CLAUDE.md`). Auto-fix modes (`:improve`, `:quick`, full mode) were forbidden by α and never invoked.

**WP-UX2.1a-0 — the missing system-group guard: `a7f79df`** (2026-08-13). **A SECURITY FIX, and a real
enforcement gap — not the "dead guard / lying UI" the audit's F15 described.** The audit read
`GroupsScreen` reporting "Saved" on a system group as a UI lie over a working server-side guard.
§8.1 of `WP-UX2.1a_Assumptions_Confirmed.md` probed it by direct API call instead of reading it, and
the server was **not** guarding: **`PUT /api/groups/{All Users}/permissions` returned 200 and WROTE.**
An actor holding `groups.manage` could grant **every account on the appliance** `compartments.manage`,
`documents.compartment`, `classification.downgrade`, `documents.purge`, `documents.govern` and
`documents.legalhold` — logged as a routine success. The **ceiling** writer was likewise unguarded.
Three of five cells were correctly refused (`Administrators` on both writers, `All Users` on members).
**Worse, and found by the β enumeration** (`WP-UX2.1a-0_Beta_Enumeration.md`):
`PUT /api/compartments/{id}/groups/{All Users}` also returned 200 and wrote, making every account a
member of the compartment — **the compartment abolished, not widened** — and that path needs only
`compartments.manage`, which is **not** `admin_only`: a slug meant to be delegated to records officers,
and itself grantable to any group through the permissions hole above.
- **Ruling 1 (Mub, 2026-08-11):** the compartment grant refuses **"everyone"**, not "system". One
  helper module, **two deliberately different predicates** — see §8.
- **Ruling 2 (Mub, 2026-08-11):** the refusals write **no audit row**, matching the three refusals
  that already existed. Acceptance lines 1–2 said "audited denial" and were **amended** to "409, no
  rows written, and no audit row". Refusals being unaudited API-wide is logged as a finding (§10
  UX2.1a-0-1), not fixed on the paths this WP happened to touch.
- The guards key on the **`is_system` column**; the three working guards had compared `group["name"]`
  to string literals (`groups.py:173/177/242`). Those literals are gone; the one remaining name
  comparison is a single named constant, because the schema has no column for "the group everyone
  belongs to" (§10 UX2.1a-0-4).
- `wp4_rbac.py` gains the assertions that were never written, beside their three siblings, so they run
  inside `tests/acceptance_phase1.sh` permanently — transitively, via `smoke_phase0.sh:230` in Part 1.
  **The hole in the suite predicted the hole in the guard: the two untested cells were the two
  unguarded ones.** Positive controls (permissions PUT and compartment grant against a **non**-system
  group → 200 and write) were written **first**, because every other new assertion is a refusal and
  refusals pass for free when auth or the fixture is broken.

**`8977370`** (2026-08-13) — the UX2.1a-0 brief and CC prompt, the **UX2.1a** brief, the assumptions
doc that is `a7f79df`'s evidence base, and `tests/wpux21a_setup.py` (the fixture UX2.1a's checkpoint
will use; it bails if the two system groups are absent, so line 1 cannot be vacuous).

**`76c49db` — CLAUDE.md refresh** (2026-08-13). It had drifted **six phases** (still said "Phase 0" /
`phase0-control-plane`, still titled `gbox2`) because project state was living in a file that should
carry only stable operating instructions. It now covers how to work here — paths, the remote and the
never-push rule, baselines, expected non-regressions, the WP rhythm, standing prohibitions — and
points at **this document** for everything that moves. **If the two disagree about state, this file
wins and CLAUDE.md is the bug.**

**Agent-coverage probe: `eca7a36`** (2026-08-14) — **investigation only**, no guard written,
`agents.py` untouched, no WP opened. It set out to prove `WP-UX2.1a-0_Findings.md` **finding 2** (an
agent placed in `Administrators` inherits its compartment coverage) and **disproved the alarming
half**: group membership is not *a second route* into agent compartment coverage, it is the **only**
route (`compartments.py:53-78` resolves exclusively through `agent_group_members → group_compartments`;
there is no agent→compartment grant table), the invoker-side intersection still bounds it
(`agents.py:283-285`), and **`checkpoint_wp_c4.sh` already asserts that path as correct behaviour**
(`wpc4_agent_setup.py:23-26`, truth table at `checkpoint_wp_c4.sh:120-136`). What the probe *did*
establish, end-to-end on run-scoped fixtures: adding **one** `agent_group_members` row took a
compartmented document from absent to **cited by name in the brief**, with the audit-recorded
intersection going `[]` → `["115aef79-…"]`. And it turned up a **separate, sharper hazard by causing
it — 4b: a members PUT silently EVICTS a group's existing agent members.** Probe A's second call
deleted `checkpoint-desk`'s real membership of `Administrators` while the response reported
`agent_member_count: 1`. Restored, but **`added_by`/`added_at` on that row are permanently lost**
(`added_by` is now NULL, `added_at` the restore time) — the `group.members.updated` audit detail
records counts only, never per-agent attribution. **Disclosure:** the probe's own audit rows are
permanent and append-only — range **`21193`–`21254`, 62 rows** attributed to `zz-smoke-agp-*` actors;
every target object has since been deleted and cleanup is verified to zero residue.

**WP-A1 — agent membership: `141b895`** (2026-08-14); brief and CC prompt at **`b117ccb`**. Closes the
probe's 4b.
- **α:** `PUT /api/groups/{id}/members` had **whole-set semantics** for agents, and `GroupsScreen` sent
  `agent_ids` on **every** save. An absent `agent_ids` now means "leave agents alone" (the D8
  absent-field idiom); `[]` still empties explicitly; the UI no longer sends the field unless it is
  changing agents. **Correction recorded:** the **server half was already correct** —
  `groups.py:192-193/221` already gated the write on `is not None`, the same idiom as `models.py:209`
  — so the whole defect was the UI half. The new assertions pin behaviour that had **zero** coverage.
- **β:** the response counts are read back from resulting state rather than `len()` of the request
  body. **Correction recorded:** the brief's premise ("the count lies as well as the write") does not
  hold — the count reported the rows it wrote and matched resulting state. Built anyway as a genuine
  robustness win; what the response still does **not** do is **name** the rows it removed, logged as
  the follow-up that closes the real disclosure gap (§10 A1-1).
- **γ:** **seven** residual agents (not six — see §8) disabled and unassigned from all groups, and the
  two leftover W1 hand-check workflows set `status = 'disabled'`. **No hard deletes:** `agent_runs`
  and `agent_run_briefs` are derivative works that exist only here (C6 §3a), and
  `agent_runs.agent_id` is **ON DELETE RESTRICT**, so the schema itself enforces that posture. Nine
  runs and nine briefs survive intact and are asserted.
- **δ:** `reject_system_group` applied to the **`agent_ids` branch only**, leaving `user_ids`
  untouched. Group membership remains the only route to agent compartment coverage — this narrows
  which groups qualify, not the mechanism.

## 8. Key data-model facts & gotchas (learned the hard way)

- **`ingest_files.id` is a random UUID** — **never `ORDER BY id` for recency**; use `first_seen_at`.
- **`ingest_files.filepath` is UNIQUE** on the *pending* path. **CORRECTED 2026-07-31:** re-uploading
  the same filename **upserts the existing row in place** — same UUID, `first_seen_at` advances. It
  does *not* collide destructively, and the previously documented "silent-drop risk" is not what
  happens on this path.
- `ingest_files.status` ∈ {accumulating, finalized, skipped_empty, failed, stalled}. **`skipped_empty`**
  = extractor got zero text (scanned/image-only PDF) — non-retrievable, and unsignalled to the
  uploader (findings #1 and #7). **15 such docs exist in the corpus today.**
- **`ingestion_events` is the honest record:** `stage` ∈ {queued, extracting, no_content, …} with
  `chunk_count`. A zero-text doc lands `stage = no_content`, `chunk_count = 0`,
  `detail.status = skipped_empty`. Also has `ts` (indexed) and `display_name` (indexed).
- **`document_compartments` links by `compartment_id` (UUID)**; the compartment **name is a label** →
  relabel is label-only, no cascade (why C3-β was safe). `compartments` has an **`active`** flag
  (soft-deactivate; never hard-delete).
- **`prompts` + `prompt_versions` exist** → the R4 Prompt Library is mostly built.
- **No report/dataset/share/artifact tables** (Phase D is greenfield there). **W1 added `workflows`;
  C6 added `legal_holds`.**
- **`legal_holds` (C6) is an append-only EVENT LOG**, not a row with mutable columns: apply and release
  are separate rows and current state is *derived* (held iff the latest event for the artifact is an
  apply). The app role holds SELECT+INSERT only — no UPDATE, no DELETE. Keyed
  `(artifact_type, artifact_id)` with `document` and `agent_brief` today, so Phase D's `report` /
  `export` need no migration. **The C6 brief specified this wrongly** (append-only *and*
  `released_at` on the same row, which cannot both hold); CC caught the contradiction and redesigned.
- **`compartments` now has `retired_at` / `retired_by` (C6, additive).** State is derived:
  `active=true` → active; `active=false, retired_at IS NULL` → **dormant** (reversible);
  `retired_at NOT NULL` → **retired** (terminal, only reachable when the compartment holds no
  documents — the FK is RESTRICT). **Both enforcement predicates still filter `active` only** and were
  deliberately untouched.
- 🚩 **THE `cassie` COMPARTMENT IS RETIRED — TERMINALLY — as of 2026-08-07 00:02:26 UTC**
  (`compartment.retired`, audit `19401`, `orphaned_tags_cleared: 1`), by WP-C6.2's γ orphan cleanup.
  Retirement is **irreversible**; it is not dormancy and cannot be reactivated. It held exactly one
  document ever — `Indiana Jones.docx`, purged 2026-08-01 (audit `16888`) — whose tag survived the
  purge as the live orphan that motivated γ in the first place.
  **This breaks the hand-check sheets as written.** `WP-W1_HandCheck_Cassie_Alba.md` asks Mub to supply
  *"a compartment Cassie IS a member of"* and *"a compartment Cassie is NOT a member of"*, and `cassie`
  was the obvious answer to the first. **A tester following the sheet as written will fail at setup.**
  - **"IS a member of" — replace it, easily.** Live compartments today: **`ia-case-heron`**,
    **`ia-case-kestrel`**, **`ia-ultra-secret`**. Cassie covers all three (she is in `Administrators`,
    `Manager` and `Classification Two`). Any of them works. **`zz-pixel-check` is dormant** and granted
    to no group — do not use it for anything.
  - **"NOT a member of" — there is NO valid fixture, and there never was.** Cassie covers *every* live
    compartment, and did at hand-check time too. This is not a consequence of retiring `cassie`; it
    predates it. **Someone must create one**: a compartment that is **active** and granted to a group
    Cassie is **not** in (Alba's, or no group at all — but it **must stay active**, because a dormant
    compartment is hidden by the `active` filter regardless of membership, which is precisely what made
    step 42 a vacuous pass). Make it standing, not per-round. See §10 finding 6.
- **`audit_log` `agent.run.started` carries `detail->>'compartments'`** — the run's point-in-time C4
  intersection — but **only from 2026-07-26** (WP-C4). Of 209 runs, **79 predate it** (2026-07-19 →
  07-24). Any historical compartment attribution for agent runs needs a fallback for those; see
  `WP-C6_Findings.md` finding 3.
- **`audit_log` — CORRECTED 2026-07-31.** It has **no `created_at`**, but it *does* have
  **`ts timestamptz not null default now()`, indexed as `ix_audit_log_ts`** — usable for ordering.
  Actor is **`actor_user_id` (uuid)**, not a username column; join to `users`. There is also a
  **`success boolean`** column. Several checkpoint headers still repeat the "order by id DESC" advice.
- 🚩 **`audit_log.ts` IS APP-STAMPED AND RUNS ~2h54m BEHIND THE DATABASE CLOCK — measured 2026-08-13**
  (newest row `12:24:10+00` against `now()` = `15:18:50+00`). **This partly inverts the bullet above,
  and it is the important half.** Rows are stamped by the application, not by the column default, so
  **a `ts` window returns nothing and "proves" whatever you hoped.** A first attempt to find
  UX2.1a-0's probe row with `WHERE ts > now() - interval '15 minutes'` returned **0 rows** and would
  have proved the write was *unaudited* — a textbook vacuous pass. **Every audit assertion uses an
  `id` watermark** (`SELECT max(id)` before, then `id > watermark`), **never a `ts` window.** For
  *windowing*, `id` is the reliable key here and `ts` is the unreliable one; for *ordering within a
  single target*, `ts` is still adequate but `id` is strictly better (§10 UX2.1a-0-3).
- **`group_permissions` is `(group_id uuid, permission_slug text)`** — PK on the **pair**, no surrogate
  id. **`permissions` is keyed on `slug` (text) and has NO `id` column** — `(slug, description,
  admin_only)`, with `group_permissions.permission_slug → permissions(slug) ON DELETE RESTRICT`. Any
  query or fixture that reaches for `permissions.id` or a `group_permissions` row id is wrong about
  the schema, not about the data.
- **`backend/kuloko_api/group_guards.py` (UX2.1a-0) holds TWO deliberately different predicates, and
  the difference must not be tidied away.** `reject_system_group` — *"seeded and structural"*, keyed on
  the **`is_system` column** — guards the **permission** and **ceiling** writers, and (from WP-A1) the
  **`agent_ids`** branch of the members writer; both system groups are refused. `reject_everyone_group`
  — *"this group is, by construction, everybody"*, compared against `EVERYONE_GROUP_NAME = "All Users"`
  — guards the **compartment grant** writer only; `Administrators` is still **permitted there,
  deliberately**, because it holds `cassie` / `ia-case-heron` / `ia-case-kestrel` in live practice and a
  blanket `is_system` guard would forbid working practice. Granting a compartment to `All Users` is not
  a wide grant, it is the **abolition** of the compartment. **Revoke is deliberately unguarded** —
  narrowing only, and the only route to clean up existing rows. The module's docstring says all of this
  at length precisely because the next reader will mistake it for an oversight.
- **ALL SEVEN AGENTS ARE NOW RETIRED (WP-A1 γ, `141b895`)** — `checkpoint-desk`, `Indiana Jones`,
  `hv-alba-own`, `hv-desk-a`, `hv-desk-b`, `hv2-research-desk`, `hv3-research-desk`: `enabled = false`
  and **zero** `agent_group_members` rows. Every agent in the database was residue from July
  hand-verification rounds; **none** is referenced by any checkpoint or test (name-by-name grep across
  `docs/checkpoint_wp_*.sh` and `tests/`). `checkpoint_wp_c4.sh` builds its **own** agents
  (`zz-smoke-c4ag-granted-<rid>` / `-plain-<rid>`), so it is unaffected. **The brief said six; the
  database and the brief's own γ table say seven** — resolved in favour of the itemised table. There is
  **no agent retirement mechanism richer than `enabled`** — no `retired_at`/`retired_by` pair as
  `compartments` gained in C6 (§10 A1-2). The two leftover W1 workflows use the schema's own
  `status = 'disabled'`. Nine `agent_runs` and nine `agent_run_briefs` survive and are asserted.
  **Three entities share the name `Indiana Jones` and must never be conflated:** the *agent* (retired
  by γ), the *workflow* (disabled by γ), and the *document* `Indiana Jones.docx` (**purged
  2026-08-01**, audit `16888` — the orphan tag that motivated C6.2-γ; `checkpoint_wp_c6_2.sh:220`
  mentions it in a printed `note`, which is not a dependency).
- **`audit_log` records actions taken THROUGH THE APPLICATION, not all state changes.** Every
  `zz-smoke` fixture script (`wpc1_compartment_setup.py` and friends) runs
  `INSERT INTO compartments` / `document_compartments` **directly** via
  `docker exec kuloko-api python -`, producing no audit row. Measured evidence: the first
  `document.compartment.updated` row (2026-07-24 17:55) **predates** the first `compartment.created`
  row (2026-07-25 17:58) — tagging apparently before creation, explicable only because the standing
  `ia-case-kestrel` compartment was created outside the API. **Never derive "this did not exist yet"
  from an audit date.** Moot in production (no fixture scripts run there), but it qualifies C6 §3a.4's
  attestability claim, which should say "actions through the application".
- **`query.history.admin` is a loaded gun:** a seeded slug ("view any user's history") offered in the
  Groups UI but backed by **no endpoint**. It must **never** be wired into a cross-user history reader
  without being a privileged, per-access-audited surface. C3/C4/W1 all kept it unwired; verified again
  2026-07-31 (`checkpoint_wp_c4.sh` §7: referenced only in `seeds.py`).

## 9. Retrieval eval & fixtures

- Lives at `tests/retrieval-eval/` (`run_eval.py`, `questions.yaml`, `eval_setup.py`, `baseline.json`).
  Last changed at **WP-C1 (`947d124`)**.
- Runs golden questions through the **real `/api/query` path** as ephemeral `zz-smoke-eval-*` accounts.
  **Zero-tolerance leak gate.** `runner: bm` = the compartment-**member** Protected-B account;
  plain `-b-` is the same-clearance non-member. That pairing *is* the C1 leak gate.
- Seed first: `docker exec -i -e EVAL_RUN_ID=<rid> kuloko-api python - < tests/retrieval-eval/eval_setup.py`,
  then `python3 tests/retrieval-eval/run_eval.py --gate` from `~/kuloko`.
- **The eval count floats (34 vs 27 vs 31) but the set is unchanged** — `questions.yaml` conditionally
  **SKIPs** fixture-dependent questions when their fixtures aren't seeded. **The authoritative signal
  is `GATE: GREEN` vs the committed baseline, plus `0 fail` / `0 skipped`** — never the raw count. The
  C0 checkpoint's "must be UNCHANGED (was 31/31)" note must be read in this light.
- **Suite check-count reconciliation:** the "491" in the compartments closeout = Part 1's **107**
  (81 phase-0 + 26 WP7 hardening) + the **384** cumulative across Parts 2–19. A 19/19 run reporting
  384 is *not* a shortfall.
- **The acceptance suite sweeps ALL `zz-smoke-*` accounts** in Part 1 teardown. Any C-series checkpoint
  run **after** a suite run needs its fixtures re-seeded. Never run checkpoints concurrent with the
  suite, and never mid-hand-check.

### 9a. Verification records — **`CLAUDE.md` §4 now points HERE for the numbers**

> **This section is the authority on baseline counts, as of 2026-08-14.** `CLAUDE.md` §4 used to carry
> a table of expected numbers; it went stale at `141b895` (vitest 122/123 → 125/126) and would go stale
> again at the next WP that adds an assertion. It now names the **gates** and defers the **numbers**
> here. **So: every WP appends its verification record below.** Compare a run against the newest
> record, not against the oldest one that happens to be memorable.

#### Last full verification — 2026-07-31, against `130f119`

| Gate | Result |
|---|---|
| Additive-only diff (`retrieval.py`, `gateway.py` vs `90a0279`) | **empty** |
| `checkpoint_wp_c0.sh` | green **except** Sections D and E — both stale-by-design (findings #9, #10) |
| `checkpoint_wp_c1.sh` | PASSED + audit 5/5 confirmed from raw JSON |
| `checkpoint_wp_c2.sh` | PASSED (UI click-through was step 9) |
| `checkpoint_wp_c2_1.sh` | PASSED; count delta verified = exactly the 2 covered tagged docs |
| `checkpoint_wp_c3.sh` | PASSED; EXIT trap restored the standing Kestrel tag (verified after) |
| `checkpoint_wp_c4.sh` | PASSED; AND truth table reconciled row-by-row from `agent.run.started` audit |
| `checkpoint_wp_c5.sh` | PASSED — **leak gate held** (non-member payloads carry no compartment field) |
| `checkpoint_wp_c5_1.sh` | PASSED (8/8) |
| `checkpoint_wp_w1.sh` | PASSED (8/8) |
| Retrieval eval | 34/34, 0 skipped, `GATE: GREEN`, exit 0 — **twice** (standalone + suite Part 15) |
| `tests/acceptance_phase1.sh` | **19/19, exit 0**, `PHASE 1 ACCEPTANCE GREEN` |
| `npx tsc --noEmit` | clean |
| `npx vitest run` | 122/123 — only the known `query-workspace.test.tsx` failure |

**Re-verified at `f373bc5` (WP-UX1, 2026-08-01):** `checkpoint_wp_ux1.sh` 42/42 · `c5_1` §3 pinned
`{filename, ok, size}` contract unmodified · C-series + W1 sweep green · suite 19/19 384 checks ·
eval 34/34 `GATE: GREEN` · tsc clean · vitest 122/123 (pre-existing failure proven via `git stash`).

**Re-verified at `67600ff` (WP-C6, 2026-08-03):** `checkpoint_wp_c6.sh` (20 acceptance lines, 90
checks) green **twice** · full C0–C5.1 + W1 + UX1 sweep green · suite 384/384 · eval 34/34
`GATE: GREEN` including `comp-kestrel-nonmember-leak` · tsc clean · vitest 122/123 ·
`checkpoint_wp_c3.sh` re-runnable twice **without** its old SQL backdoor.

**Re-verified at `b6c35a5` (WP-C6.2, 2026-08-06/07):** `checkpoint_wp_c6_2.sh` **PASSED** · full
C0–C5.1 + W1 + UX1 regression sweep green (`run-logs/regr_*_wpc62.log`) · `checkpoint_wp_c6.sh` green
**unmodified** · `checkpoint_wp_c6_1.sh` green **with its line 5 rewritten** — α's purged branch is
unconditional on compartment state, so that line's old assertion is deliberately superseded (see
`WP-C6.2_Findings.md` finding 3) · `tests/acceptance_phase1.sh` **384/384, `PHASE 1 ACCEPTANCE GREEN`**
· retrieval eval **34/34, 0 skipped, `GATE: GREEN`**.

**Verified at `a7f79df` (WP-UX2.1a-0, 2026-08-12/13):** `tests/acceptance_phase1.sh` **384/384,
`PHASE 1 ACCEPTANCE GREEN`** (`run-logs/ux21a0_acceptance_20260812-145559.log`; Part 1 = 81 + 26 WP7,
unchanged) · `tests/wp4_rbac.py` **0 failures** with the new assertions, standalone
(`ux21a0_wp4rbac_*.log`) and inside the suite · full C0–C6.2 + W1 + UX1 checkpoint sweep green
(`ux21a0_cp_*.log`; C0 as `NONADMIN_USER=alba`, C2.1 re-seeded and re-run after the suite teardown) ·
retrieval eval **scored 34: 34 pass, 0 fail, 0 skipped, `GATE: GREEN`** · `npx tsc --noEmit` clean ·
`npx vitest run` **122/123**, only the known `query-workspace.test.tsx` failure.

**Verified at `141b895` (WP-A1, 2026-08-14):** `tests/acceptance_phase1.sh` **384/384,
`PHASE 1 ACCEPTANCE GREEN`** (`run-logs/a1_acceptance_20260814-134131.log`) · `wp4_rbac.py` **0
failures** with A1's new assertions · full C0–C6.2 + W1 + UX1 sweep green (`a1_cp_*.log`) —
**`checkpoint_wp_c4.sh` and `checkpoint_wp_c5_1.sh` passed UNMODIFIED**, which is acceptance line 9
and the proof that γ stranded nothing · retrieval eval **34/34, 0 skipped, `GATE: GREEN`**
(`retrieval_eval_a1_20260814-150553.log`) · `npx tsc --noEmit` clean (re-confirmed at `b117ccb`,
exit 0) · `npx vitest run` **125/126** (`a1_vitest_20260814-150715.log`).

> 🚩 **The vitest baseline MOVED at `141b895`: 122/123 → 125/126.** A1 added
> `ui/src/__tests__/groups-agent-membership.test.tsx` (3 tests, 21 files). The single failure is still
> the known, pre-existing `query-workspace.test.tsx`. **This is why `CLAUDE.md` §4 stopped carrying
> numbers** (fixed 2026-08-14) — it had gone stale on that line within a day of the WP landing.
> The **suite** counts did *not* move: `wp4_rbac.py` contributes **one** PASS line to Part 1's 81
> (`smoke_phase0.sh:230`, all-or-nothing), so both WPs added assertions without moving 81 / 26 / 384.

**Verified at `c2781f1` + WP-UX2.1a (2026-08-15):** `tests/acceptance_phase1.sh` — **Part 1 = 81 passed,
0 failed** and **cumulative parts 2–19 = 384 passed, 0 failed**, `PHASE 1 ACCEPTANCE GREEN`, exit 0
(`run-logs/ux21a_acceptance_clean.log`) · retrieval eval **scored 34: 34 pass, 0 fail, 0 skipped,
`GATE: GREEN`, 0 phrasing regressions** with `comp-kestrel-nonmember-leak` clean — **twice**
(suite Part 15 + standalone, `run-logs/ux21a_eval_*.log`) · full **C1–C6.2 + W1 + UX1 sweep: 12/12
`Automated checks PASSED`, 0 FAIL lines** (`run-logs/ux21a_cp_*_20260815-141622.log`; each fixture
re-seeded first, because Part 1's teardown had just swept every `zz-smoke-*`) ·
`docs/checkpoint_wp_ux2_1a.sh` **PASSED** · `tests/step42_picker_fixture.sh` **PASSED**, re-verified
**after** the suite (the Class Two Outside grants are on a standing group and survive teardown) ·
`npx tsc --noEmit` clean · `npx vitest run` **163/164**.

> 🚩 **The vitest baseline MOVED again at WP-UX2.1a: 125/126 → 163/164.** Four new files, 38 tests:
> `system-group-locked.test.tsx` (9), `dirty-state.test.tsx` (17), `prompt-picker-dirty.test.tsx` (6),
> `honest-copy.test.ts` (6). The single failure is still the known, pre-existing
> `query-workspace.test.tsx`. **Suite counts did not move** — this WP added no backend assertion.

**Verified at `3100f75` + WP-UX2.1a-1 (2026-08-17):** `tests/acceptance_phase1.sh` — **Part 1 = 81
passed, 0 failed** and **cumulative parts 2–19 = 384 passed, 0 failed**, `PHASE 1 ACCEPTANCE GREEN`,
exit 0 (`run-logs/ux21a1_acceptance.log`) · retrieval eval **scored 34: 34 pass, 0 fail, 0 skipped,
`GATE: GREEN`, 0 phrasing regressions** · full **C1–C6.2 + W1 + UX1 sweep: 12/12 `Automated checks
PASSED`, 0 FAIL lines** (`run-logs/ux21a1_cp_*_20260817-084850.log`, each fixture re-seeded first) ·
`docs/checkpoint_wp_ux2_1a_1.sh` **PASSED** (its self-running negative control went red on cue and
restored) · `docs/checkpoint_wp_ux2_1a.sh` **PASSED unmodified** · `tests/step42_picker_fixture.sh`
**PASSED** · `npx tsc --noEmit` clean · `npx vitest run` **176/177**.

> 🚩 **The vitest baseline MOVED again: 163/164 → 176/177.** `navigation-guard.test.tsx` is new (8), and
> `system-group-locked.test.tsx` went 9 → 13 (**four of its assertions were REWRITTEN** — see the
> supersession box in its header) and `dirty-state.test.tsx` 17 → 18. The single failure is still the
> known, pre-existing `query-workspace.test.tsx`. **Suite counts did not move** — no backend change.

> 🚩🚩 **THE FINDING OF THIS SESSION, and it is a process one: the 2026-08-17 hand check tested a UI
> bundle built on 2026-08-14 — a day BEFORE `3100f75`.** It did not test WP-UX2.1a at all. Proof:
> `ragtiny-ui:latest` created 2026-08-14 13:39 vs `3100f75` committed 2026-08-15 17:02, and the served
> `/app/.next` still held the **old** strings (`checklist is read-only`, `kubectl -n rag logs`) with
> **none** of the new ones. F1 quoted the old reason string verbatim, which is only possible on the old
> build. **So a hand check is only evidence about the build it ran against, and nothing in the process
> checked which build that was — through five sessions of hand checks.** The UI has been rebuilt and the
> served bundle verified string-by-string; `docs/HandCheck_UX2.1a-1.md` now opens with a
> bundle-freshness gate:
> `docker exec kuloko-rag-ui sh -c "grep -rlF 'Fixed by seed' /app/.next/server | head -1"`
> — empty means stale, rebuild before testing. **Full detail in `WP-UX2.1a-1_Findings.md` §0.**
>
> **What survived that invalidation:** F1's and F2's *conclusions* (both confirmed against source, and
> F1's for the OPPOSITE reason — `3100f75` over-blocked and removed `Administrators`' legitimately
> editable membership, which the server permits and calls "the intended admin-management path");
> **W1 step 42 stays CLOSED** (build-independent — it exercises `GET /api/compartments`); F4–F8.
> **What did not:** the sheet's ✅ on Part A steps 5–6, which described the pre-`3100f75` screen — so
> α's *new* disabled state has still never been seen by a human.
>
> **Second blind spot, same root:** nothing in the suite has ever sent a **populated** members PUT
> against a system group (`wp4_rbac.py:221` sends `{"user_ids": []}` — "emptying Administrators → 409"),
> which is exactly why over-blocking it in the UI passed 384 assertions and 12 checkpoints.

**Verified at `3f175eb` + WP-UX3 (2026-08-20/21):** `tests/acceptance_phase1.sh` — **Part 1 = 81
passed, 0 failed** and **cumulative parts 2–19 = 384 passed, 0 failed**, `PHASE 1 ACCEPTANCE GREEN`,
exit 0, **0 FAIL lines** (`run-logs/ux3_acceptance_20260820-164614.log`) · retrieval eval **scored 34:
34 pass, 0 fail, 0 skipped, `GATE: GREEN`, 0 phrasing regressions**, `comp-kestrel-nonmember-leak`
clean (`run-logs/ux3_eval_20260820-181306.log`) — the gate that proves δ's 2 removed vectors moved no
answer · full **C1–C6.2 + W1 + UX1 + UX2.1a + UX2.1a-1 + UX3 sweep: 15/15, 0 FAIL lines**
(`run-logs/ux3_cp_*_20260821-101532.log`, each fixture re-seeded immediately before its own
checkpoint) · `docs/checkpoint_wp_ux3.sh` **PASSED, 36 checks** · `npx tsc --noEmit` clean
(`ux3_tsc_*.log`) · `npx vitest run` **176/177**, only the known `query-workspace.test.tsx`
(`ux3_vitest_*.log`). **No baseline moved** — UX3 added no backend assertion and no UI test (the
checkpoint asserts `git diff HEAD -- ui/` is *empty*, which is UX3-α's whole point).

> 🚩 **A 3-failure first sweep was MY HARNESS, not a regression — and it reproduced the standing
> discipline exactly.** The first attempt seeded all 14 fixtures up-front and then ran 15 checkpoints
> in sequence. Each checkpoint's EXIT trap sweeps the *shared* compartment/agent fixtures, so later
> ones ran cold: `c6_2` reported 11 failures and passed cleanly the moment it was re-run on its own.
> Two further harness bugs inflated the noise: `local name="$1" log="…${name}…"` on one line expands
> `${name}` **before** assigning it (bash evaluates the whole `local` command's words first), so all 15
> checkpoints overwrote a single log; and the verdict grepped for `Automated checks PASSED`, which the
> *delegating* `ux2_1a` / `ux2_1a_1` never print — they print `RESULT: PASSED`. Both were scoring
> artefacts on runs that had **0 FAIL lines**. Corrected sweep: seed each checkpoint immediately
> before running it, and take the verdict from the exit code (every checkpoint does `exit "$FAIL"`).
> **`CLAUDE.md` §6 already says this — "a cold checkpoint failure is usually a missing fixture, not a
> regression" — and it cost a re-run anyway.**

**Verified at `d618cba` + WP-UX4 (2026-08-22/23):** `tests/acceptance_phase1.sh` — **Part 1 = 81
passed, 0 failed** and **cumulative parts 2–19 = 384 passed, 0 failed**, `PHASE 1 ACCEPTANCE GREEN`,
exit 0, **0 FAIL lines** (`run-logs/ux4_acceptance_20260822-125430.log`; run in the background, so the
10-minute cap never touched it) · retrieval eval **scored 34: 34 pass, 0 fail, 0 skipped,
`GATE: GREEN`, 0 phrasing regressions**, `comp-kestrel-nonmember-leak` clean
(`run-logs/ux4_eval_*.log`) · full **C1–C6.2 + W1 + UX1 + UX2.1a + UX2.1a-1 + UX3 + UX4 sweep: 16/16,
0 red lines** (`run-logs/ux4_cp_*_20260823-081229.log`, each fixture re-seeded immediately before its
own checkpoint) · `docs/checkpoint_wp_ux4.sh` **PASSED, 25 checks** · `npx tsc --noEmit` clean ·
`npx vitest run` **187/188**.

> 🚩 **The vitest baseline MOVED: 176/177 → 187/188.** Two new files, 11 specs:
> `groups-permission-catalog.test.tsx` (7 — α's count-equals-API, the "Other" fallback proved by
> INJECTING an unmapped slug, β's bundle, descriptions-from-the-table, and ε's read-only assertion)
> and `groups-disabled-agents.test.tsx` (4 — δ's trap). The single failure is still the known,
> pre-existing `query-workspace.test.tsx`. **Suite counts did not move** — UX4 added no backend
> assertion. `system-group-locked.test.tsx` stayed at 13: three of its specs needed
> `permission_catalog` added to their `/api/groups` mock once the checklist began rendering from the
> API, but **not one assertion changed**, and both UX2.1a checkpoint scripts are unmodified (UX4's
> line 8 asserts that by `git diff` before running them).

**Verified at `d9eb8c6` + WP-UX5 (2026-08-24/26):** `tests/acceptance_phase1.sh` — **Part 1 = 81
passed, 0 failed** and **cumulative parts 2–19 = 384 passed, 0 failed**, `PHASE 1 ACCEPTANCE GREEN`,
exit 0, **0 FAIL lines** (`run-logs/ux5_acceptance_20260824-184523.log`, run in the background) ·
retrieval eval **scored 34: 34 pass, 0 fail, 0 skipped, `GATE: GREEN`**, `comp-kestrel-nonmember-leak`
clean (`run-logs/ux5_eval_*.log`) · full **C1–C6.2 + W1 + UX1 + UX2.1a + UX2.1a-1 + UX3 + UX4 + UX5
sweep: 17/17, 0 red lines** (`run-logs/ux5_cp_*_20260825-051027.log`, each fixture re-seeded
immediately before its own checkpoint) · `docs/checkpoint_wp_ux5.sh` **PASSED, 21 checks standalone /
26 in the sweep** · `tests/ux5_floor_predicate.py` **12/12** · `npx tsc --noEmit` clean ·
`npx vitest run` **200/201**. **`Administrators` was never written: 1 member (`admin`, active) at the
start and end of every run**, asserted by the checkpoint itself.

> 🚩 **The vitest baseline MOVED: 187/188 → 200/201.** `admin-floor-ui.test.tsx` is new (12 specs — β's
> four thresholds and γ's six). ε's commit added one spec to `honest-copy.test.ts` (7). The single
> failure is still the known, pre-existing `query-workspace.test.tsx`. **Suite counts did not move.**

> 🚩 **WP-UX5's α was AMENDED before it shipped, because §8.6 proved the locked rule would have
> permitted the incident it was written for.** Revision 1 said *refuse if `|A| < 2` and `|A| < |B|`*,
> with `| 1 | 1 | allowed |` written into its decision table. Reconstructed from `audit_log` in **id
> order** (never a ts window), the 2026-08-22 lockout was a **1 → 1 swap**: id 23104 and id 25842 both
> left `Administrators` at `member_count: 1`, with no write between them. `{admin} → {Alba}` satisfies
> the count clause and passes. Mub amended it to `|A| < 2 AND ( |A| < |B| OR B ⊄ A )` — at the floor a
> current holder may never lose capability. **The prose was right and the formula was wrong**: §3-α
> already said "at one administrator you can therefore only add". **A decision table is not a proof.**

> 🚩 **α counts appliance-wide, so the ambient administrator count is NOT a safe thing to assert
> against — and this box does not have one administrator, it has three.** `admin` plus two WP-C4/C5.1
> smoke fixtures holding `groups.manage` through non-system groups (`zz-smoke-c4mgr-c4chk`,
> `zz-smoke-c4mgr-c51chk`, both from `tests/wpc4_agent_setup.py`). At three, nothing is ever refused,
> every route returns 200, and a checkpoint watching only for refusals reports **"no refusal produced"
> as a pass**. So the split is: **`tests/ux5_floor_predicate.py` pins the ARITHMETIC** (12 injected
> before/after cases, all six rows of the table, asserted two-sided so a guard stuck refusing *or*
> stuck allowing fails it) and **the checkpoint pins the WIRING**, PARKING the fixture holders it does
> not want counted — deactivating `zz-smoke-*` accounts only, never `admin`, restored in the EXIT
> trap. Proof it works: the checkpoint entered at ambient **3** standalone and ambient **6** inside the
> sweep and passed identically, because parking normalises both to the same controlled state.
> **The 1 → 1 swap cannot be reached end-to-end** while `admin` is permanently active (`B ⊄ A` only
> bites when `|A| == |B| == 1`), which is stated in the checkpoint header rather than faked.

> 🚩 **WP-UX4 note, now with a second instance: switching a shared screen to a throwing hook breaks
> every bare render of it.** `GroupsScreen` needed `me` for UX5-β's self-removal threshold; `useAuth()`
> throws outside a provider, so **28 specs across four files** went red at once. Fixed with a
> non-throwing `useOptionalAuth()` rather than rewriting four other WPs' render trees — the degradation
> is one-directional (without `me`, self-removal falls back to the ordinary confirmation and **never**
> to no confirmation).

> ⚠️ **Two more of my own harness defects, both caught by the checkpoint going red.** A `park` helper
> built `'a','b''` — one quote too many — so the query errored, **nothing was ever parked**, and every
> floor assertion "failed" for want of a boundary that was never created. And γ's `auth.py` change was
> made *after* the last API rebuild, so `admin_count` was not deployed: **the stale-bundle trap from
> the WP-UX2.1a-1 finding, in its backend form.** `kuloko-api` bakes the source into the image —
> `docker compose -p kuloko build kuloko-api` is required, a restart is not enough.

> 🚩 **WP-UX4's regression gate caught TWO defects in `checkpoint_wp_ux3.sh` — both mine, both from
> the previous WP, and both of the "assertion that measures the wrong thing" family.**
> **(a) `git diff --quiet HEAD -- ui/`** asserted a property of the *working tree*, not of UX3, so the
> first later WP to touch `ui/` for any reason turned it red permanently — and UX4 legitimately does.
> Replaced with the durable property UX3-α actually claims: no UI source carries the placeholder
> string or the detector. **(b) `LOG=$(docker compose logs node-red)` captured the WHOLE log**, now
> **>516,000 lines**; the capture truncated its own tail, so the hollow document (processed first) was
> found and the raster (processed last) was not — reporting a missing branch that had in fact run,
> with the proving line sitting in the live log the whole time. Bounded to `--tail 5000`. UX3 then
> passed clean, 0 FAIL. **Neither was a regression in UX3's subject; both were the checkpoint lying.**

> ⚠️ **Two harness lessons from UX4's own scripts, recorded because both have now cost time twice.**
> **A checkpoint's exit code is not its verdict when it is fed by `yes |`** — the pipeline reports
> **141** (SIGPIPE) on a clean run, and UX4's line 8 first called both UX2.1a checkpoints failed when
> both had printed `RESULT: PASSED` with zero FAIL lines. `CLAUDE.md` §6 already says the RESULT line
> is the authority. **And a PASS message must never contain the substring `FAIL`** — UX4's success
> text read `"0 FAIL lines"`, so `grep -c FAIL` returned 2 on a clean log, which is exactly the
> false-red that reddened three checkpoints in the WP-UX3 sweep. Success text now says `0 red lines`.
> **A checkpoint's output is an interface; the word FAIL should appear only when something failed.**

> ⚠️ **The 10-minute-timeout residue shape recurred, and the recorded fix worked verbatim.** UX3's
> first suite run was killed by the tool's 10-minute cap **mid-Part-14** — the identical failure to the
> WP-UX2.1a note below. Its teardown never ran, leaving rid `p1a847934`: two org prompts
> (`zz-p14-orgB-`, `zz-p14-nosy-`) and the bait document `wp2c-smoke-nosy-p1a847934.txt` with 2 chunks
> live in `rag-protected-b`. Cleaned exactly as that note prescribes — vectors through the purge
> machinery, then `document_classifications`, `ingest_files`, `ingestion_events`, the prompt rows and
> the shared dirs — **before** the re-run reached Part 14, which then came through 249/0 and the eval
> canary clean. **Run the suite in the background (`run_in_background`), not under a foreground
> timeout; the cap is 10 minutes and the suite is longer than that.**

> ⚠️ **A 2-failure run in WP-UX2.1a was fixture residue, not a regression — recorded because the shape
> recurs.** A first suite run was killed by a 10-minute tool timeout **mid-Part-14**, so its teardown
> never ran. The next run then saw two `zz-p14-*-p1a4187173` prompts and an untagged leftover document
> `wp2c-smoke-nosy-p1a4187173.txt` still in `rag-protected-b`, which produced *three* red lines that
> all looked like real findings: Part 14's picker composition (`got: nosy,nosy,use`), Part 14's
> leave-as-found check (`got: 2, want: 0`), **and the eval's `comp-kestrel-nonmember-leak` canary**
> (`notfound=MISS`, citing the stale document by name). **`leak=OK` throughout and the gate still
> returned GREEN under phrasing tolerance.** Cleaned exactly as Part 14's own teardown does — Qdrant
> points by `source` filter, the node-red shared dirs, `document_classifications`, then the prompt rows
> — after which the re-run was 384/0 and the eval 34/34. **If the suite is interrupted, clean its rid
> before rerunning; `wp_teardown.py` sweeps `zz-smoke-*` accounts and personal prompts only, so it does
> NOT catch org-scoped prompts or ingested documents.**

**Verified at WP-UX6 (2026-08-27):** `tests/acceptance_phase1.sh` — **Part 1 = 81 passed, 0 failed**
(+ WP7 hardening 26/26) and **cumulative parts 2–19 = 385 passed, 0 failed**, `PHASE 1 ACCEPTANCE
GREEN`, exit 0 (`run-logs/ux6-acceptance-rerun.log`, run detached) · retrieval eval **scored 34: 34
pass, 0 fail, 0 skipped, `GATE: GREEN`, 0 phrasing regressions**, `comp-kestrel-nonmember-leak` clean
(`run-logs/ux6-eval-rerun.log`) · `docs/checkpoint_wp_ux6.sh` **GREEN** (`run-logs/ux6-checkpoint-final.log`)
· `docs/checkpoint_wp_ux4.sh` **PASSED, 25 checks, UNMODIFIED** — and it runs `checkpoint_wp_ux2_1a.sh`
and `checkpoint_wp_ux2_1a_1.sh` inside itself, **both PASSED unmodified** (`run-logs/ux6-cp-ux4.log`) ·
`docs/checkpoint_wp_ux5.sh` **PASSED, 26 checks, UNMODIFIED** (`run-logs/ux6-cp-ux5.log`) ·
`npx tsc --noEmit` clean · `npx vitest run` **228/229** (`run-logs/ux6-vitest-final.log`).

> 🚩 **The suite count MOVED: 384 → 385, and one assertion was deliberately SUPERSEDED.** Part 19
> grepped `AppSidebar.tsx` for the literal `hasPerm("agent.run") || hasPerm("agent.create")`. UX6-η
> replaced ten inline ternaries with one data-driven `NAV_TIERS` table, so the literal is gone **while
> the gating is unchanged**. It is now pinned twice, which is strictly stronger: the declaration is
> still grepped for **both** slugs (catching a silent narrowing to one — which a behavioural test
> supplying both would miss), **and** the rendered sidebar is asserted by `ux6-design-baseline.test.tsx`
> as Alba, Cassie and admin. Hence +1 assertion. Precedent: `checkpoint_wp_c6_1.sh` line 5 (WP-C6.2).
> **This is the only assertion WP-UX6 changed.** Detail in `WP-UX6_Findings.md` §3.

> 🚩 **The vitest baseline MOVED: 200/201 → 228/229.** Two new files, 28 tests:
> `deliberate-by-design.test.ts` (12 — the eight anti-oracles asserted byte-identical, as one register)
> and `ux6-design-baseline.test.tsx` (16 — nav-tier gating, dashboard entitlement gating, primitive
> singularity). The single failure is still the known, pre-existing `query-workspace.test.tsx`.

> 🚩🚩 **THE PROCESS FINDING: a suite run killed mid-flight poisons the NEXT run, and it cost a full
> re-run to prove.** The first full-suite invocation was killed at a 10-minute foreground tool cap. It
> left `zz-p14-orgB-…` / `zz-p14-nosy-…` **prompt rows** AND an indexed **document**
> (`wp2c-smoke-nosy-p1a2604893.txt`, 2 vectors in `rag-protected-b`, plus `ingest_files` and
> `document_classifications` rows). The next run reported **3 failures** that all traced to it: two
> Part 13/14 prompt assertions, and the eval's `comp-kestrel-nonmember-leak` going `notfound=MISS`
> **because the stale bait document was still retrievable, so the negative question found something**.
> Run ids proved it (leftovers `p1a2604893`, clean run `p1a2656329`). After purging every artefact the
> eval returned **34/34, `notfound=OK`** and the suite went green. **Part 1's teardown sweeps
> `zz-smoke-*`, but the `zz-p13-*`/`zz-p14-*` prompt and document fixtures are cleaned INLINE — a run
> that dies mid-flight leaves them.** Standing rule: **run the suite detached, never under a foreground
> timeout**, and after an aborted attempt purge by run-id before re-running. Recipe in
> `WP-UX6_Findings.md` §6.

> 🚩 **Two acceptance criteria could NOT be produced and were not faked.** §6.8 (before/after
> screenshots) and the measured-height half of §6.6 both need a browser; there is no headless Chromium
> on MUBAI and installing Playwright/Puppeteer would add a dependency **and** fetch a browser binary,
> which §6.4 ("`package.json` diff is empty") and the air-gap rule forbid. Both are deferred to
> `docs/HandCheck_UX6.md` Part B. The density **target** is stated and designed to: **1366×768**, not
> the brief's 1440×900.

**Baseline after the rename (`3b315a8`, 2026-08-07):** `tests/smoke_phase0.sh` **81 passed, 0 failed**
(`run-logs/smoke_rename_20260807-145615.log`) — the rename touched the systemd unit and absolute paths,
so this run is the proof it touched nothing else.

Logs in `~/kuloko/docs/run-logs/`. **How to run the checkpoints:** they prompt interactively via
`read -rsp`, so pipe the password in — `yes "compartment-smoke-password-55" | bash docs/checkpoint_wp_cN.sh 2>&1 | tee run-logs/cN.log`.
An `exit: 141` on that pattern is SIGPIPE from `yes`, **not** a failure; the script's own `RESULT`
line is the authority. Seed each checkpoint's fixture first (each defaults to its own `SMOKE_RUN_ID`).

#### WP-P1 (Kuloko Prep verify-then-bypass) — 2026-10-02, branch `temilson/windows_client`, NOT on MUBAI

> ⚠️ **Verified on a Windows 11 laptop (Docker Desktop, 32 GB), not MUBAI. The full §4 regression is
> NOT green here and must be re-run on MUBAI before this is pushed.** Pending Mike's ratification
> (architecture change — handoff §2).

| Gate | Result |
|---|---|
| `docs/checkpoint_wp_p1.sh` | **PASSED 26/26** on the final code (`run-logs/wp-p1-checkpoint-20261002-143651.log`) — bypass proven by a marker present only in the supplied extraction, read back from Qdrant (`parser=prep-docling-text`); every unverifiable case falls back AND ingests; no-oracle paired with positives on token/status/register-lookup; pinned web-upload body unchanged |
| Real-client end-to-end | real `ApplianceClient` + sidecar (image-matched env) + live appliance over verified TLS: `text-native.pdf` and `scan.png` (OCR path) → `accepted-bypass` → `finalized` |
| Parity (A15) | 7/10 byte-identical · 2/10 identical as chunked · 1/10 content-identical, segmented differently (Windows/Linux layout numerics; appliance deterministic) |
| `npx tsc --noEmit` (ui/) | clean |
| `npx vitest run` (ui/) | **308/309** — the known `query-workspace.test.tsx` only |
| `tests/acceptance_phase1.sh` | **NOT GREEN, environment-bound, not attributed to P1** (`run-logs/wp-p1-acceptance-20261002-*.log`). Stopped in Part 1. MinIO ×3 (image no longer pullable from Docker Hub or Quay), `only caddy publishes host ports` (another local stack), container count; the rest trace to Docker Desktop crashing twice mid-run (memory: the stack exceeds WSL's 16 GB cap beside a 14B model) and a fixture stranded in `pending/` by the crash (the §9a 🚩🚩 poisoning pattern). **Re-run on MUBAI.** |
| Retrieval eval | not run here |

> 🚩 **PRE-EXISTING APPLIANCE DEFECT found by this WP (A13), reported not fixed:** the flow posts its
> Docling settings as one `options` JSON field that `docling-serve` ignores, so every document is parsed
> with the service's defaults (OCR always on, `table_mode: accurate`, `ocr_engine: auto`). Two-pass OCR is
> inert and `docling-text` parser tags are mislabelled. Fixing it moves the eval baseline — **Mub/Mike**.

#### WP-F0D (desktop evidence safety) — 2026-10-26, branch `temilson/video-image-handling`, NOT on MUBAI

> Windows dev box, no Docker engine running. No backend, flow or schema change. WP-V3a/V4a records
> live in their own `*_Assumptions_Confirmed.md` and were never added here; V3a's ui vitest was
> 645 + 1. Details: `docs/WP-F0D_Assumptions_Confirmed.md`.

| Gate | Result |
|---|---|
| `npx tsc --noEmit` (ui/) | clean |
| `npx vitest run` (ui/) | **676 passed, 1 failed** (the known `query-workspace.test.tsx` only); baseline on `12cbeb1` was 649 + 1 (`run-logs/f0d-baseline-ui-vitest.log`, `f0d-final-ui-vitest.log`) |
| Stash proof | fixes stashed → 5 new tests fail; restored → green (`run-logs/f0d-stash-proof.log`) |
| windows-client `pnpm typecheck` / `pnpm build` / `pnpm check:no-egress` | clean / built / passed |
| windows-client `cargo test --lib` | **45/45** |
| Smoke / acceptance / eval / checkpoints | not run (no stack; nothing server-side changed) |
| Desktop hand check + spike S1 canary scan | **PENDING**: `docs/WP-F0D_HandCheck_Desktop.md` |

#### WP-F1C (faces API contract + mock) — 2026-10-26, branch `temilson/video-image-handling`, NOT on MUBAI

> Contract `docs/Kuloko_Faces_API_Contract_PROPOSED.md` (for Mike); executable in
> `windows-client/mock-appliance/faces_mock.py`. No kuloko-api change. Details:
> `docs/WP-F1C_Assumptions_Confirmed.md`.

| Gate | Result |
|---|---|
| `test_faces_contract.py` (mock) | **28 passed, 1 skipped** (real-only `generate: false`); 5 deliberately broken mocks each fail the right tests (`run-logs/f1c-mutants.log`) |
| `test_contract.py` (Prep, mock) | **46/46**, unchanged |
| windows-client `test.bat quick` | all suites passed (now includes the faces suite) |
| `npx tsc --noEmit` / `npx vitest run` (ui/) | clean / **683 passed, 1 failed** (the known `query-workspace.test.tsx` only) |
| windows-client `pnpm typecheck` / `cargo test --lib` | clean / 45/45 |
| Against `kuloko-api` | not run: the endpoints don't exist yet |

#### WP-F1P (composer search type + Photos lens) — 2026-10-26, branch `temilson/video-image-handling`, NOT on MUBAI

> **Built ahead of the wireframe (WP-F1W) on Tery's call; not for `main` until Mub signs off.** No
> backend change: it uses today's `/api/query` (first SSE frame) and asks for `generate: false` for
> later. Details: `docs/WP-F1P_Assumptions_Confirmed.md`.

| Gate | Result |
|---|---|
| `npx tsc --noEmit` / `npx vitest run` (ui/) | clean / **726 passed, 1 failed** (the known `query-workspace.test.tsx` only) |
| windows-client `pnpm typecheck` / `pnpm build` / `pnpm check:no-egress` | clean / built / passed |
| Desktop hand check against Mike's appliance (H1–H6) | **PENDING** |

#### WP-S1 / S2 / S3 (one search screen, "F + G") — 2026-10-26, branch `temilson/video-image-handling`, NOT on MUBAI

> **Built from the PROPOSED wireframe addendum rev 2 (`29d803c`) on Tery's "go for it"; not for
> `main` until Mub signs it off.** UI only — no backend, flow or schema change. S1 `eb4dad3` (new
> shell, history in the sidebar); S2 `9f0f018` + `cc9e9d0` (results in tabs, the start — `9f0f018`
> holds the message but only one deleted test, its add having failed; `cc9e9d0` holds the code, and
> history was not rewritten); S3 `09fd52d` (earlier results collapse, lazy photo tiles, loader keep
> time). F1P's search-type button is gone (the tabs replaced it). Step 4 (server preview
> thumbnails) is NOT built: it needs an image library (Pillow) in `kuloko-api` — Mub's call (CLAUDE.md
> §1) — and a stack to verify on.

| Gate | Result |
|---|---|
| `npx tsc --noEmit` (ui/) | clean |
| `npx vitest run` (ui/) | **787 passed, 1 failed** (the known `query-workspace.test.tsx` only) at `09fd52d` (`run-logs/s3-vitest-3.log`; S1 777 + 1, S2 784 + 1) |
| windows-client `pnpm typecheck` / `pnpm build` / `pnpm check:no-egress` | clean / built / passed (`run-logs/s3-desktop.log`) |
| Smoke / acceptance / eval / checkpoints | not run (no stack; nothing server-side changed) |
| Desktop hand check against Mike's appliance | **PENDING** (Tery) |

#### WP-S4 (a description of a person searches faces) — 2026-10-26, branch `temilson/video-image-handling`, NOT on MUBAI

> **Tery's decision on UX plan §2 #6 (pending Mub's sign-off): complexion and sex stay searchable**
> — "a detective should be able to say 'black man with glasses and a beard'". A description of a
> person (deterministic rule, `lib/search/lens.ts`) runs the usual retrieval with no answer AND the
> appliance's live face search (`POST /api/faces/search`, query.run, audited `face.search`), and
> opens on Faces. Any other question searches faces only when the Faces tab is opened; a reopened
> search never searches by itself (face results are not saved). UI only; the faces contract, UX plan
> and wireframe addendum record the decision.

| Gate | Result |
|---|---|
| `npx tsc --noEmit` (ui/) | clean |
| `npx vitest run` (ui/) | **798 passed, 1 failed** (the known `query-workspace.test.tsx` only) (`run-logs/s4-vitest-2.log`). The run before it also failed DOC-24 in `gap-docs-actions` — finding 3a, not this WP |
| windows-client `pnpm typecheck` / `pnpm build` / `pnpm check:no-egress` | clean / built / passed (`run-logs/s4-desktop.log`) |
| Desktop hand check against Mike's appliance | **PENDING** (Tery) |

#### WP-F1F v1 (a face photo on the search screen) + status light — 2026-10-26, branch `temilson/video-image-handling`, NOT on MUBAI

> A face photo chosen ("Face photo…" / the start's Faces card), pasted into the search box, or
> dropped on the screen (browser only) is a turn of its own: the appliance's live face search
> (`POST /api/faces/search`, multipart; query.run; audited `face.search` with the photo's hash).
> Whole-photo compare only: picking one face of several, and case number + purpose, wait for
> faces-contract/1 on the appliance (Mike). The photo and the matches are never saved; the
> conversation keeps "Face photo: name", and face turns are never sent to the model as history.
> **Desktop drop from Explorer is NOT wired**: Tauri takes file drops (paths) itself; reaching the
> page needs a Rust reader for dropped files, which widens the desktop app's "no fs" surface — its
> own reviewed WP. Copy says "choose or paste" so nothing promises a drop. Status light (`207497d`):
> Mike's infra/opencv line has no `/api/dashboard/health` (nor `/about`); a 404 now hides the light.

| Gate | Result |
|---|---|
| `npx tsc --noEmit` / `npx vitest run` (ui/) | clean / **806 passed, 1 failed** (the known `query-workspace.test.tsx` only) (`run-logs/s5-vitest-2.log`) |
| windows-client `pnpm typecheck` / `pnpm build` / `pnpm check:no-egress` | clean / built / passed (`run-logs/s5-desktop-2.log`) |
| Desktop hand check against Mike's appliance | **PENDING** (Tery) |

#### WP-PV1 (video through Kuloko Prep) — 2026-10-28, branch `temilson/video-image-handling`, NOT on MUBAI

> Docling 2.127's VideoPipeline (transcript + frames) run memory-only in the desktop sidecar
> (`memory_video.py`; audio samples bit-identical to stock, document equal to stock); proven end to
> end against the mock. Appliance: video ingest behind `KULOKO_VIDEO_INGEST_ENABLED` (default OFF —
> deploying changes nothing). What Mike's appliance needs: `docs/WP-PV1_Video_Appliance_Steps.md`.
> Also fixed: on Docling 2.127 every AUDIO file was spooled to a temp file during transcription
> (string path → BytesIO); the sidecar now passes a Path, and a write-audit tripwire catches files
> written-then-deleted. Commits `7a70199`, `5ecb7a9`, and this one.

| Gate | Result |
|---|---|
| sidecar `test_sidecar.py` (`D:\kuloko-spike\venv`, Docling 2.127) | **55 passed, 11 skipped** (corpus-dependent; only the generated clips on this PC) — `run-logs/pv1-sidecar-full-2.log` |
| `walking_skeleton` (mock running) | **18/18**, incl. `a_video_end_to_end` — `run-logs/pv1-skeleton.log` |
| `command_surface` | **14/14** with `KULOKO_PREP_SIDECAR_*` set (`run-logs/pv1-command-2.log`) |
| cargo lib / mock contract | 46/46 / 74 + 1 skipped |
| backend unit tests (scratch venv from `requirements.txt`) | **45 passed**; gate import-checked OFF (unchanged list) and ON (+5 video types) |
| desktop typecheck / build / no-egress | clean / built / passed |
| Appliance acceptance / real-appliance video | **not run** (no stack here; Stage 1 steps are Mike's) |

#### WP-D127 (Docling 2.127 everywhere; Kuloko's video profile), desktop half — 2026-10-29, branch `temilson/video-image-handling2`, NOT on MUBAI

> Target image `docling-serve:v1.33.0` (Docling 2.127.0, jobkit 3.6.0), pulled and inspected
> offline. A desktop environment built from its `pip freeze` (`D:\kuloko-spike\venv-2127`) plus its
> own weights gives **21 of 22 corpus documents byte-identical** to the server. The one difference
> is a Linux/Windows layout quirk with identical text, present on today's 2.99 pair too.
>
> Video no longer goes through docling-serve, which cannot set frames or the speech model. It runs
> Kuloko's video profile (`sidecar/kuloko_video.py`):
> - Whisper large-v3-turbo.
> - Scene frames, plus a 30 s floor.
> - A face check once a second with the appliance's own YuNet.
>
> The appliance side, and what Mike's image needs, are in
> `docs/WP-D127_Docling2127_Assumptions_Confirmed.md` §4 and §5.2. Nothing is deployed: the real
> appliance publishes no `video` object yet.

| Gate | Result |
|---|---|
| Parity: server (v1.33.0 image, jobkit's own export) vs desktop (`serve_profile.convert`) | **21/22 identical**; `text-native-25pp.pdf` differs in paragraph breaks only, and differs on the 2.99 pair too. `run-logs/wp-d127/parity/` |
| sidecar `test_sidecar.py` (`venv-2127`, `KPREP_CORPUS=D:\kprep-testdata`) | **66 passed, 3 failed, 6 skipped**. The 3 are the mailbox tests: `pypff` is missing from every environment, and they fail identically on 2.99. `run-logs/wp-d127/sidecar-2127-full.log` (the sweep re-run alone after the face-clip fix: passed) |
| `walking_skeleton` (mock running, new video profile) | **18/18**, with one cold-start probe timeout that passed on re-run (finding in the WP doc §6). `run-logs/wp-d127/ws-all.log` |
| `command_surface` | **14/14** with `--test-threads=1` (3 fail in parallel: shared mock state) |
| cargo lib / mock contract | 46/46 / 74 + 1 skipped |
| ui / backend | untouched by this WP; not re-run |

#### WP-V5 (video moments on the appliance; ADO #61) — 2026-10-30, branch `temilson/video-image-handling2`, NOT on MUBAI

> Built on the desktop and in kuloko-api. The `kuloko-video` container was built and run locally
> (Docker Desktop). Record: `docs/WP-V5_Assumptions_Confirmed.md`.
>
> - **What a video becomes:** timed text (`[HH:MM:SS] Speech / Scene / Movement / Text on screen /
>   A face is visible`) that the existing chunker indexes.
> - **The desktop path:** the worker uses the desktop's verified document.
> - **The fallback:** `kuloko-video` runs the same code, and the rendered text was **identical** to
>   the desktop's on all three test clips.
> - **The flow:** it holds a video until its text exists, hashes by stream, and never sends a video
>   to Docling.
> - **Mub approved video face indexing** (`KULOKO_VIDEO_FACE_INDEX`, off by default). Each video face
>   follows its video's current access, and is purged with it.
>
> **Not run here:** the appliance suite and `docs/checkpoint_wp_v5.sh`, which need MUBAI and
> Mike's #60. **`prep.py` now publishes Docling 2.127:** deploy it only together with the v1.33.0
> image.

| Gate | Result |
|---|---|
| backend unit tests (`D:\kuloko-spike\venv-api` from `requirements.txt`) | **70 passed** (45 + 25 new in `test_video.py`). `run-logs/wp-v5/backend.log` |
| flow tests `node --test` image + video-wait | **36/36**, the two image tests updated for the third prep-check output. `run-logs/wp-v5/flow-tests.log` |
| sidecar `test_sidecar.py` (`venv-2127`) | **76 passed, 3 failed, 6 skipped.** The 3 are the known mailbox tests (`pypff` missing everywhere). The no-spill sweep failed once in the full run on the new frames-only `cctv_clip`; passed after fixing the test's corpus list. `run-logs/wp-v5/sidecar-full.log`, `sidecar-nospill-rerun.log` |
| `walking_skeleton` / `command_surface` (mock, `--test-threads=1`) | **18/18 / 14/14** — set `KPREP_SIDECAR` and `KULOKO_PREP_SIDECAR_PYTHON` to the 2.127 pair; the user-level variables on this PC still point at 2.99. `run-logs/wp-v5/ws.log`, `cs.log` |
| cargo lib / mock contract | 46/46 / 74 + 1 skipped |
| 2.127 desktop runtime (`build-prep-runtime.ps1 -SkipZip`) | **self-test PASSED**: probes 2.127.0, OCRs a scanned page from `models\docling`. No zip built (video models do not fit the installer: WP-V5 doc §3.6) |
| `kuloko-video` image | built; `/health` ok; 404 for a path outside `pending/`; 3 clips converted, rendered text identical to the desktop's |
| `tests/test_postgres_secret_deploy.py`, `test_windows_install_kit.py` | 21 failed / 11 passed — **identical on a clean HEAD worktree** (Linux/K8s scripts; pre-existing) |
| ui | untouched; not re-run |

#### WP-AC0 (access-control redesign, DESIGN ONLY) — 2026-11-03, branch `temilson/access-control` (cut from `0c31fac`), NOT on MUBAI

> **Design and decisions only. No code, schema, flow, manifest or deploy change.** Records:
> `docs/WP-AC0_Assumptions_Confirmed.md` (what the code does today, with `file:line`) and
> `docs/WP-AC0_AccessControl_Design.md`.
>
> - **The model:** levels and labels granted through roles, plus restricted cases (named-user
>   members, owner, lifecycle, company-defined case types). Today's compartments become
>   need-to-know labels.
> - **Decisions:** §15 holds **Tery's answers to 25 decisions**, **ratified by Mub 2026-11-03**.
>   Q-6 (emergency access inside the C6-ζ "no bypass" procedure) still needs **Mike**.
> - **Departures from the first recommendation:** levels become tags, not a ladder; the K-3
>   overwrite fix rides with the per-upload identity WP (AC2).
> - **Live gaps found, not fixed:** **eleven**, listed in assumptions §12. Six were already in the
>   2026-10-02 security audit (K-3, K-6) and are still open.
> - **This handoff's §0, §3 and §11 are still stale** (they say `phase1b-value` @ `b117ccb`). Not
>   refreshed here. Assumptions §0.

| Gate | Result |
|---|---|
| §4 gates (smoke, acceptance, eval, tsc, vitest) | **not run.** Nothing executable changed, and no stack is reachable from this workstation |
| Evidence | two read-only code sweeps (backend surfaces; faces, media, agents, admin, Qdrant payload), spot-checked by hand where marked ✔ |
| Needs a run before AC1 | T-9, the starvation equivalence test (design §12). The post-filter starvation claim is a **read**, not a measurement |

#### WP-AC1 (search skips hidden documents before it looks) — 2026-11-03, branch `temilson/access-control`, NOT on MUBAI

> **Built on Tery's workstation, with no stack.** The MUBAI baseline at the starting commit, the T-9
> "before" probe, this WP's checkpoint, T-perf and the full regression are **all pending one MUBAI
> session** (run sheet: `WP-AC1_SearchPushdown_Kickoff.md` §9). Record:
> `docs/WP-AC1_Assumptions_Confirmed.md`.
>
> **What changed:**
> - **Retrieval and face search** send each caller's hidden documents into Qdrant
>   (`must_not document_name|source ∈ H`, where H = `hidden_document_names`). The Postgres
>   post-filter stays as the authority, and any drop it still makes is audited as
>   `access.prefilter_miss`, a count only.
> - **The flow** stamps `document_name` on new chunks. `deploy.sh` (both stacks) backfills existing
>   ones, idempotently.
> - **The events feed** filters by clearance and compartment in SQL before `LIMIT`, and returns a
>   per-document `seq` instead of the global id. The details route does the same.
> - **The governance gate** checks compartments (identical 404).
> - **The compartment-hold reply** names only what the caller may see.
>
> **Checkpoints:** `checkpoint_wp_c6.sh` line 14 is **superseded** (recorded in its header; strictly
> stronger). `checkpoint_wp_c6_1.sh` is unmodified.
>
> ~~🚩 **G-1/K-3 (the lower-clearance overwrite) is still open.** It closes in AC2 (Q-13).~~
> **Closed by WP-AC2, verified on Mike Rosen's appliance 2026-11-04** (`checkpoint_wp_ac2.sh` line 2).

| Gate | Result |
|---|---|
| backend unit tests (`D:\kuloko-spike\venv-api`) | **145 passed** (132 before + 13 new, `test_access_pushdown.py`). `run-logs/wp-ac1/backend-final.log` |
| flow tests (`node --test`, document-name + video-wait ×2 + image) | **53/53**, 4 new (`tests/document_name_payload.test.cjs`). `run-logs/wp-ac1/flow-tests.log` |
| `npx tsc --noEmit` (ui) | clean |
| `npx vitest run` (ui) | **836 passed, 1 failed**: the known `query-workspace.test.tsx` only, identical to the pre-change baseline. `run-logs/wp-ac1/vitest-final.log` |
| suite / eval / `checkpoint_wp_ac1.sh` / C-series / T-9 / T-perf | **not run: no stack on this workstation** |
| **Mike Rosen's k3s appliance** (run sheet `WP-AC1_Appliance_RunSheet.md`; replaces the MUBAI session, Tery 2026-11-03) | first deploy failed on duplicate-column migrations, fixed by Mike (`e1af3c9`, `909ba35`). **Click test PASSED, 5/5 (Tery, 2026-11-04).** §2 deploy checks **PASSED** (Mike, 2026-11-04: flow marker `1`, backfill import `AC1`). §4 T-9 probe **`VERDICT: NOT REPRODUCED`** (visible chunk ranks 46th unfiltered vs top-k 30, fetched with the pre-filter; non-member pool contains it, `compartment_dropped: 0`; member control passes; cleanup ok). **AC1 VERIFIED 2026-11-04.** Backfill re-run by hand: `missing: 0` in all five collections, so every chunk is stamped. Detail in `WP-AC1_Assumptions_Confirmed.md` |

#### WP-AC2 (every upload gets its own identity; replace is explicit) — 2026-11-04, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack.** Brief `WP-AC2_DocumentIdentity_Kickoff.md`
> (γ yes, δ Keep both, ε old level, §4 step 9 skipped — Tery 2026-11-04). Record and build
> findings: `WP-AC2_DocumentIdentity_Assumptions_Confirmed.md`. Appliance run sheet:
> `WP-AC2_Appliance_RunSheet.md`.
>
> - **Migration `0027_document_identity`:** `documents(document_name PK, display_name,
>   first_uploaded_by, first_uploaded_at, created_at)`; app role SELECT, INSERT, UPDATE(display_name);
>   no DELETE. Legacy documents get no row (fallback `COALESCE`).
> - **`document_identity.py`:** `mint` (`<stem>__<12 hex>.<ext>`), `display_names`,
>   `resolve_replace_target` (visible via `_visible_gate`, then not held), `visible_matches`, γ rewrite.
> - **Upload:** a new upload never touches an existing document; `replace=<identity>` is the only
>   overwrite path. Only the identity is forwarded to the flow (closes O-1). Prep mints/resolves
>   before any sidecar (G-8). Retry = replace of itself. `API_LEVEL = 4`; desktop requires 4.
> - **Display names** on the register, details, events feed (`document_display_name`), query
>   sources and answer text (γ, JSON and SSE), face matches, audit reader, download filename.
> - **UI-03 / desktop:** "Replace it / Keep both", Keep both the default; Replace defaults to the
>   target's level.
> - **Closes G-1 (K-3), G-2, G-8, G-10 by construction** — to be proven on the appliance.

| Gate | Result |
|---|---|
| backend unit tests | **156 passed** (145 + 11 new, `test_document_identity.py`). `run-logs/wp-ac2/backend-final.log` |
| `npx tsc --noEmit` (ui) | clean. `tsc-final.log` |
| `npx vitest run` (ui) | **851 passed, 1 failed**: the known `query-workspace.test.tsx` only (836 + 15 new). `vitest-final.log` |
| desktop `tsc` / `cargo build` / `cargo test` | tsc clean; build OK; 62 lib + 14 command_surface + 18 walking_skeleton pass without the mock. With the v2 mock: 1 command_surface + 9 walking_skeleton fail, all "no local Docling sidecar" (`C:\kuloko-spike` missing on this PC), not AC2. `desktop-*.log` |
| mock appliance contract suite | **53 passed** (faces 28 + 1 skipped). `desktop-mock-contract.log` |
| `bash -n` on every checkpoint + suite script | clean |
| `checkpoint_wp_ac2.sh` line 15 pin (standalone) | CLEAN; shown to trip on five reintroduced `Path(filename).name` patterns |
| `checkpoint_wp_ac2.sh` 1–14, the 13 updated scripts, T-9, eval, suite | **not run: no stack here.** Pending Mike Rosen's appliance (run sheet) |
| **Mike Rosen's appliance** (`cxolab2`, 2026-11-04) | §2 deploy checks **PASSED** (`0027`, `AC2`, API level `4`). Desktop rebuilt. **Click test PASSED, 8/8 (Tery, 2026-11-04)**, including the γ rewrite seen live. **`checkpoint_wp_ac2.sh` PASSED, 15/15** (log on the box `checkpoint-20261104-184528.log`). **AC2 VERIFIED.** Detail in `WP-AC2_DocumentIdentity_Assumptions_Confirmed.md` |

#### WP-AC3a (levels become tags; engine half) — 2026-11-04, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack.** Brief `WP-AC3_LevelsAsTags_Kickoff.md` (locked
> "all as recommended"; split per ζ; the gap warning removed by Tery). Record and build findings:
> `WP-AC3_LevelsAsTags_Assumptions_Confirmed.md`. Run sheet: `WP-AC3a_Appliance_RunSheet.md`
> (**Mike captures the "before" state first**).
>
> - **Migration `0028_levels_as_tags`:** `group_levels` (backfilled as **each old ceiling level
>   only** — Tery, after the first commit: no valid data, no backwards compat; a higher level no
>   longer includes the lower ones), `agent_levels` (same rule), `agent_runs.effective_level_ids`, `agent_run_briefs.level_ids`,
>   fixture helper `grant_levels_up_to`; `group_classifications` frozen (app role keeps SELECT and
>   DELETE, loses INSERT and UPDATE).
> - **`levels.py`:** one predicate (`Levels.holds_rank/holds_code/top/intersect`), the Q-25 upload
>   rule, `ladder_up_to`. `rbac.effective_levels` replaces the MAX rule; `effective_clearance` is now
>   "most sensitive held level" for display and audit only.
> - **Every rank comparison switched together** (retrieval, filters, register, download, governance,
>   details/retry/replace, purge, events feed, register-lookup, holds, provenance, compartment splits,
>   prompts, workflows, agents, briefs, Prep bootstrap, the upload resolver, faces). Five display-only
>   uses are marked `# level-order:`; the pin is clean.
> - **Agents (γ):** a run uses agent ∩ invoker. **Briefs (δ):** every cited level recorded; a reader
>   must hold all of them.
> - **API (ε):** `/api/classifications` `levels`/`default_code` (no `ceiling`); `/me` and users add
>   `levels`; `PUT /groups/{id}/levels` replaces `PUT /ceiling`; `API_LEVEL = 5`, UI requires 5.
> - **Faces:** `classification_code match any`; keyword index added by `qdrant-faces-init.sh` (the
>   appliance's own face init) and `purgefaces.sh`.
> - **UI:** pickers use the held set; the role screen keeps one level select that grants **only
>   that level** (AC3b adds chips so a role can hold several, and hiding).

| Gate | Result |
|---|---|
| backend unit tests | **165 passed** (156 + 9 new `test_levels.py`; 12 face tests moved from a rank to a level set on purpose). `run-logs/wp-ac3a/backend-final.log` |
| `npx tsc --noEmit` (ui) | clean. `tsc-final.log` |
| `npx vitest run` (ui) | **856 passed, 1 failed**: the known `query-workspace.test.tsx` only (851 + 5 new). `vitest-final.log` |
| mock appliance contract suite | 81 passed, 1 skipped (API level 5) |
| `bash -n` every checkpoint / suite / face-init script | clean |
| rank-comparison pin | clean (only the five `level-order` lines) |
| `checkpoint_wp_ac3.sh`, the ~33 updated fixtures and scripts, suite, eval | **not run: no stack here.** Pending Mike Rosen's appliance; no "before" capture (line 2 dropped) |

#### WP-AC3b (level chips; hide unused levels) — 2026-11-04, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack.** Brief `WP-AC3_LevelsAsTags_Kickoff.md` (AC3b half;
> **no gap warning**, Tery 2026-11-04). Run sheet `WP-AC3b_Appliance_RunSheet.md`; checkpoint
> `checkpoint_wp_ac3b.sh` (lines 1–7).
>
> - **Migration `0029_hide_unused_levels`:** `classifications.hidden`, app role `UPDATE (hidden)`.
> - **`PUT /api/classifications/{code}/hidden`** (groups.manage): refused while any document, role,
>   agent, prompt, workflow or workflow version uses the level, and always for the lowest level;
>   unhide always allowed; audited. A hidden level cannot be granted to a role (422, same as unknown).
> - **Workflows:** a step's level must be one the author holds (the AC3a finding).
> - **Agents** hold a set (`levels` on create/edit and in the list); an explicit empty set means the
>   lowest level only.
> - **UI:** the role screen has one tick box per level (the lowest always ticked); Hide/Unhide on the
>   rename panel; hidden levels leave every picker; agent level chips; users show their levels. No
>   warning when a level is skipped.

| Gate | Result |
|---|---|
| backend unit tests | **165 passed**. `run-logs/wp-ac3b/backend-final.log` |
| `npx tsc --noEmit` (ui) | clean |
| `npx vitest run` (ui) | **873 passed, 1 failed**: the known `query-workspace.test.tsx` only (856 + 17 new). `vitest-final.log` |
| rank-comparison pin / `bash -n checkpoint_wp_ac3b.sh` | clean |
| `checkpoint_wp_ac3b.sh` on a stack | **not run: no stack here.** Pending Mike Rosen's appliance, after AC3a |

#### WP-AC4a (labels engine: many labels per document, open or need-to-know) — 2026-11-04, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack.** Brief `WP-AC4_Labels_Kickoff.md` (locked "all as
> recommended"; Tery waived waiting for AC3's appliance run). Record and findings:
> `WP-AC4_Labels_Assumptions_Confirmed.md`. Run sheet `WP-AC4a_Appliance_RunSheet.md`; checkpoint
> `checkpoint_wp_ac4.sh` (lines 1–10).
>
> - **Migration `0030_document_labels`:** `document_labels` (many per document), backfilled from
>   `document_compartments`, which is frozen (app role SELECT only); `compartments.visibility`
>   (`need_to_know` default, `open`).
> - **One predicate:** `hidden_document_names` and `document_tags` read `document_labels`;
>   `document_tags` returns a set; one `covered()` (hold EVERY label) replaces the inline copies in
>   download, governance and purge. Release/retag removes one label, never all.
> - **Open labels:** any `documents.compartment` holder may see and assign any active open label;
>   need-to-know names stay member-only.
> - **Shapes:** upload `labels` (list), cue/register/chat/SSE `labels` lists, editor
>   `GET/PUT /documents/{name}/labels`, workflow node `label_ids`; Prep contract v3; **API level 6**.
> - **Faces:** document and video faces rely on the hidden-set pushdown; face imports keep one label.
> - **UI/desktop:** multi-select pickers ("No compartment change" verbatim; no "need-to-know" on the
>   upload screen); chips render lists; desktop contract v3.

| Gate | Result |
|---|---|
| backend unit tests | **169 passed** (165 + 4 new `test_labels.py`). `run-logs/wp-ac4a/backend-final.log` |
| `npx tsc --noEmit` (ui, desktop) | clean |
| `npx vitest run` (ui) | **883 passed, 1 failed**: the known `query-workspace.test.tsx` only (873 + 10 new). `vitest-final.log` |
| desktop `cargo build` / `cargo test` | build clean; lib 62/62; command_surface 14/15 and walking_skeleton 10/19 — the failures are this PC's missing Docling/audio sidecar, not AC4a |
| mock appliance contract suite | 84 passed, 1 skipped (API level 6) |
| `bash -n` every checkpoint and suite script | clean |
| pins: no `document_compartments` access read; no rank comparison | clean |
| `checkpoint_wp_ac4.sh`, the ~20 updated scripts, suite, eval | **not run: no stack here.** Pending Mike Rosen's appliance (may run with AC3a/AC3b) |

#### WP-AC4b (Labels screen, label grants, default labels, wireframe) — 2026-11-04, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack.** Run sheet `WP-AC4b_Appliance_RunSheet.md`;
> checkpoint `checkpoint_wp_ac4b.sh` (lines 1–5).
>
> - **Migration `0031_label_screens`:** label wording for `compartments.manage` and
>   `documents.compartment` (guarded on the old text; names unchanged); `role_upload_profiles`
>   (`group_id` PK, `default_label_ids`).
> - **API:** create a label as open or need-to-know; `PUT /compartments/{id}/visibility` (audited);
>   `GET/PUT /groups/{gid}/upload-profile`; `GET /upload-profiles` (only labels the caller may assign).
> - **UI:** the Compartments screen is now **Labels** (kind chip, Open / Need-to-know with its
>   consequence, confirm before opening); the Roles screen's label grants are editable chips (the
>   existing grant endpoints, the one write path) plus Default labels; the upload screen pre-selects
>   a role's defaults and offers "Upload as…" for several roles. "No compartment change" and the
>   upload screen's ban on "need-to-know" unchanged.
> - **Wireframe:** a Labels screen, the two label slugs (it had neither — the old wireframe↔seed gap
>   for them is now closed), label chips and Default labels on Groups, the multi-label upload picker.
> - **Changed on purpose:** `os-admin-apps.test.ts` no longer bans "need-to-know" on the Labels admin
>   screen, which now offers it as a choice (AC0 §9); the upload screen's δ-8 ban is untouched.

| Gate | Result |
|---|---|
| backend unit tests | **169 passed**. `run-logs/wp-ac4b/backend-final.log` |
| `npx tsc --noEmit` (ui) | clean |
| `npx vitest run` (ui) | **896 passed, 1 failed**: the known `query-workspace.test.tsx` only (883 + 13 new). `vitest-final.log` |
| `bash -n` every checkpoint and suite script | clean |
| `checkpoint_wp_ac4b.sh` on a stack | **not run: no stack here.** Pending Mike Rosen's appliance (same sitting as AC3a/AC3b/AC4a) |

#### WP-AC5a (restricted cases engine and API) — 2026-11-04, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack.** Brief `WP-AC5_RestrictedCases_Kickoff.md` (split;
> history re-check left for later; custodian setup question → AC5F). Run sheet
> `WP-AC5a_Appliance_RunSheet.md`; checkpoint `checkpoint_wp_ac5a.sh` (lines 1–11).
>
> - **Migration `0032_cases`:** case types and roles, cases (`restricted` immutable by column grant;
>   random handles), members and subjects (soft removal), case documents (native/copy/moved),
>   notices, `audit_log.scope_case_ids`; slugs `cases.create` (Administrators) and `cases.custodian`
>   (taken back off Administrators — the one slug they must not hold, Q-5).
> - **One predicate:** a restricted case is one more need-to-know label token (`case:<id>`) held only
>   by active members of open/closed cases (`access.py`, wired into `user_compartment_set`,
>   `document_tags`, `hidden_document_names`). Every existing gate enforces cases, default-deny;
>   agents are never members (Q-14); archived cases have no reader. Case tokens are stripped from
>   audit rows.
> - **API:** case types; create (blocked until a custodian exists, Q-5 safeguard 3), My cases, the case
>   page by handle (members only), members (subject guard), custodian list (handles, no names);
>   upload/Prep `case_handle` (Prep contract v4, **API level 7**); label-gap warning (Q-17); copy-in
>   and move (Q-7); notices (Q-20); audit scoping (members see, custodians see handles, others see
>   nothing; Q-15); holds on case documents owner/custodian only (Q-16); briefs re-checked against
>   the hidden set; dashboard `attention: no_custodian` (Q-5 safeguard 2).
> - **Gates changed on purpose:** `smoke_phase0.sh` and `checkpoint_wp_ux2_1a.sh` check "every slug
>   but `cases.custodian`"; the AC4/AC4b checkpoints accept API level "6 or later".

| Gate | Result |
|---|---|
| backend unit tests | **180 passed** (169 + 11 new `test_cases.py`). `run-logs/wp-ac5a/backend-final.log` |
| `npx tsc --noEmit` (ui) | clean |
| `npx vitest run` (ui) | **896 passed, 1 failed**: the known `query-workspace.test.tsx` only. `vitest-final.log` |
| `bash -n` every checkpoint and suite script | clean |
| case-table grep pin | clean (only `access.py`, `routers/cases.py`, `routers/gateway.py`) |
| `checkpoint_wp_ac5a.sh` on a stack | **not run: no stack here.** Pending Mike Rosen's appliance |

#### WP-AC5b (case screens and notices) — 2026-11-05, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack.** Brief `WP-AC5_RestrictedCases_Kickoff.md` §4 steps
> 8–11. Run sheet `WP-AC5b_Appliance_RunSheet.md`; checkpoint `checkpoint_wp_ac5a.sh` line 12. No
> migration; API level stays 7; `REQUIRED_API_LEVEL` 6 → **7** (desktop rebuild needed).
>
> - **Screens:** My cases (`/cases`, every session) and the case page by handle (`/cases/<handle>`:
>   people, add/remove member, subjects, visible documents, copy-in / move-in, access history);
>   Custodian → Restricted cases (`/custodian`, handles only); Admin → Case types
>   (`/admin/case-types`). Desktop routes for all four.
> - **Restrict to…** (`RestrictToPicker.tsx`) on the web upload screen and in the desktop review
>   dialog: "Not restricted" by default, open member cases, "New restricted case…" inline for
>   `cases.create`, the label-gap warning naming members (Q-17). No help text near it; a test holds
>   the file to the δ-8 rules. Desktop Prep contract v4: `member_cases`, `may_create_case`,
>   `case_handle` on the token (Rust types, commands, pipeline; mock appliance).
> - **Notices** (Q-20): `/api/notices` polled into the existing bell; opening it marks them read.
> - **Dashboard:** "No custodian assigned" badge in the Services card (Q-5 safeguard 2).
> - **Wireframe (Q-9):** the two case slugs added under "Restricted cases"; the Administrators note now
>   says "every permission but one".
> - **Small API additions for the screens:** `GET /api/cases/people` (picker: `cases.create` holders
>   and case managers, else 403), `GET /api/cases/{handle}/history` (members only, uniform 404), and
>   the gap endpoint accepts `rank` + `label_keys` (the desktop's form) as well as code + ids.
> - **Pins changed on purpose:** `os-chrome.test.tsx` and `sidebar-chrome.test.tsx` (the new nav
>   items), `notifications.test.tsx` (the empty-bell sentence).

| Gate | Result |
|---|---|
| backend unit tests | **180 passed**. `run-logs/wp-ac5b/backend.log` |
| `npx tsc --noEmit` (ui and windows-client/app) | clean, both |
| `npx vitest run` (ui) | **914 passed, 1 failed**: the known `query-workspace.test.tsx` only (+18 new). `vitest-final.log` |
| `cargo test` (windows-client) | **76 passed, 1 failed**: `command_surface::sign_in_accepts_the_payload_the_frontend_sends` asserts `handshake = ok` against the mock appliance already running on :8787, which answers `unsupported` on this workstation (the neighbouring test skips on exactly that). Not touched by AC5b. `cargo.log` |
| `bash -n` checkpoint | clean |
| `checkpoint_wp_ac5a.sh` (lines 1–12) on a stack | **not run: no stack here.** Pending Mike Rosen's appliance |

#### WP-AC6 (case lifecycle and custodian) — 2026-11-05, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack.** Brief `WP-AC6_CaseLifecycle_Kickoff.md` (locked by
> Tery, "get AC5b + AC6 done"); assumptions `WP-AC6_CaseLifecycle_Assumptions_Confirmed.md`; run sheet
> `WP-AC6_Appliance_RunSheet.md` (with the one-sitting plan for AC3a–AC6); checkpoint
> `checkpoint_wp_ac5a.sh` lines 13–17. **Q-6 (emergency access) is built as recommended and still
> needs Mike's sign-off** (brief §7).
>
> - **Migration `0033_case_lifecycle`:** `cases.review_due` (backfilled: created + the type's period,
>   or 90 days); UPDATE grant. **API level 8**; `REQUIRED_API_LEVEL` 8; mock 8.
> - **Owner/deputy:** close, reopen, recertify (unconfirmed members removed, review date moved),
>   deputy (owner only), confirm an emergency member.
> - **Custodian:** case detail by handle (no name, no documents), archive, reactivate after a preview
>   of who regains access (back to closed), retire (refused while any document remains: **A-11**, a
>   retired case stops tagging its documents), appoint the owner, emergency add (reason of 10 or more
>   characters, flagged, notices to owner, deputy and members, audited case-scoped).
> - **System hooks** from `users.py`: deactivating an owner promotes an active deputy (audited
>   `case.owner.promoted`, actor null), or tells the custodians "no active owner"; the administrator's
>   response is unchanged. A member's password or second-factor reset notifies the owner and deputy,
>   the custodians (by handle), and writes a case-scoped audit row.
> - **Review:** overdue is computed when a screen is read (My cases, case page, custodian list).
>   Nothing auto-revokes.
> - **Screens:** the case page's "Lifecycle and review" section; the custodian's Manage panel.
> - **Deferred** (brief §4): the two-person emergency policy, an appliance-wide review-period policy
>   (the policy store is boolean-only, A-4), scheduled review notices, case-wide holds, copy-out,
>   editing subjects, the custodian-granted alert, G-11.

| Gate | Result |
|---|---|
| backend unit tests | **184 passed** (+4 `test_case_lifecycle.py`). `run-logs/wp-ac6/backend.log` |
| `npx tsc --noEmit` (ui and windows-client/app) | clean, both |
| `npx vitest run` (ui) | **922 passed, 1 failed**: the known `query-workspace.test.tsx` only (+8 `ac6-lifecycle.test.tsx`). `vitest.log` |
| case-table grep pin | clean (`access.py`, `routers/cases.py`, `routers/gateway.py`; `users.py` calls hooks only) |
| `bash -n` checkpoint | clean |
| `checkpoint_wp_ac5a.sh` (lines 1–17) on a stack | **not run: no stack here.** Pending Mike Rosen's appliance |
| Click test on Tery's **workstation** stack (2026-11-05, `compose/workstation-up.bat` at `05fb24c`; migration 0033, API level 8) | **PASSED, all steps** (Tery): custodian badge on/off, case type + roles, create case, member / outsider / custodian views ("case not found" for the outsider, no name for the custodian), deputy, close/reopen, review removes a member, access history, emergency add (subject refused; reason in every member's bell), archive (dark to the owner), reactivate preview, retire on a throwaway case, password-reset notice. Found and fixed on the way: My cases missing from the search sidebar's Tools (`e2fb20f`, `05fb24c`). **Not a substitute for Mike's appliance run** (workstation stack, no uploads: models still downloading) |
| UI review pass (2026-11-05, all pages, desktop 1440 + phone 390, screenshot harness against the workstation stack) | **Visual/layout only; no wording, behaviour or API change** (one exception each: the sidebar is a drawer up to 640px, and the custodian Manage button was untappable on a phone). Root causes: `globals.css` styled every `<input>` incl. checkboxes/radios at width 100%; a bare `.k-btn` inherited the near-black accent. New shared `.k-choice` (checkbox/radio + label). Cases screens moved to the shared stacked admin table. Gates: ui tsc clean; vitest **922 passed, 1 failed** (known `query-workspace`) on three consecutive runs (one earlier run, concurrent with tsc, showed a second failure that did not recur); windows-client tsc clean. Known leftovers: Users still cards at 1440, Documents register notes wrap narrow, older card frame on Faces/Prompts/Agents/Workflows |

#### WP-AC5F-1 (first run, organisation profile, restricted-cases switch) — 2026-11-05, NOT on an appliance

> Brief `WP-AC5F_FirstRun_Kickoff.md` (locked, all as recommended); assumptions
> `WP-AC5F_FirstRun_Assumptions_Confirmed.md`; run sheet `WP-AC5F_Appliance_RunSheet.md`; checkpoint
> `checkpoint_wp_ac5f.sh`.
>
> - **Migration 0034:** the `appliance.profile` row. Appliances with data get `first_run=skipped`
>   (today's behaviour); a fresh one gets `pending`. **API level 9**; `REQUIRED_API_LEVEL` 9; mock 9.
> - **API** (`routers/organisation.py`, `profile.py`): `GET /api/appliance/public` (name only, no
>   session); `GET/PUT /api/appliance/profile` (PUT: `policies.manage`, audited; turning cases off is
>   refused while any case is open/closed/archived); `GET /api/appliance/starter-packs[/{id}]`.
>   Starter packs are data files (`starter_packs/police.json`, `general.json`).
> - **The switch** (screens only; enforcement unchanged): off removes My cases, Case types,
>   Restricted cases, "Restrict to…" (web and desktop), case permissions in the role editor, and the
>   custodian warning; creating a case is refused (`CASES_OFF`); Prep offers no cases.
> - **First run** (`/setup`, `FirstRunWizard.tsx`, `lib/firstRun.ts`): applies a pack through the
>   ordinary audited admin endpoints, additive only (existing roles/labels/case types left unchanged;
>   custodian added only to a role the run created). **Admin → Organisation** page. Organisation name
>   beside KULOKO and on the sign-in page. Level picker hidden when every level but one was
>   deliberately hidden.
> - **Rendered check** (desktop 1440 + phone 390) on the workstation stack, and a **live end-to-end
>   run** of the Police pack there: 33 steps, all passed; an existing case type was left unchanged.
>   Found and fixed by the screenshots: labels and kinds of case running together on one line; the
>   organisation name widening the phone top bar.

| Gate | Result |
|---|---|
| backend unit tests | **189 passed** (+5 `test_organisation.py`: every pack reference resolves; no Administrators-only slug in a pack) |
| `npx tsc --noEmit` (ui and windows-client/app) | clean, both |
| `npx vitest run` (ui) | **929 passed, 1 failed**: the known `query-workspace.test.tsx` only (+7 `ac5f-first-run.test.tsx`) |
| live API checks on the workstation stack | existing data -> `first_run=skipped`; off with live cases -> 409, locked sentence; public endpoint = name only |
| `checkpoint_wp_ac5f.sh` on an appliance | **not run: needs k3s.** Pending Mike Rosen's appliance |

#### Police demo (seed script and run sheet) — 2026-11-05, workstation stack, Tery's click test PASSED

> `scripts/seed-police-demo.py` (`479290a`, `d87e4ec`): the cast (six `demo-*` accounts in Police
> roles), four documents (one per level) and an internal-investigation case with two documents,
> all through the ordinary audited API. Each account goes through its own forced password change
> (no default credentials, no DB writes). Idempotent; `--reset-passwords`. Run sheet:
> `docs/demo/Police_Demo_RunSheet.md` (15 minutes, two browser windows).
>
> - **Seed on the workstation stack:** passed after one fix. An "Internal investigation" that
>   predates the starter set lacks the Major Crime Supervisor role, so the seed now adds that role
>   additively through `PUT /api/case-types/{id}/roles`.
> - **Access facts, by API:**
>   - documents seen: Patel 2, Lindqvist 3, Okafor 5;
>   - Lindqvist on the real handle and on a made-up one: byte-identical 404 "case not found";
>   - the custodian's row has the handle, owner and members, and no name; the custodian opening
>     the case gets 404.
> - **Rendered check:** 12 screens.
> - **Tery's click test:** passed.
>   - Okafor asked "What happened to exhibit 4471" and got an answer citing only the two case
>     documents.
>   - Lindqvist asked the same and got nothing.
> - **Laptop-only findings (not access control):**
>   - The embedding model was cold, and Node-RED's 8 s `/api/embed` timeout fired. A batch of four
>     timed out again even with the model warm. Files left in pending retry after 25 minutes.
>     Mike should watch indexing on the demo appliance.
>   - The laptop runs Qwen 2.5 1.5B ("dev only"), so answers are thin.
>   - "Face search didn't answer" shows under every answer. Check face search on the demo
>     appliance.

#### Set-up wizard and plain-language help — 2026-11-05, workstation stack

> From Tery's click test of the re-run.
>
> - **`218bae1`:** the set-up reads as a wizard.
>   - numbered steps, "Step N of 6", and finished steps can be clicked to go back;
>   - the re-run starts at Organisation (the name is editable) and has Cancel;
>   - choosing a kind of organisation selects it, and Next moves on.
> - **`3d23c80`:** a "?" panel explains each setting in practice, with examples that follow the
>   organisation's kind.
>   - Pages: Groups & Permissions (roles, levels), Labels, Case types, Users, Organisation
>     (custodian), and every section of the wizard. Each role in the wizard shows what it sees.
>   - **Labels are explained on administrator-only screens only.** This is Tery's ruling, recorded
>     under UX2 §3-δ item 8. A test pins the enforced rule: either kind reaches only the label's
>     roles, and "open" makes only the name public.
>   - Dark mode: legacy colour variables on page titles and choice labels are now theme tokens.
> - **Gates:**
>   - vitest **934 passed, 1 failed** (the known `query-workspace`); tsc clean.
>   - Screenshots: desktop, phone, dark.
>   - One full run also failed `ac3b-levels` "sends the levels PUT only when the set changed". It
>     passed alone 3 times and on the next full run. Not investigated: watch for it.

#### WP-AC5F-2 (industry words and starter packs) — 2026-11-05, NOT on an appliance

> Brief `WP-AC5F_FirstRun_Kickoff.md` §3.4, §3.5 (locked); assumptions
> `WP-AC5F-2_Assumptions_Confirmed.md`; checkpoint `checkpoint_wp_ac5f.sh` (line 6 added).
>
> - **Words:** `ui/src/lib/terms.ts` holds the brief's vocabulary for six kinds of organisation,
>   read through `useTerms()`.
>   - **Where:** My cases, the new-case form, the case page, lifecycle, the custodian screen and its
>     actions, case types, "Restrict to…" (web and desktop, same component), the bell's notices,
>     the menu labels (sidebar, dock, home), Organisation, the dashboard's custodian badge, and the
>     wizard.
>   - **Police reads exactly as before:** police terms are today's words.
> - **Refusals:** the server's sentences are unchanged on the wire (decision 3).
>   `localiseRefusal()` shows them in the customer's words, so missing and forbidden display the
>   same sentence.
> - **Starter sets:** `education.json`, `shipping.json`, `legal.json`, `hr.json` (brief §3.5).
>   Levels are renamed and hidden onto the four codes.
> - **Wireframe:** a note at the Restricted cases category. The slugs are unchanged.
> - **Live on the workstation stack:**
>   - six packs served;
>   - `GET /api/cases/RC-ZZZZZ` as a plain user gives the same bytes (404 "case not found") under
>     police, education and legal;
>   - screenshots in a school division's words ("My confidential files", "File lead",
>     "confidential file not found");
>   - the industry was restored to police.

| Gate | Result |
|---|---|
| backend unit tests | **191 passed** (+2: every industry has a pack; refusal sentences fixed) |
| `npx tsc --noEmit` (ui and windows-client/app) | clean, both |
| `npx vitest run` (ui) | **939 passed, 1 failed**: the known `query-workspace.test.tsx` only (+5 `ac5f2-terms.test.tsx`) |
| `checkpoint_wp_ac5f.sh` on an appliance | **not run: needs k3s.** Pending Mike Rosen's appliance (now prints AC5F-1 and AC5F-2 PASSED) |

#### Demo polish — 2026-11-05 (`db0d500`), workstation stack

> - **Face search:** the automatic face search beside every answer now fails quietly (the button
>   stays). A face search the user asks for still reports failure (`search-tabs` test updated).
> - **Users:** a table at desktop width; row buttons wrap.
> - **Cards:** Faces, Prompts, Agents and Workflows use the flat admin card instead of the glass
>   one.
> - **Documents register:** the freshness note gets a 150px column.
> - **Gates:** vitest **939 passed, 1 failed** (known); tsc clean; screenshots desktop and phone.
> - **Open:** at 1440 the Documents register's Actions column is still partly off the right edge
>   (scrolls sideways; it was before too). Fixing it means dropping or narrowing a column: Tery's
>   call.

#### Faces found automatically — 2026-11-06 (`a01295f`), Tery's call

> - **Upload:** an image uploaded as a document is searched for faces on the appliance, under the
>   same per-agency switch as video faces (`KULOKO_VIDEO_FACE_INDEX`, off by default). The
>   "Import images into the faces collection" checkbox is gone. `POST /api/faces/ingest` stays.
> - **Access:** image faces follow their document like video faces (`media_kind` "image", no
>   copied label, re-checked on every read by `drop_unseen_document_faces`). Re-upload replaces
>   them, purge removes them. They are kept out of the answer's face records.
> - **Screens:** `/faces` is off the nav and redirects to search, which does the same two things.
> - **Gates** (isolated tree of the commit, without the in-progress terminology rename): backend
>   **198 passed**; vitest **932 passed, 1 failed** (known `query-workspace`; −8 from deleting the
>   face-import and Faces-screen tests); tsc clean, ui and windows-client/app; screenshots desktop
>   and phone, before and after.
> - **Mub to confirm:** an agency that turned the switch on for video after its privacy impact
>   assessment now also gets image faces. A rename (e.g. `KULOKO_FACE_INDEX`) is not done.
> - **Not run:** appliance gates (smoke, acceptance, eval) and a live upload of a face photo.

#### Official mugshots vs unknown faces — 2026-11-06 (`0837645`), Tery's call, amends the above

> - **Checkbox back** as "Upload as official mugshot files": those photos are the mugshot records
>   (printed booking record read; not in the register). The face table is the mugshot table.
> - **Unknown faces:** faces found automatically in videos and uploaded images are never read
>   for a record or named, and still follow their document.
> - **Design:** one store with a flag, not a second table (`media_kind` on document faces;
>   every match says `mugshot` true|false), so one search and one access predicate serve both.
> - **Results:** a face-photo search shows "Official mugshots" then "Unknown faces", headed,
>   never mixed. The typed-question list has a chip for each, "Mugshots N" and "Unknown faces N",
>   instead of one "Faces" chip (`99a0657`, vitest 948 passed, 1 failed, the known one).
> - **Gates:** backend **199 passed**; vitest **947 passed, 1 failed** (known `query-workspace`);
>   tsc clean, ui and windows-client/app; screenshots desktop and phone of the checkbox.
> - **Not built:** faces inside PDFs/DOCX (embedded pictures) are not scanned yet; only standalone
>   images and videos. The Faces-tab grouping was checked in tests, not on screen (no unknown
>   faces exist on the workstation stack yet).

#### Terminology: Sensitivity, Topic, Role — 2026-11-06, workstation stack, Tery's ruling

> - **Audit and ruling:** `docs/Terminology_Audit.md`. One word per idea on every screen:
>   **Sensitivity** (police keeps **Classification** / **Clearance** through `lib/terms.ts`),
>   **Topic** with kinds **Listed** / **Unlisted** (were open / need-to-know), **Role** (was group).
>   Display text only: API fields, slugs, audit codes, DB and refusal sentences unchanged. Locked
>   UX2 §3-δ item 7 ("No compartment change") untouched and pinned by a test.
> - **Help:** `lib/help/explainers.tsx` rewritten. One example set per kind of organisation, and
>   every level named is the appliance's own current name (the Roles page passes its live list, so a
>   rename shows at once; the wizard passes the names being set up).
> - **Roles page:** the level rename/hide panel moved out of one role into a **Sensitivity levels**
>   card at the top of the page (same form, same writes).
> - **Fixed, a factual error:** prompts said "everyone cleared Protected B or higher". Levels are a
>   set and `prompt_visible` checks the exact level; now "everyone cleared for Protected B".
> - **Gates:** vitest **940 passed, 1 failed** (known `query-workspace`); new
>   `terminology.test.tsx` (words per industry, live names in the help, no "or higher", no retired
>   phrase on any screen); tsc clean, ui and windows-client/app. Screenshots police and school
>   division, desktop and phone (Roles, Topics, Users, Documents, Prompts). Backend untouched.
> - **Intermittent:** `ac3b-levels` failed once in a full run ("saves exactly the ticked set"),
>   9/9 three times alone. Same file as the 2026-11-05 note; still not investigated.
> - **Not done, needs a migration:** the permission checklist's descriptions are seeded server
>   data (`seeds.py`, `0031_label_screens.py`, the wireframe) and still say labels / clearance /
>   groups. The "All Users" group name is also data.

#### WP-OR1 (originals stay home) — 2026-11-06, branch `temilson/access-control`, NOT on a stack

> **Built on Tery's workstation, with no stack** (Tery: "complete the coding and we'll deploy to real
> appliance for QA"). Brief `WP-OR1_OriginalsStayHome_Kickoff.md` (LOCKED). Record and findings:
> `WP-OR1_Assumptions_Confirmed.md` (A-2 failed as written and was resolved; A-5 was partly wrong and was handled).
> Checkpoint `checkpoint_wp_or1.sh`.
>
> - **Setting** `documents.keep_originals` ("Keep original files", default **off**), migration
>   `0035_document_origins`: one append-only row per upload (location, kind, SHA-256, size,
>   `original_kept`, the run's `document_id`). **API level 10**; `REQUIRED_API_LEVEL` 10.
> - **Sweep** (`originals.py`, beside the reconciler): with the setting off at upload time, every copy of
>   the original (landing/, processed/, split pages, `.flow.txt`) is removed 15 minutes after its run is
>   indexed. That is past the reconciler's 10-minute re-upload window, and only for the latest run, never
>   a newer file. Audited as `document.original.removed`. failed/ is never swept.
> - **Pictures:** pre-ingest `POST /v1/preview` (640 px JPEG, metadata stripped). Photo previews are made at
>   upload; video stills per frame in the video worker; the face store keeps the preview (boxes scaled)
>   when originals aren't kept. `GET /api/documents/{name}/preview[?at=]` and `/origin`, plus
>   `POST /original-opened`, all behind `_visible_gate` (uniform 404). The location is never written to
>   the audit log.
> - **UI:** every thumbnail uses the preview route; a video card shows its still; "Where is the
>   original?" with Copy path; a video the appliance doesn't keep shows its still and its location;
>   the browser upload has an optional typed location.
> - **Desktop:** `originals.rs`. "choose files" is the Windows dialog with paths recorded (a mapped drive
>   becomes its network path). "Open original" takes a document, never a path, asks the appliance for the
>   location and SHA-256, reads and hashes the file, and plays or shows it (a changed file is flagged; an
>   executable is never opened). Prep's manifest carries the location.

| Gate | Result |
|---|---|
| backend unit tests | **217 passed** (199 + 18 new `test_originals.py`). `run-logs/wp-or1/backend-final.log` |
| pre-ingest unit tests | **21 passed** (17 + 4 new preview tests), run in a scratch venv with `requirements.txt` |
| `npx tsc --noEmit` (ui, desktop) | clean |
| `npx vitest run` (ui) | **954 passed, 1 failed**: the known `query-workspace.test.tsx` only (949 + 6 new; 3 tests moved to the preview URL; api-compat to level 10). `vitest-final.json` |
| desktop `cargo test` | lib **70/70** (8 new in `originals.rs`); command_surface 15/15; walking_skeleton 19/19. `cargo-test.log` |
| desktop no-egress check | passed |
| `bash -n checkpoint_wp_or1.sh` | clean |
| `checkpoint_wp_or1.sh`, suite, eval, rendered check | **not run: no stack here.** Pending the appliance (Mike), then the hand check: a video still on a card, a video the appliance doesn't keep, Open original in the Windows app (Cassie sees, Alba gets nothing) |


## 10. Standing findings backlog (non-blocking; logged, not silently carried)

### Product / UX findings

1. **`skipped_empty` / OCR — a product decision (not yet a WP).** *UX1 closed the **signalling** half;
   the OCR scope question is still open and is a Mub/Mike call.* Scanned/image-only PDFs ingest with
   zero extractable text and are non-retrievable. Decide: **OCR scanned PDFs, or is silent-skip the
   intended boundary?** Either way, **signal it to the uploader.** OCR is CPU-bound here.
   **Mub/Mike scope call.** *Evidence as of 2026-07-31: **15** docs sit at `skipped_empty` — 12
   `wcglp_E` pages, 2 `.rtf`, and `C3 Handcheck.pdf`.*
2. **RESOLVED in WP-UX1 (`f373bc5`)** — one global 401 interceptor. ~~Session-expiry gives no cue.~~ A session expiring mid-task silently drops controls (the "flaky"
   compartment selector in the C4+C5 hand check was an expired session — `GET /api/auth/me → 401`).
   App-wide; should say "session expired, sign in again."
3. **Pre-existing UI test failure:** `ui/src/__tests__/query-workspace.test.tsx` fails on a clean tree
   independent of any WP (a mocked fetch consumed by an extra request). Housekeeping.
3a. **Timing-dependent UI test failure (2026-10-26):** `gap-docs-actions.test.tsx` DOC-24 ("never
   polls the events feed") can fail in a full, loaded run and passes alone. Cause:
   `IngestPanel.tsx:386-387` schedules `setTimeout(loadEvents, 2000)` / `resolvePendingUploads`
   after a retry and never clears them on unmount, so an earlier test's timer fires inside DOC-24.
   Fix: keep the timer ids and clear them in an unmount cleanup. Not fixed (another workstream's file).
4. **RESOLVED 2026-08-04 (`5fadf97`).** ~~`~/gbox2/docs` is untracked.~~ `docs/` is now tracked and is
   the change-management record; `docs/run-logs/` stays excluded. See §3a.
5. **Uploader-cue for compartment-tagged uploads — RESOLVED in WP-C5.1**, but see #8: the cue does
   **not** fire for an *inherited* tag, only an assigned one.
6. **Condition branch edges don't render** (W1). *Still open — not covered by UX1.* Should be dashed gold with visible branch labels;
   neither draws. The **saved definition is correct** (checkpoint §1 proves labels persist) — rendering
   only, in `WorkflowBuilderScreen.tsx` / `kuloko-theme.css`. 🟡
   **These are steps 22 and 23 — the completed hand check's ONLY two failures.** 🟡

7. **RESOLVED in WP-UX1 (`f373bc5`).** ~~The upload row treats `ok:true` as an outcome.~~ `POST /api/ingest/upload` returns `ok:true` on
   *acceptance*, before extraction; the UI shows ✓ and never updates when the pipeline concludes
   `no_content`. Messaging is also **inconsistent** between identical attempts ("upload failed" once,
   bare ✓ twice). The pipeline is already honest — this is a display mapping at one surface. 🟡
8. **RESOLVED in WP-UX1 (`f373bc5`).** ~~The C5.1 cue is silent on inherited compartment tags.~~ Uploading with "None (uncompartmented)"
   over a doc that already carries a tag keeps the tag, fires no cue, and can leave the doc invisible
   to the uploader. Same "did my doc vanish?" problem, via a path C5.1 doesn't cover. 🟡

> **Findings 1, 2, 7 and 8 were one defect family — correct behaviour, missing or wrong signal — in the
> same few UI surfaces.** `WP-UX1` (`f373bc5`) closed 2, 7 and 8 together. Finding 1's **signalling**
> half went with them; its **OCR scope question** is still open and is a Mub/Mike call, not a WP.

9. **RESOLVED in WP-C6 (`67600ff`, θ).** ~~A same-clearance non-member can overwrite a compartmented
   document by guessing its filename.~~ The no-oracle guard now runs on every upload path.

### W1 hand check — COMPLETE (2026-07-31/08-01, reconciled and filed 2026-08-10)

**70 pass · 2 fail.** The two failures are steps 22 and 23, both covered by finding 6 above; nothing
new had to be added. **No 🔴 leak-sensitive line failed** — steps 39, 42, 51 and 53 are all marked
pass, so the sheet's *"a 🔴 finding is treated as a C2.1-class leak"* rule is **not triggered**.
Findings 2, 3, 7 and 8 were all closed by WP-UX1 in the meantime. Two new items came out of the
reconciliation itself, neither from the tester's marks:

6a. 🚩 **Step 42 — the sheet's only leak-sensitive line — PASSED VACUOUSLY. Treat it as UNTESTED.**
   Cassie covered **every active compartment** at run time, so there was no genuine "compartment she is
   NOT a member of" to hide. The only non-covered compartment was `zz-pixel-check`, which is **dormant**
   and granted to no group — and a dormant compartment is filtered out of the picker by the `active`
   predicate **regardless of membership**. The ✅ therefore proves the dormancy filter, not the
   no-oracle rule. Not a product defect, and the same rule is proven non-vacuously by `checkpoint_wp_c5.sh`,
   C2.1 and the eval's `comp-kestrel-nonmember-leak` canary — but the *rendered-pixels* proof for this
   screen does not exist. **Build the standing fixture described in §8 and re-run step 42.** 🟠
   *The sheet's own setup note and this document's previous next-actions entry both flagged this
   prerequisite as "not to be assumed" — and it was assumed anyway.*

   > **RESOLVED as far as a script can take it — 2026-08-15. The fixture exists; step 42 is now
   > marked UNTESTED and is ALBA's, not Cassie's.**
   >
   > A **second**, independent reason the original run was vacuous was found while building the
   > fixture, and it is the more important one: **Cassie holds `compartments.manage`, and
   > `assignable_compartments` (`backend/kuloko_api/compartments.py:99`) returns EVERY active
   > compartment to a manager by design.** There is no compartment she can legitimately fail to see.
   > **No fixture can fix that — she is the wrong account, permanently.** The dormancy explanation
   > above is correct but was never the whole story.
   >
   > **Alba is the tester** (`All Users` / `Class Two Outside` / `Classification 1`; no admin group,
   > no `compartments.manage` → the non-manager branch, the one actually under test). She lacked
   > `documents.compartment`, so she never saw a picker at all. **`tests/step42_picker_fixture.sh`**
   > (new, idempotent, committed) builds and proves the fixture:
   > - `documents.compartment` → `Class Two Outside` (she reaches the picker),
   > - `ia-case-heron` → `Class Two Outside` — **the positive control**; without it the picker is
   >   merely empty, which proves nothing either,
   > - `ia-case-kestrel` **deliberately ungranted** — the leak-sensitive check itself.
   >
   > Both grants went **through the API, so both are audited** — `group.permissions.updated` id
   > **21942**; the heron grant pre-existed and its provenance is the original
   > `compartment.membership.granted` id **20448** (2026-08-10, actor `admin`), the endpoint being
   > idempotent and writing no duplicate. *(Contrast WP-A1's γ, which went in as direct SQL and is
   > recorded as a shortcoming.)*
   >
   > **Verified by API before the sheet was handed over** (`run-logs/step42_fixture_*.log`,
   > `RESULT: PASSED`): `GET /api/compartments` as Alba returns exactly `ia-case-heron`, and the
   > substring `kestrel` appears nowhere in the payload. Checked over real HTTPS via a shadow account
   > in exactly Alba's three groups, **and** in-process against Alba's own `user_id`.
   > **This is NOT a pass for step 42** — steps 42/43 stay UNTESTED until Mub sees the rendered
   > screen. Note Alba does the check on the **upload** compartment picker, not the Workflow Builder:
   > she cannot open the builder at all (Part 2), and both surfaces call the same
   > `GET /api/compartments`.

6c. 🚩 **Side effect of 6a's fix: `checkpoint_wp_c0.sh` Section E now has a SIXTH by-design failure.**
   Section E, run as `NONADMIN_USER=alba`, asserts a non-admin sees **neither** `compartments.manage`
   **nor** `documents.compartment`. **Alba now legitimately holds `documents.compartment`**, so that
   half fails; the `compartments.manage` half still passes. This is the same class of problem as
   step 42 itself — the *tester account* is now wrong, not the assertion. **There is no substitute:**
   `purge-operator` and `rbacadmin` are both `is_active = false`, and Cassie and `admin` are
   administrators, so **Alba is the only active non-admin on the box.**
   **`CLAUDE.md` §5 named Alba as the account that makes Section E pass; it now defers here instead.**
   Derived from `checkpoint_wp_c0.sh:131-133` plus the confirmed slug — not from a run, because
   Section E needs Mub's interactive passwords. **Mub: decide whether to seed a standing plain
   account for C0 §E, or accept 6 by-design failures.** 🟠
6b. **Two of Cassie's workflows were never deleted.** `Indiana Jones` and `Test Suite Cassie` are still
   live in `workflows` (both `draft`, no `workflow.deleted` rows). The housekeeping box was ticked
   because the name searched for — `Cassie W1 Handcheck` — was the sheet's *example*, not what she
   named them. The two throwaway uploads **were** properly purged (audit `16887`/`16888`). Mub: delete
   both via the UI. 🟢
   *The "nothing executed" check was run 2026-08-10 and **passed**: `workflow.created`/`updated`/
   `denied`/`deploy.refused`/`deleted` only — no execution-shaped action of any kind.*

### WP-C6 follow-ups (full detail in `WP-C6_Findings.md`) — **9a/9b/9c RESOLVED in `WP-C6.1` (`053910d`), 9a refined by `WP-C6.2` (`b6c35a5`)**

> **All three shipped.** Kept here (struck through, not deleted) because the reasoning is the record of
> why the current gates look the way they do. **9d is the only one still open.**

9a. ~~**`/documents/{name}/provenance` is an existence + classification oracle.**~~ **RESOLVED** — C6.1's
   α applied the coverage + clearance predicate with a uniform 404; **C6.2's α then made it
   state-aware**, because C6.1's fix was correct but too strong (a dormant or retired compartment made
   provenance 404 to everyone, defeating continuity of possession). **The original defect:** gated on
   `documents.govern` **alone** — no clearance, no coverage — so an Unclassified-floored slug holder
   learns whether an arbitrary filename existed, its `sha256`, and its classification. Inconsistent
   with WP1a-5 purge's *"nonexistent-but-B-mapped name → same 403"*. CC's stated reason (classification
   is unavailable post-purge) is **not** a real constraint: the purge audit row carries
   `document_classification`. 🟡
9b. ~~**The compartment-bulk brief sweep keys on CURRENT agent membership**~~ — **RESOLVED in C6.1**,
   re-keyed onto the immutable `agent.run.started` → `detail->>'compartments'`. The old key missed a
   brief whose agent's grant was later revoked — under-inclusive, the unsafe direction, in a scenario
   C4/C5.1 make routine. 🟡
9c. ~~**79 of 209 agent runs predate that field**~~ — **RESOLVED in C6.1** with the two-branch fallback:
   **field present → use it; field absent → treat as in scope** (over-inclusive, ~79 rows). Do **not**
   try to prove older runs out of scope from audit dates — see the audit-completeness gotcha in §8. 🟡
9d. **No citation table** — every brief-to-compartment association is a *proxy* ("could have reached",
   not "actually cited"). CC recorded this rather than guessing. **Phase D's R5/R6 will want this table
   anyway**, so sequencing it there is cheaper than building it standalone. **Still open.** 📋

### WP-C6.2 follow-ups (full detail in `WP-C6.2_Findings.md`, new) — all 📋, none blocking

C6.2-a. **A document with a live mapping but a FAILED upload audit row reads as "never existed".**
    `/documents/{name}/provenance` keys entirely on `audit_log` and never reads
    `document_classifications`; its first query filters `AND success` (`legal_holds.py:188`) and 404s on
    no row (`:193`). But the classification INSERT **commits** (`gateway.py:645`) *before* the pipeline
    call (`:776`), so a `ConnectError`/`TimeoutException` writes `success = false` + 503
    (`gateway.py:788–793`) and leaves a **live** mapping behind. The document is in the register,
    gated normally, purgeable, holdable — and provenance denies it ever existed, to a fully entitled
    `documents.govern` holder. **Pre-existing in C6.1**, not introduced by C6.2. Refuses too much, not
    too little, with the same uniform 404 — **no oracle**, which is why it is backlog.
    **Fix when scheduled:** prove existence from the live `document_classifications` row and fall back
    to the latest `ingest.upload` row regardless of `success`. **Do not simply drop `AND success`** —
    that would make a refused upload attestable and reintroduce 9a's oracle by another door. 📋
C6.2-b. **The C6.2 brief's §1 surface-class table has two rows; there are three.** `purge.py:224`
    (`documents.purge`) is neither "retrieval & display" nor "attestation & preservation" — it is
    **mutation on a specific document**. Its coverage gating is **correct as built and must not be
    changed**: a non-coverer must not be able to purge a document they cannot see exists, and extending
    C6.2's "attestation survives dormancy" rule here would let them destroy one inside a dormant
    compartment. **Amend the brief's table to three rows.** No code change. 📋
C6.2-c. **`checkpoint_wp_c6_1.sh` line 5 was superseded — and inspection said it wouldn't be.** The first
    draft of `checkpoint_wp_c6_2.sh`'s header claimed the line was unaffected because its fixture runs
    against an *active* compartment while C6.2 was "about" dormancy. Wrong: α's purged branch is
    **unconditional** on compartment state. The **regression run** caught it, not the reading. Closed
    (line rewritten, both headers record it). **The lesson, worth carrying:** *"unaffected because the
    fixture never reaches the changed branch" is a claim about runtime and needs an actual run, not
    code-reading, before being asserted* — intent and implementation scope are different things. 📋

### WP-UX2.1a-0 / probe / WP-A1 follow-ups (new, 2026-08-13/14) — full detail in `WP-UX2.1a-0_Findings.md`, `WP-Agent_Coverage_Probe.md`, `WP-A1_Assumptions_Confirmed.md`

UX2.1a-0-1. 🚩 **Refusals are unaudited across the WHOLE API — by convention, not by decision.** 🟠
    Every 409 in `groups.py` (rename `:131`, delete `:156`, members `:174`/`:180`, Administrators
    permissions `:242`) and now `compartments.py` raises **before** the `await audit(...)`, so **the
    audit log records who succeeded and is silent on who was refused.** The `authz.denied` row that
    `require(slug)` writes covers *permission* denials at the dependency layer — it does **not** cover a
    caller who holds the slug and is refused by a business rule, which is exactly what UX2.1a-0 and
    WP-A1 just created four more of. For an appliance whose pitch is auditable access control,
    *"an administrator tried to grant a compartment to every account on the box and was refused"* is
    arguably a more interesting row than a successful routine grant — **and an attacker probing for the
    hole UX2.1a-0 closed would leave no trace at all.** Not fixed deliberately (Mub's ruling 2): it is
    **one uniform decision across every refusal in the API** — five in `groups.py`, two from UX2.1a-0,
    one from A1, the C3 deactivated-compartment 409, the `admin_only` 409, the C6 legal-hold refusals,
    D4's identical 404s — or it is not worth doing. Doing it on the two paths a WP happens to touch
    creates the second refusal shape α exists to prevent. **Mub's call, in its own WP.**
    ⚠️ **Interaction with D4:** any denial-auditing scheme must not make a refusal distinguishable to
    the caller. Auditing is server-side and invisible to the actor, so it is compatible — but that
    needs **stating** in that WP, not assuming. 📋
UX2.1a-0-2. ~~**An agent principal can be placed in `Administrators` and inherit its compartment
    coverage.**~~ **DISPROVED as framed, then closed.** The `eca7a36` probe showed it is not "a second
    route" and does not widen C4's rule — it is the **only** route, C4 asserts it as correct, and the
    invoker-side intersection still bounds it. What was genuinely open — *nothing decided whether an
    agent may be in a **system** group* — is **closed by WP-A1 δ** (`reject_system_group` on the
    `agent_ids` branch). See §7 and the two follow-ups below.
UX2.1a-0-3. **Two `ORDER BY ts DESC LIMIT 1` audit lookups.** 🟢 `tests/acceptance_phase1.sh:470`
    (`group.ceiling.updated`) and `:761` (`document.purge`). Both **order**, they do not **window** —
    there is **no `ts > now() - interval …` anywhere** in `docs/checkpoint_wp_*.sh` or `tests/`
    (grepped for `ts >`, `interval`, `now()`, `current_timestamp`: zero hits) — and both are single-row
    lookups already scoped by `target_id`, so **neither is vacuous today.** The latent fault: if two
    rows for the same action *and* the same target ever land inside the app stamp's resolution,
    `ORDER BY ts DESC` picks an arbitrary one. `ORDER BY id DESC` is the reliable key and is a two-word
    change at each site. Read alongside the clock-skew 🚩 in §8. 📋
UX2.1a-0-4. **The "everyone" group has no schema marker; it can only be identified by name.** 🟡
    `groups` is `(id, name, description, is_system)` — **there is no column expressing "every account
    belongs to this group."** `is_system` is authoritative for "seeded and structural", but ruling 1
    needs a second, narrower predicate the schema cannot answer, so `reject_everyone_group` compares
    against `EVERYONE_GROUP_NAME = "All Users"`. This is **better than what it replaced** (three
    scattered literals) but it is not structural. Two other sites hardcode the same literal and are
    **mechanism, not guards**, so they were left alone: `users.py:112` (inserts every new account into
    `All Users` — this *is* the auto-membership mechanism) and `bootstrap.py:63`. **The durable fix is a
    column** — `is_everyone` / `auto_member` on the seeded row, with the guard and `users.py` both
    keying on it; then a group *renamed* to "All Users" could not inherit the protection and the real
    one could not lose it. **Migration-sized**, so not folded into a security fix. *Mitigating today:*
    the unique-name constraint blocks a second "All Users" and `PATCH` already refuses to rename a
    system group, so the name is effectively stable — the fragility is **latent, not live**. 📋
A1-1. **A members PUT still does not DISCLOSE what it removed** — the real gap behind the probe's 4b.
    🟠 The response reports only the resulting counts; **nothing in the response or the
    `group.members.updated` audit detail names the agents that were removed**, so an accidental
    eviction is invisible after the fact — and the probe proved the collateral is permanent
    (`checkpoint-desk`'s original `added_by`/`added_at` are unrecoverable). Adding `agents_removed:
    [...]` to the audit detail is small and closes it. Outside A1's four decisions, so reported not
    built. **This, not β, is what fixes the disclosure problem.** 📋
A1-2. **There is no terminal retirement for agents.** 🟢 γ used `enabled = false` + removal of
    `agent_group_members` rows because that is the **only** mechanism that exists; `agents` has no
    `retired_at`/`retired_by`, unlike `compartments` after C6. If agents should have C6's
    dormant-vs-retired distinction, that is a **migration and its own WP**. No mechanism was invented.
    📋
A1-3. 🚩 **δ and UX2.1a-0 treat "narrowing" differently — and δ has made γ's own cleanup
    unrepeatable through the API.** 🟡 As specified and built, δ refuses **any present `agent_ids`** on
    a system group, which blocks **removing** an agent from `Administrators` as well as adding one.
    **UX2.1a-0 deliberately left compartment *revoke* unguarded** on the express grounds that narrowing
    is always safe and is the only route to clean up existing rows. The two decisions are therefore
    asymmetric on the same question. **Concretely: the exact operation γ performed — unassigning an
    agent from a system group — can no longer be performed through the API.** Moot today (after γ no
    agent is in a system group, and `GroupsScreen` no longer sends the field), which is why it was
    built as the brief specified — but if an agent ever lands in a system group again, the supported
    removal path is gone and it becomes a `psql` job. **Decide it deliberately:** either mirror the
    revoke exemption (allow a *shrinking* `agent_ids`) or record that `psql` is the intended path. 📋
A1-4. **`models.py:174` uses a truthy check on the *create* path** (`if body.group_ids:`) where `:209`
    correctly uses `is not None`. 🟢 Harmless today — on create, `[]` and absent genuinely coincide
    (a model with no `model_catalog_groups` rows is visible to everyone, `models.py:37`). Worth
    aligning for consistency; **not a defect**, and named here only so the next reader of the α idiom
    is not surprised. 📋
UX2-audit. **The 34 design-audit findings are a triaged backlog, not a task list.** `e265a76`'s report
    ends in a triage table; **`WP-UX2.1a` takes the honest-signals subset**, `UX2.1b` accessibility and
    `UX2.1c` visual consistency are proposed but unlocked (§11), the **3 escalations are Mub's call on
    protected surfaces**, and the 2 dependency-requiring findings are rejected. **Nothing in the §3-δ
    register is a finding and none of it may be "fixed"** — see prohibition 2 in `CLAUDE.md`. 📋

### Found during the WP-AC1 click test (Tery, 2026-11-04) — outside AC scope, logged not fixed

- **AC-L1. The browser upload refuses video.** `ui/src/components/upload/IngestPanel.tsx:796`
  checks a fixed `SUPPORTED_EXTENSIONS` list (documents and still images only), so a video file is
  refused in the browser, while the desktop app's video path accepts it. Fix: add the video
  extensions the pipeline actually ingests (confirm against the video WPs on
  `temilson/video-image-handling2` first), or derive the list from one shared source. 🟡
- **AC-L2. The desktop review dialog shows "[object Object]".**
  `windows-client/app/src/prep/PrepPanel.tsx:592-596` renders each `profile_summary` value with
  `String(value)`; any nested value (an object or array) prints as `[object Object]` under
  "Extraction settings". Fix: render nested values readably (a sub-list, or `JSON.stringify` as a
  fallback). Display only, no security effect. 🟡

### Test-harness findings (not product defects)

- **AC-T1 (found in WP-AC2, predates it).** `checkpoint_wp_ux1.sh` and `checkpoint_wp_ux3.sh` read
  the events feed's global `id`, which AC1 replaced with a per-document `seq`: their watermark and
  polling helpers are broken since AC1. `checkpoint_wp_v4a.sh` line B expects alembic head `0024`
  (now `0027`).

9. **`checkpoint_wp_c0.sh` Section D is unre-runnable.** It asserts all three compartment tables are
   **empty** ("no fabricated defaults") — true only at the instant C0 landed. It now always fails
   (5/7/5 rows and climbing). Annotate or scope it to "no rows *created by the migration*".
10. **`checkpoint_wp_c0.sh` Section E hardcodes `NONADMIN_USER=cassie`**, but Cassie is now in
    `Administrators` + `Manager` and legitimately holds both compartment slugs. Run it as
    **`NONADMIN_USER=alba bash docs/checkpoint_wp_c0.sh`** — it passes cleanly that way.
11. **`smoke_phase0.sh` "no pg/redis/minio listeners on host" is host-wide** (`! ss -ltn | grep -E
    ":(5432|6379|9000) "`), so *any* non-Kuloko listener fails it — as `cp-postgres` in the Docker
    Desktop engine did on 2026-07-31. The security property is separately covered by the
    `only caddy publishes host ports` check (computed from `docker ps`). Either scope the assertion to
    Docker-published ports or stop `cp-postgres` first. **The suite is `set -euo pipefail`, so this one
    failure aborts all 19 parts.**
12. **`checkpoint_wp_c5_1.sh`'s EXIT trap leaves `ingest_files` rows** for its three `zz-smoke-c51-*`
    cue docs (it purges vectors + mapping rows + files, but not the accounting rows). Clear with
    `delete from ingest_files where filepath like '%zz-smoke-c51%';`
13. **`checkpoint_wp_w1.sh` §8's additive-proof command** reads `git diff 90a0279..HEAD -- …`, which was
    a trivial no-op while W1 was uncommitted (HEAD *was* `90a0279`). Now that W1 is committed the
    original form works; while a WP is uncommitted, use `git diff <base> -- <paths>` against the
    working tree.

## 11. Immediate next actions

> **What changed 2026-11-03 — a new head item, ahead of everything below.**
> 1. **MUBAI baseline at today's code**, on the Compose stack. Run detached; stop `cp-postgres`
>    first (harness finding #11). Compare against the WP-UX6 record (§9a). The full run sheet is
>    in `docs/WP-AC1_SearchPushdown_Kickoff.md` §9.
> 2. **The T-9 "before" probe** (`tests/wpac1_starvation_probe.py`), run on the same stack. If it does
>    not reproduce, stop and report (AC1 §8.2).
> 3. **AC1 is built** (go-ahead from Tery). Run its checkpoint (`docs/checkpoint_wp_ac1.sh`) and
>    the full regression on this branch in the same session, then record them in §9a.
> 4. **Mike: Q-6** (emergency access inside the C6-ζ procedure). It gates only AC6.
>
> The August items A–I below were **not re-verified** in this refresh. A is done (§0).

> **What changed 2026-08-10:** the W1 hand check (previously item A) is **complete and filed**, and the
> C6 follow-ups (previously item B) **shipped as C6.1 and C6.2**. Both drop off this list.
>
> **What changed 2026-08-14:** Phase D is no longer the head item — **it is blocked on Mike (D-θ, the
> Warehouse-tier extract) as well as on the D-α…D-ε lock**, and two WPs ran alongside it in the
> meantime (`a7f79df`, `141b895`). **The list is re-lettered.** `WP-UX2.1a` is the head item and is
> **smaller than its brief**, because UX2.1a-0 already shipped α's server half.

**A. Resume WP-UX2.1a — THE HEAD ITEM, and reduced in scope.** Brief:
`WP-UX2.1a_HonestSignals2_Kickoff.md`; assumptions already confirmed in
`WP-UX2.1a_Assumptions_Confirmed.md`; fixture already written (`tests/wpux21a_setup.py`).
**α's server half is DONE** — `a7f79df` built the refusal, and it turned out to be a real enforcement
fix rather than the UI-only lie the audit described. **What remains:**
- **α, UI half:** system-group controls render **disabled with a visible reason**. Note the ordering
  consequence: with the guard in place, an admin pressing **Save** on `All Users` now gets a **409**
  where they previously got a false "Saved" — strictly more honest, and the exact state this UI half
  exists to render properly. Until it lands the screen shows the refusal as an error: correct, unpolished.
- **β:** **one** dirty-state mechanism applied at all six silent-discard sites (not six bespoke fixes).
- **γ:** the dashboard failure copy stops telling end users to run `kubectl` / `./auto/deploy.sh`
  against the `rag` namespace — stale (K3s is disabled) *and* gratuitous infrastructure disclosure.
- **δ:** the locked wordings and the deliberate-by-design register stay **byte-identical**.
- **Write `docs/checkpoint_wp_ux2_1a.sh`** — deliberately not written yet, because line 1 asserted a
  refusal that did not exist at the time. **Its §6.4 has been corrected** (2026-08-14): the
  system-group invariants live in **`tests/smoke_phase0.sh:168–171`**, not `checkpoint_wp_c0.sh`.
  Audit assertions use an **`id` watermark**, never a `ts` window (§8 🚩).
- Ends in a short hand check — the whole finding was a success message where nothing happened, and no
  script can assert that.

**B. Phase D (value layer) — blocked on Mike, twice over: D-θ (the Warehouse-tier extract) and the
D-α…D-ε lock.** Plan in
`Kuloko_Phase_D_ValueLayer_Plan_PROPOSED.md`. R4 (verify — mostly built) → **R5 reports** (D1
import/profile → D2 template-first execution → D4 artifacts + sharing → D3 free-form NL-to-SQL *beta*)
→ R6 sharing. Decisions to lock: **D-α** template-first (free-form as labelled beta) · **D-β**
structured data is a second Postgres pipeline, not RAG · **D-γ** datasets/reports inherit
classification + compartment; sharing enforces both (reuse the C1/C2.1/C5 predicates — **the security
continuity point**) · **D-δ** SQL read-only role + timeout + SELECT-only + show-SQL · **D-ε** in-app
share + PDF, no email. **Open dependency:** does a SQL-capable model exist
(`docker exec kuloko-ollama ollama list`)? `model_catalog` exists (suite Part 6). Exit criterion: import
a PRIME extract → run a curated monthly crime report → share to a supervisor with lower-clearance /
non-member blocked.

*Two things Phase D should absorb from C6:* R5/R6 artifacts are exactly the **"exists only in Kuloko"**
derivative works §3a of the C6 brief is about — they should be `legal_holds` artifact types from the
start (no migration needed, that is why the table is typed). And **R5 wants a citation/provenance
table** (backlog 9d), which would also make C6's brief sweep precise rather than proxy.

**C. Build the missing hand-check fixture and re-run step 42.** Small, and it is the one item on this
list that touches a **leak-sensitive** guarantee. A live compartment granted to a group Cassie is not
in (see §8 and §10 finding 6a) — then re-run that single step. Make it standing: every future round
needs it, and this round's sheet was quietly weakened by its absence. Also worth folding into the sheet
template: an explicit, evidenced precheck for both prerequisites (Cassie genuinely outside some live
compartment; **Alba holds no `agent.create`**), rather than a note in the margin.
**Still open, and it has now been carried for two refreshes** — nothing since 2026-08-10 has touched
it, and §12's newest entry is about exactly this failure mode.

**D. Correct the briefs to match what shipped.** Still outstanding: the **C6** brief's δ specified an
append-only table *and* `released_at` on the same row (CC redesigned to a pure event log); the
**C6.2** brief's §1 surface-class table needs its **third row** (§10 finding C6.2-b).
**Done 2026-08-14, in this refresh's commit:** `WP-UX2.1a_HonestSignals2_Kickoff.md` §1 and §6.4 no
longer point at `checkpoint_wp_c0.sh` for the system-group invariants (they live in
`tests/smoke_phase0.sh:168–171`), and `WP-A1_AgentMembership_Kickoff.md` §1/§4/§6.8 now say **seven**
residual agents, agreeing with their own γ table. Both are marked as dated corrections rather than
silently rewritten; the §7 commit-message blocks are left as-is because they are the record of what
was actually committed. **Also done 2026-08-14:** `CLAUDE.md` §4 no longer carries baseline *numbers*
at all — it names the gates and points at §9a, because the counts move whenever a WP adds an assertion
and the instruction "compare against the latest verification record" does not. **The corollary is a
standing obligation: every WP appends its record to §9a.**

**E. `WP-UX2.1b` — accessibility.** Proposed, not locked, and deliberately **out** of UX2.1a. This is
the systemic half of the design audit: `outline: none` with no replacement focus style (the report's
only severity-4), `onKeyDown` appearing once in the whole UI, `Escape` once, `aria-current` never,
four of five overlays with no focus trap or return focus, placeholders as the only label on 30+
inputs, emoji as accessible names. **Procurement-relevant** for a public-sector buyer — it wants a
real budget and probably an external audit, which is exactly why it is not folded into a UI polish WP.

**F. `WP-UX2.1c` — visual consistency.** Proposed, not locked. Three button/card vocabularies live at
once (a bare `.k-btn` renders as a solid black button while the same classes on a `<Link>` render as
invisible text), Profile and the query panels look like a different product, spacing and type scale
diverge. **Judgement about rendered pixels** — it needs someone at the screen, not a script.

**G. Finding 6 (Condition branch edges)** — a small frontend fix, still open, and now the completed
hand check's only two ❌. Natural companion to item C if someone is in that screen anyway.

**H. The OCR scope question** (finding 1's other half) — **a Mub + Mike product call**, not a WP.
Evidence: 15 documents are permanently unsearchable today. UX1 now *tells* uploaders, and the
`no-content` register filter makes the set discoverable, so the decision is better-informed than it was.

**I. Deferred track — an organisation-definable retention rules engine.** Ratified in principle
(C6 §3a), deliberately out of C6: rule authoring, attachment and scheduled disposition is phase-sized.
Precedent to build on: `appliance_policies` (migration-defined keys, `policies.manage`, audited
`policy.updated`) and `document_governance.review_interval_days` / `expiry_date`. C6 shipped the
mechanism it would actuate, which is the right order.

## 12. Recurring lessons / playbooks

- **Freeze/interrupt recovery** (WP-C2.1, W1): the work usually **landed**; only the final
  report/commit got cut. Don't re-run — verify on disk: `git log --oneline -5`, `git status`,
  `git show --stat <commit>`. Trust the repo, not the last screenshot.
- **Trust the log file, not the terminal.** On 2026-07-31 a checkpoint ran to completion and printed
  `Automated checks PASSED` into its `tee` log while the remote terminal showed nothing and `ps -ef`
  was empty. "Looks stalled" was a rendering artifact. Always `| tee` to `run-logs/` and read the file.
- **"Flaky" has three times now been deterministic** given current state — investigate before believing
  it's random. (Missing docs = correctly compartment-hidden; vanishing selector = expired session;
  cold checkpoint failures = unseeded fixtures, every precheck naming its own setup script.)
- **Every cold checkpoint failure on 2026-07-31 was a missing fixture, not a regression.** The scripts
  say so in their precheck output. Read the FAIL text before diagnosing.
- **Managing ≠ membership** — a `compartments.manage` admin can manage a compartment without reading
  its documents. And **a deactivated compartment covers nobody**, so its docs are dark even to admins.
  Both look like bugs and aren't.
- **A green checkpoint is not a green screen.** W1 passed 8/8 scripted checks and 491 suite checks; a
  non-technical tester then found two real defects in minutes (unrendered branch edges, a ✓ on an
  unsearchable upload). The rendered-pixels hand check earns its cost — keep it in every WP.
- 🚩 **Watch for vacuous passes. POSITIVE CONTROL FIRST IS NOT OPTIONAL — the pattern fired FIVE
  times in the 2026-08-11 → 08-14 session alone.** A leak test that "passes" because authentication
  failed proves nothing. On 2026-07-31 C1's VERIFY 2 passed while unauthenticated; only once VERIFY 1
  (the member *does* retrieve the canary) passed did VERIFY 2 become evidence. The five recent ones,
  in order, because the shape is what matters and it is never the same shape twice:
  1. **A `ts`-windowed audit query returned 0 rows** and would have "proved" the UX2.1a-0 probe write
     was unaudited. Cause: `audit_log.ts` is app-stamped and ~2h54m behind the DB clock (§8 🚩).
     *A query that returns nothing looks identical to a thing that did not happen.*
  2. **UX2.1a-0's new assertions are all refusals**, and refusals pass for free when auth or the
     fixture is broken. Two positive controls (permissions PUT and compartment grant against a
     **non**-system group → 200 **and write**) were written **first**, deliberately.
  3. **Probe A opened with its own positive control** — `auth/me` → 200 and `groups.manage` → `True` —
     before either the 409 or the 200 it went on to record.
  4. **Probe B's first attempt was entirely vacuous and read as a tidy row of clean negatives:**
     `run_id=""`, 22-byte briefs, "no" on every canary — *including the uncompartmented positive
     control and the invoker's own sanity query*. Cause: the invoker's session expired between
     phases. Read carelessly it says *"agents do not inherit coverage through group membership"* — the
     exact opposite of the truth. **Caught only because the positive control was in the same output
     and also failed.** Sessions expire faster than a multi-phase probe takes to run: **re-login per
     phase, and carry a control that fails loudly if the session dies.**
  5. **An earlier probe-B run pair looked like a negative and was not** — a correct intersection with
     a brief that did not cite the compartmented doc, which was a *retrieval-ranking* artifact of
     bounds 1/1, not exclusion. The audit-recorded intersection is what disambiguated it.
  **And the standing one: W1 step 42 is still an untested leak-sensitive line** (§10 finding 6a,
  §11 item C). A fixture that cannot fail is not a test.
- **A locked brief can still be wrong.** C6's δ specified an append-only table *and* a mutable
  `released_at` on the same row — impossible together. CC caught it mid-build and redesigned to a pure
  event log. "Do not relitigate locked decisions" means do not reopen *judgements*; a specification
  that cannot be implemented as written is a defect to report, not a decision to honour.
  **Three more instances in the 08-14 session, all caught by confirming assumptions before coding, and
  none of them a reason to stop:** UX2.1a's §1 asserted a guard that **did not exist**; WP-A1's α
  described a server-side fix that was **already implemented correctly** (the whole defect was the UI
  half) and its β rested on a premise that **does not hold** (the count never lied — it reported the
  rows it wrote; what it failed to do was *name* what it removed). Each was built or re-scoped with the
  correction **recorded in the assumptions doc and the commit message**, which is the whole mechanism:
  the record says what shipped, not what was ordered.
- **Read the code, then PROVE it by calling the API.** The design audit's F15 described a working
  server-side guard behind a lying UI. §8.1 of the UX2.1a assumptions **probed it instead of reading
  it** and found the server returned **200 and wrote** — a security fix, not a UI polish item. Both
  the audit and the brief had it backwards, and only a direct call to the running appliance settled
  it. Generalises the C6.2 lesson below: **intent and implementation scope are different things.**
- **Check which download you are copying.** Both UX1 and C6 began with CC discovering a **stale brief**
  on disk: the browser appends `_1`, `_2`, `_4` to repeat downloads, so `cp .../Name.md` copies the
  *oldest*. `ls -lt /mnt/c/Users/MUB/Downloads/ | head` before each handover.
- **A new endpoint is a new surface.** C6's provenance endpoint was built per-name and slug-gated only;
  had the same data been surfaced on the register row (as the brief actually asked), it would have
  inherited C2.1 coverage filtering for free. The C2.1 lesson generalises: **prefer a parameter on the
  one consolidated endpoint over a new route.** UX1's ζ filter got this right.
- ~~**Checkpoint scripts live in untracked `docs/`,**~~ **NO LONGER TRUE from `5fadf97`** — `docs/` is
  tracked, so a superseded checkpoint line is now a reviewable diff. It *was* true for everything
  earlier: UX1's line 7 was rewritten during C6 (correctly: θ supersedes the behaviour it pinned) with
  nothing in git recording it. Bear that in mind for pre-`5fadf97` archaeology only.
- **"Unaffected because the fixture never reaches the changed branch" needs a RUN, not a read.**
  C6.2 asserted `checkpoint_wp_c6_1.sh`'s line 5 was untouched because its fixture uses an *active*
  compartment while the WP was "about" dormancy — but α's purged branch was written **unconditionally**,
  and the regression run is what caught it. The reading correctly identified what the WP was *about* and
  then assumed the code was scoped the same way. **Intent and implementation scope are different
  things.** Expensive to notice late, because the claim gets written into a header where it becomes the
  record of why a superseded assertion was left alone.
- **A ticked box is not a run test — and a fixture that cannot fail is not a test either.** The W1
  sheet's step 42, its one leak-sensitive line, passed against a compartment that was hidden by the
  *dormancy* filter rather than by the no-oracle rule; and its housekeeping box was ticked for a
  deletion that never happened, because the checklist named its own example workflow rather than the one
  the tester created. **When a check's prerequisite is written as "confirm this, don't assume it" —
  produce the evidence.** Both of these were flagged in advance, in writing, and assumed anyway.
- **Locked decisions are locked** — CC confirms *dependencies/assumptions* but does not relitigate a
  locked behaviour; if a dependency is missing, closing it is the first task, not a reason to reopen.

## 13. Reference docs (in `~/kuloko/docs` — **tracked in git since `5fadf97`**)

Kickoffs/plans: `WP-C{2,2.1,3,4,5,5.1}_…Kickoff.md`, `WP-W1_WorkflowBuilder_UI_Kickoff.md`,
`Kuloko_Phase_D_ValueLayer_Plan_PROPOSED.md`. Assumptions/decisions:
`WP-C{3,4,5,5.1}_Assumptions_Confirmed.md`, `WP-W1_Assumptions_Confirmed.md`,
`WP-C3_Preflight_History_Residual_Decision.md`. Hand checks: `WP-C3_Visual_HandCheck.md`,
`WP-C4_C5_HandCheck_Cassie_Alba.md`, `WP-C5_1_HandCheck_Cassie_Alba.md`,
`WP-W1_HandCheck_Cassie_Alba.md` (**COMPLETE**, reconciled 2026-08-10). Findings/closeout:
`WP-C3_HandCheck_Findings.md`, `WP-W1_HandCheck_Findings.md`, `WP-UX1_Findings.md`,
`WP-C6_Findings.md`, `Kuloko_Compartments_Phase_Closeout.md`. UX1/C6:
`WP-UX1_HonestSignals_Kickoff.md`, `WP-UX1_CC_Kickoff_Prompt.md`, `WP-UX1_Remediation_CC_Prompt.md`,
`WP-UX1_Assumptions_Confirmed.md`, `WP-C6_CompartmentLifecycle_Kickoff.md`,
`WP-C6_CC_Kickoff_Prompt.md`, `WP-C6_Assumptions_Confirmed.md`,
**`Kuloko_Emergency_Compartment_Access_Procedure.md`** (the documented replacement for break-glass).

**C6.1 / C6.2 (new):** `WP-C6.1_Remediation_Kickoff.md`, `WP-C6.1_CC_Kickoff_Prompt.md`,
`WP-C6.1_Assumptions_Confirmed.md`, `WP-C6.2_AttestationSurvivesDormancy_Kickoff.md`,
`WP-C6.2_CC_Kickoff_Prompt.md`, `WP-C6.2_Resume_CC_Prompt.md`,
`WP-C6.2_Assumptions_Confirmed.md`, **`WP-C6.2_Findings.md` (new, 2026-08-10)**.

**UX2 / UX2.1a-0 / A1 (new, 2026-08-10 → 08-14):** `WP-UX2_DesignAudit_Kickoff.md` (**the `§3-δ`
deliberate-by-design register lives here — never edit it**), `WP-UX2_DesignAudit_Findings.md` (the 34
findings + triage table), `WP-UX2.1a_HonestSignals2_Kickoff.md`, `WP-UX2.1a_Assumptions_Confirmed.md`
(the evidence base that proved the unguarded writer), `WP-UX2.1a-0_SystemGroupGuard_Kickoff.md`,
`WP-UX2.1a-0_CC_Kickoff_Prompt.md`, `WP-UX2.1a-0_Beta_Enumeration.md` (the five-cell enumeration that
found the compartment-grant hole), `WP-UX2.1a-0_Findings.md`, `WP-Agent_Coverage_Probe.md`
(investigation only — finding 2 disproved, 4b found), `WP-A1_AgentMembership_Kickoff.md`,
`WP-A1_CC_Kickoff_Prompt.md`, `WP-A1_Assumptions_Confirmed.md`. Fixtures: `tests/wpux21a_setup.py`
(new; UX2.1a's checkpoint will use it). Code: `backend/kuloko_api/group_guards.py` (new; read its
docstring before touching either predicate).

**Repo migration (new):** **`Kuloko_Repo_Migration_Security_Review.md`** — the pre-push credential scan,
the one rotation, and the deliberate decision **not** to rewrite history (see §3a). Its header still
says `~/gbox2` because it is dated 2026-08-04, before the rename; that is a historical record, not a
stale path.

Checkpoints: `checkpoint_wp_c{0,1,2,2_1,3,4,5,5_1,6,6_1,6_2}.sh`, `checkpoint_wp_w1.sh`,
`checkpoint_wp_ux1.sh`. Run logs: `run-logs/` (**excluded from git**).
Foundational: `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md`,
`Kuloko_Functional_Gap_Analysis_POC1.md`, `Kuloko_Reference_Architecture.md`,
`Kuloko_UI_Prototype_v2_1.html`, `CLAUDE.md`.
