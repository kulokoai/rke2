# CLAUDE.md — Kuloko Appliance

**This file is how to work here. It should rarely change.**
Anything that moves — current phase, current WP, branch, backlog, open findings, commit lineage —
lives in **`docs/Kuloko_Project_State_Handoff.md`**. Read both at session start; if they disagree
about state, the handoff wins and this file is the bug.

*(It drifted six phases once because project state was living here. Don't put state back.)*

---

## 1. What Kuloko is

A **sovereign, on-premise RAG appliance** for police and public-sector customers — one box, one GPU,
1–10 concurrent users, **air-gap-capable**: it runs entirely on local self-hosted models and makes no
external API calls, ever. Its differentiator is trustworthy access control on classified material:
**hierarchical clearance** (Protected A/B/C) plus **orthogonal need-to-know compartments**, with
strict **no-oracle (D4)** guarantees — a refusal must be indistinguishable from a thing not existing.
That security story is what lets a police agency put real data on the box.

**The design test for every addition: "Does a 5-user appliance need this?"** If no — do not add it,
do not suggest it. Explicitly excluded: Prometheus/Grafana/Loki or any monitoring stack (healthchecks
+ dashboard badges are the appliance answer), cloud APIs or telemetry of any kind, message brokers
beyond Redis, and splitting our code into microservices. When in doubt, ask Mub before adding a
dependency or a container.

**This repo is the appliance.** The only deployment path is `auto/deploy.sh`, run on the Ubuntu
server. A checkout on a Windows workstation does not deploy. `compose/` (`compose/deploy.sh`) runs
the stack on a workstation. It is not an appliance deploy. Do not ship a server change through it,
and do not retag Compose when the appliance manifest is what changed.

**Agents: default every code change to the appliance path.** Edit source + `auto/`. Do not also
edit `compose/` “for parity.” Touch `compose/` only when the user names the workstation stack.
See `AGENTS.md` § Code change routing.

## 2. Where things are

- **Repo root** `~/kuloko` · **compose** `~/kuloko/compose` · **docs** `~/kuloko/docs` ·
  **run logs** `~/kuloko/docs/run-logs/`
- **Appliance deploy is `auto/deploy.sh`.** Read `auto/DEPLOY.md` for how a server is updated.
  `compose/docker-compose.yml` is the workstation stack and can lag the appliance. Verify the
  `auto/` manifests, don't assume Compose matches the server.
- **On the appliance,** `sudo k3s kubectl -n rag`. The control-plane database is
  `sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko`.
  Logs: `sudo k3s kubectl -n rag logs deploy/node-red`. The gateway is Traefik. Only it
  publishes ports.
- **Workstation stack only** (`compose/deploy.sh`): `docker exec kuloko-db psql -U kuloko_admin -d kuloko`.
  Mike's instance is separate: `docker exec kuloko-postgres psql -U root -d rag`. Caddy publishes
  80/443. `compose/docker-compose.alongside.yml` moves it to 8080/8443 when something else holds
  :443. `docker` on WSL holds that stack. `docker.exe` is Docker Desktop and holds unrelated
  containers — notably `cp-postgres`, which publishes host `0.0.0.0:5432`.
- **WSL hygiene:** all file work on ext4 (`~/...`), never under `/mnt/c` or `/mnt/d` (9p mounts,
  pathologically slow). Downloads land at `/mnt/c/Users/MUB/Downloads/` — copy them in, and check
  *which* copy, since the browser appends `_1`/`_2` and the bare name is the oldest.
- Production target is bare-metal Ubuntu 24.04 — **never use WSL-specific paths or tricks in shipped
  code.**

## 3. The remote, and the rule that matters

`origin` → `git@github-synciant:Synciant-Systems-Inc/kuloko.git` — **private**, in the Synciant
Systems org, via the `github-synciant` SSH alias.

**Commit locally. NEVER push.** Mub handles every push. A remote exists, so a push is real and
irreversible.

## 4. Baselines — these are the gates; the handoff holds the numbers

**Compare every run against the latest verification record in
`docs/Kuloko_Project_State_Handoff.md` §9a — not against a number written here.** The counts move
whenever a WP adds an assertion or a test file (they moved at WP-A1), so a table in this file goes
stale silently and then gets believed. §9a records what each gate actually produced, at which commit,
with the log filename. A run that does not match **the latest record there** has regressed, unless §5
explains it.

| Gate | Where |
|---|---|
| `tests/smoke_phase0.sh` | Part 1 of the suite; also runnable standalone |
| `tests/acceptance_phase1.sh` | reports **Part 1 separately** from the cumulative parts 2–19 tally — two numbers, both in §9a. A "shortfall" is usually you reading one of them as the total |
| `python3 tests/retrieval-eval/run_eval.py --gate` (from `~/kuloko`, seed first) | `GATE: GREEN` is the signal |
| `npx tsc --noEmit` (in `ui/`) | clean |
| `npx vitest run` (in `ui/`) | one known failure, below |

The one vitest failure is `ui/src/__tests__/query-workspace.test.tsx` — **known, pre-existing, and
proven by stash** to predate any current change. Everything else failing is yours.

The eval's raw count floats because `questions.yaml` skips fixture-dependent questions when their
fixtures aren't seeded. **`GATE: GREEN` with `0 fail` / `0 skipped` is the signal, never the count.**

**When you finish a WP, add its verification record to §9a** — that is what makes this indirection
work, and it is step 5–6 of §6's rhythm.

## 5. Expected failures that are NOT regressions

**`docs/checkpoint_wp_c0.sh` fails 5 checks by design. Do not chase them.**

- **Section D (3 failures)** — asserts `compartments`, `group_compartments` and
  `document_compartments` are all empty. That was true when WP-C0 built the schema stubs; C1–C6
  populated them. Stale by design.
- **Section E (2 failures)** — the *admin* login half. The admin password is not the smoke password
  and contains quote/backslash characters, so a piped-password run cannot log in and the slug checks
  fail. Section E's other half is the security-relevant one (a non-admin must NOT see
  `compartments.manage` / `documents.compartment`) and needs a non-admin account to run as —
  **which account, and how many of its checks currently pass, is state: see the handoff, §10 item
  6c.** It changed on 2026-08-15 and a name written here would go stale exactly the way §4's table
  did.

## 6. The working rhythm

1. **Read the brief.** A locked decision is locked — confirm dependencies, don't relitigate scope.
2. **Confirm its assumptions before writing code**, and write `docs/WP-*_Assumptions_Confirmed.md`.
   If an assumption fails, that is usually a stop-and-report condition — say so before building.
3. **Build only the locked scope.**
4. **Write the checkpoint** (`docs/checkpoint_wp_*.sh`) — or extend the right existing test when a
   new script would just rot unrun.
5. **Full regression** (§4).
6. **Commit locally with the brief's exact §7 message.**
7. **Report back and STOP** before the next WP.

**Discipline that recurs, because each of these cost a session:**

- **Positive control first.** A negative check that "passes" because auth or a fixture was broken
  proves nothing. Every leak/refusal assertion needs a paired positive that proves the path works.
- **Trust the log file, not the terminal** — `tee` into `docs/run-logs/` and read the log.
- **"Flaky" has repeatedly been deterministic** given current state. Investigate before believing it.
- **A cold checkpoint failure is usually a missing fixture, not a regression.** The acceptance
  suite's Part 1 teardown sweeps every `zz-smoke-*` account — re-seed before running checkpoints, and
  never run checkpoints concurrently with the suite.
- **A green checkpoint is not a green screen.** Security-relevant surfaces get a rendered-pixels hand
  check (Cassie = the inside/member account, should SEE; Alba = the outside/non-member, should see
  NOTHING she isn't entitled to).
- **Audit assertions use an `id` watermark, never a `ts` window.** `audit_log.ts` is app-stamped and
  runs hours behind the DB clock, so a `ts`-windowed query returns nothing and "proves" whatever you
  hoped.
- **"Unaffected because the fixture never reaches the changed branch" needs a run, not a read.**
- **Additive and reversible** — never hard-delete; soft-deactivate. One enforcement predicate,
  reused everywhere, not one per call site.

## 7. Standing prohibitions

1. **Never push.** Never force-push. **Never rewrite history** — `docs/` is dense with commit SHAs
   that are the provenance of the security model; a rewrite invalidates the record.
2. **Never touch the locked wordings or the deliberate-by-design register** in
   `docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ. Several of them look like defects — the absent upload
   cue, the compartment picker's unexplained omissions, identical refusal bodies, "No compartment
   change". They are load-bearing anti-oracles. A tidy-up pass will want to normalise them; it must
   not.
3. **A locked brief that cannot be implemented as written is a defect to REPORT, not a decision to
   honour.** C6's δ specified an append-only table *and* a mutable column on the same row; UX2.1a's
   §1 asserted a guard that did not exist. Both were caught by confirming assumptions first. Stop and
   report rather than building something incoherent.
4. **Never modify directly:** `mode.sh`, `boot-serve.sh`, `kuloko.service`, any flow JSON in
   `appliance/`, or Mike's existing service definitions. Flow changes go **only** through new
   idempotent patch scripts in `scripts/` (follow `patch-flows-preingest.cjs`) that write a
   timestamped backup before touching anything.
5. **Additive only.** Never delete or rename existing services, volumes, networks, or the `rag-docs`
   collection. The existing pipeline must keep running unchanged behind the gate.
6. **New appliance services are applied by `auto/deploy.sh`:** own manifest under `auto/`, own
   Dockerfile, healthcheck, named volume, resource limits in the existing style, **internal network
   only — no host port mappings.** Only the gateway publishes ports. Do not add the service only
   under `compose/`.
7. **Secrets** live in `compose/.env` (mode 600, gitignored). Never hardcode one, never commit
   `.env`, never print a secret value into a log or the terminal.
8. **No default credentials, ever.** The only first-admin path is the bootstrap CLI with a forced
   password change.
9. **Do not install k3s on the Windows workstation.** The appliance server is deployed only by
   `auto/deploy.sh`.

## 8. Where the record lives

**`docs/` is tracked and IS the change-management record** — kickoff briefs, `*_Assumptions_Confirmed.md`,
`*_Findings.md`, `checkpoint_wp_*.sh`, hand-check sheets. Write the artefact, commit it with the work.
**`docs/run-logs/` is gitignored** — regenerable evidence, so keep logs there and reference them by
filename rather than pasting them into docs.

## 9. Architecture decisions already made — do not relitigate

- **Sessions:** opaque tokens in Redis, HttpOnly + Secure + SameSite=Strict cookies. Not JWTs —
  instant revocation beats statelessness on an appliance.
- **Passwords:** argon2id. **TOTP:** `pyotp`, secret encrypted at rest.
- **Audit log is append-only** — the app's Postgres role holds INSERT/SELECT only, no UPDATE, no
  DELETE. Fixture cleanup of audit rows therefore goes through `psql`, not the app.
- **Permission slugs come from `Kuloko_UI_Prototype_v2_1.html`** (the wireframe is the spec) and are
  seeded in migration. UI and DB must never drift.
- **Node-RED remains the pipeline engine.** `kuloko-api` proxies to it; pipeline logic migrates into
  the API incrementally, never as a rewrite.
- **Node-RED sandbox gotcha:** function nodes have no global `fetch`/`AbortController`. If a flow
  patch needs HTTP, use a core `http request` node — the flow's existing idiom.

## 10. Operator access (side doors are closed)

The gateway serves only the UI (`/*`) and the control plane (`/api/*`). Qdrant, Ollama, Docling and
Node-RED are internal-only — **do not re-add LAN routes.** Reach them like this:

- **Temporary localhost-only forward** (Ctrl-C to close):
  `docker run --rm --network kuloko_kuloko-internal -p 127.0.0.1:1880:1880 alpine/socat TCP-LISTEN:1880,fork,reuseaddr TCP:node-red:1880`
  then `http://127.0.0.1:1880/`. From a Mac: `ssh -L 1880:127.0.0.1:1880 mubuntu@MUBAI` first.
  Same pattern for `qdrant:6333`, `ollama:11434`, `docling:5001`, `pre-ingest:8090`.
- **Appliance logs / shell:** `sudo k3s kubectl -n rag logs deploy/node-red` ·
  `sudo k3s kubectl -n rag exec deploy/node-red -- sh`
- **Workstation stack only:** `docker compose -p kuloko logs -f node-red` ·
  `docker exec -it kuloko-node-red sh`
- **The GPU is arbitrated by the mode-lock** (`mode.sh`, flock-based), never by individual services.
  Serve mode = chat model hot; ingest mode = embedding-tuned.

## 11. Production checklist — unresolved on MUBAI, do before shipping a real box

- **SSH exposure policy** — key-only, LAN-only/VLAN, fail2ban or equivalent. Not meaningfully
  settable on MUBAI (dev box behind WSL).
- **Cross-LAN port/curl sweep from a second physical machine** against production hardware: every
  check in `DEMO.md` §12 plus a full `nmap`. MUBAI's WSL networking is not representative — this
  MUST be re-run on bare metal.
- **Floating image tags** in Mike's services (left untouched per the additive rule):
  `nodered/node-red:latest`, `caddy:2-alpine`, `nginx:alpine`, `postgres:16-alpine`,
  `python:3.12-slim`. Pin them with Mike. (Control-plane services were pinned in WP7.)
- **Appliance orchestrator** — k3s, brought up only by `auto/deploy.sh` on the server. Do not treat
  `auto/` as leftover, and do not deploy that server with `compose/deploy.sh`.
- **Dependency audits** — re-run backend and `pnpm audit --prod` before any release.

## 12. Session protocol

**At session start:** read this file and the handoff · confirm branch and HEAD against the handoff ·
read the `auto/` manifests for the service you are changing · run the baseline checks you need for
the work in hand. **If the starting state is unhealthy, STOP and report** — do not build on a broken
baseline. State which WP you are executing. Deploy only with `auto/deploy.sh` on the server.

**At session end:** full regression (§4) · commit locally with the brief's exact message · summarise
(a) what was built, (b) test results with the numbers, (c) anything deferred, (d) anything Mub must
verify by hand.

**If the environment contradicts this file or a brief, stop and ask Mub rather than improvising.**
