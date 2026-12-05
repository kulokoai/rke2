# Kuloko Security Audit — 2026-10-02

**Scope:** whole repo at `a069de7` (branch `temilson/windows_client`): control-plane backend, UI, Node-RED
flows, sidecars, compose/infra/scripts/offline bundle, git history, and the Windows "Kuloko Prep" client.
**Method:** static, read-only review. No stack was run, no exploit was executed. "Verified" = the code path
was read end to end; "Suspected" = needs a live run to confirm. No secret values are reproduced here.

**Threat model:** the appliance is air-gapped (no direct internet) and reached by Windows PCs on the local
network. Attackers considered: (1) unauthenticated host on the LAN, (2) authenticated low-clearance or
non-member user, (3) user → admin escalation, (4) malicious uploaded document, (5) other local user on a
shared Windows workstation.

---

## 1. Verdict

The **edge is sound**: Caddy is the only port publisher, serves only `/api/*` and the UI, TLS 1.2/1.3,
opaque Redis sessions with Strict/HttpOnly/Secure cookies, argon2id, parameterised SQL, retrieval gated by
clearance *and* compartments before anything reaches the LLM, and LLM output is never rendered as HTML.

The **interior is not**. Behind Caddy the design is "network = trust": Node-RED's admin API, Qdrant,
Ollama and a static file server listing every classified document are unauthenticated to any container.
Combined with **one Critical bug — the upload filename is executed as shell in Node-RED, as root** — any
user with `source.upload` defeats the entire clearance/compartment model. Fix K-1, then K-2.

**Air-gap claim:** the *intent* is air-gapped and most of the code honours it, but the shipped compose
stack still reaches the internet at runtime (Node-RED `apk add`/`npm install` on every boot, `ollama-pull`
on every `up`, Qdrant telemetry not disabled) and no egress control exists. On a truly disconnected box
those steps fail **silently** (`|| true`), which breaks PDF splitting/moves after any Node-RED recreate.
See §4.

---

## 2. Findings — appliance

### Critical

**K-1 · Upload filename → root command execution in Node-RED** — *Verified*
- `backend/kuloko_api/routers/gateway.py:650-658` takes only `Path(filename).name` for identity and checks
  extension/magic bytes; `:833` forwards the **raw** client filename to Node-RED.
- `appliance/ragtiny.json` (seeded flow): `ooo002handlefile` sets `msg.filename = landing/ + originalname`
  unsanitised. That reaches a shell in `ppp001splitpdf` (`cp.execSync("qpdf --show-npages " +
  JSON.stringify(inFile))` — double quotes still expand `$(...)`/backticks; runs for every PDF in default
  `conditional` mode), the `qpdf --split-pages "${inFile}"` `bash -lc` node, and the move-to-processed /
  move-to-failed `mv "${src}" "${dst}"` `bash -lc` nodes (every file type).
- Node-RED runs as `user: "0:0"` and holds the shared volume (all raw documents), unauthenticated Qdrant
  (all `rag-protected-*` collections), `INGESTION_CALLBACK_SECRET`, and egress.
- **Scenario:** any `source.upload` user uploads a valid file whose name contains a `$(…)` payload → root
  shell on the pipeline → every document at every classification.
- **Fix:** (a) kuloko-api: reject names outside a strict allow-list (e.g. `^[A-Za-z0-9._ ()-]{1,200}$`) or
  store under a UUID and keep the display name in the DB; forward `doc_name`, never the raw filename.
  (b) Flow: replace every shell-string build with `fs.renameSync`/`fs.mkdirSync` and
  `child_process.execFile('qpdf', [...])` — via a new idempotent `scripts/patch-flows-*.cjs` (CLAUDE.md §7.4).

### High

**K-2 · Flat, unauthenticated internal network** — *Verified (config)*
- No Node-RED `settings.js` anywhere → no `adminAuth`, `httpNodeAuth`, `credentialSecret`. Any container
  on either network (incl. Caddy, rag-ui, both Docling containers parsing untrusted files as root) can
  `POST /flows` and deploy an exec node.
- Qdrant: no API key. Ollama: no auth. Node-RED `/upload` accepts a caller-chosen
  `classification_collection` (chunk poisoning into Protected C); legacy `/query` searches `rag-docs`
  without compartment filtering.
- `static-files` (`compose/nginx/default.conf`) serves the whole `shared` volume with `autoindex on` and
  `Access-Control-Allow-Origin *` — dead since downloads moved to the gateway.
- node-red, qdrant, ollama, docling, static-files are still attached to `kuloko-proxy`
  (`docker-compose.yml` ~`:105,119,150,291,302`) though Caddy no longer routes to them.
- **Fix:** detach those from `kuloko-proxy`; remove `static-files`; Qdrant API key for api + node-red only;
  pinned `settings.js` with `adminAuth` (or `disableEditor`) + shared-secret check on http-in routes;
  separate network so Docling cannot reach Node-RED admin. *Touches Mike's service definitions — needs
  Mub's decision under §7.5.*

**K-3 · Lower-clearance re-upload downgrades/overwrites a higher-classified document** — *Verified (API);
read-back window Suspected*
- `routers/gateway.py:674-797`: re-uploading an existing name checks compartments (`:736-754`) but not the
  current classification. Mapping is rewritten to the uploader's level (`:706-716`) and higher-level
  vectors are deleted (`:793-796`). Legal holds are not checked.
- Until finalize, `processed/<name>` may still hold the original bytes now mapped at the lower level
  (`documents.py:139` searches `processed/` first).
- **Fix:** if the name exists above the uploader's clearance → same 404 the compartment guard uses; refuse
  under an open hold; quarantine old files before remapping.

**K-4 · Classification fails open to Unclassified** — *Fallback Verified; trigger Suspected*
- Target collection comes only from `meta/<name>.json`; read (`f6ccd67155eac7a5`) and write
  (`ooo006postlanding`, `ppp001`) errors are caught and logged, then `aaa004buildqdrant` defaults to
  `rag-docs` (rank 0). Retrieval gates purely by collection (`retrieval.py:38-41`).
- Trigger: a 251–255-byte filename (sidecar name exceeds 255 → ENAMETOOLONG), disk full, corrupt JSON.
- **Fix:** fail closed (→ `failed/`); pass the collection with the upload and refuse when absent; cap name
  length in the API.

**K-5 · Backslash filename splits classification identity from stored file** — *Suspected (busboy)*
- API keys mapping/tags on `Path(filename).name` (Linux keeps `\`); multer/busboy basename strips at `\`.
  `a\secret.pdf` uploaded as Protected C + compartment lands as `secret.pdf` with **no** mapping/tags →
  `GET /api/documents/secret.pdf` serves it to any `source.view` user. A Windows client sending full paths
  would trigger this by accident. Fixed by K-1(a).

**K-6 · No-oracle (D4) breaks** — *Verified*
- `documents.py:106-115`, `purge.py:198-207`: 403 "document above clearance" vs 404 for unknown → existence
  probe by filename.
- `routers/ingestion.py:66-98`: events feed filters compartments but **not clearance** — any `source.view`
  user sees names/stages/chunk counts of Protected B/C documents.
- `documents.py:224-328` `_governance_gate` ignores compartments: a non-member `documents.govern` holder
  reads/edits governance metadata (incl. setting expiry that hides the doc) and can existence-probe.
- `routers/legal_holds.py:397-478`: bulk hold on a compartment returns all names, unfiltered by caller's
  clearance/membership; unknown id → 200 empty; non-UUID → likely 500.
- **Fix:** identical 404 everywhere; add clearance filter to the feed (mirror `list_documents`
  `:629-641`); apply `covered()`/`_tag_hidden_404` in `_governance_gate`; bulk holds return counts only.

**K-7 · TLS trust model plants a broad CA on every Windows PC** — *Verified*
- `compose/deploy.sh:95-100`: `openssl req -x509` with no `basicConstraints` → `CA:TRUE`, no name
  constraints; key `chmod 644`.
- `scripts/windows-trust-rag-tls.ps1:32,131-137`: TOFU (`{ $true }` callback) and installs whatever cert is
  presented into `LocalMachine\Root`. Whoever reads `rag.key` or MITMs first install can sign for *any*
  domain on every police PC.
- **Fix:** offline CA with `nameConstraints=permitted;DNS:.rag.local`; `CA:FALSE` leaf with `serverAuth`
  EKU; key 600; distribute CA by GPO with thumbprint pinning; drop stale SANs (nodered/qdrant/ollama/…).

**K-8 · Live credentials in git history** — *Verified, values not reproduced*
- `auto/config`: K3s kubeconfig with a `system:masters` client cert/key (valid to 2027-03) — commits
  `bc82a8b`, `e421fe3`, `43f1bc6`, deleted `9422abf`.
- `auto/tls.key`: `CA:TRUE` private key for `rag.local` (valid to 2027-03) — `bc82a8b`…`9422abf`.
- `.vscode/mcp.json:9`: `gbox2_` developer key (`f3c0823`, `8a6d31d`); no current consumer found.
- History must not be rewritten (§7.1) → **rotate**: retire/rotate K3s CA on any box that used it; remove
  that `rag.local` cert from every Windows Root store; rotate the dev key and drop the file.

**K-9 · No encryption at rest; plaintext backups** — *Verified absent*
- No LUKS/dm-crypt anywhere. Qdrant payloads hold full chunk text of Protected A/B/C; `shared` volume,
  Docling scratch and Docker logs (filenames) are plaintext under `/var/lib/docker`.
- `compose/BACKUP.md:24-39`: `pg_dump`/volume tarballs to `~/kuloko/backups`, default perms, unencrypted.
  `.env` (holds the TOTP encryption key) is not backed up → restore loses TOTP.
- **Fix:** LUKS2 + TPM2/PIN (or Clevis/Tang), encrypted swap; `age`/`gpg` backups to an offline recipient
  with `umask 077`; escrowed secrets backup. Get an accreditation view on Protected C on this hardware.

**K-10 · Runtime internet dependence, no egress control** — *Verified (config)* — see §4.
- No network is `internal: true` (`docker-compose.yml:33-40`). Node-RED `apk add qpdf bash` +
  `npm install form-data` as root on every boot (`:383-384`, unpinned, `|| true`); `ollama-pull` every `up`
  (`:470-495`, mutable tags); no `QDRANT__TELEMETRY_DISABLED`; no `HF_HUB_OFFLINE`/`TRANSFORMERS_OFFLINE` on
  docling/sparse-embed/reranker.
- **Fix:** `internal: true` on `kuloko-internal`; derived pinned Node-RED image with qpdf/bash/form-data
  baked in; `ollama-pull` behind an opt-in profile; offline/telemetry env vars; host DROP rules in the
  `DOCKER-USER` chain.

### Medium

| ID | Finding | Where | Fix |
|---|---|---|---|
| K-11 | Agent briefs classified only by *cited* sources, but store all gathered sources/findings → readable at a lower level | `agent.py:368-409` | Classify at max of everything stored |
| K-12 | Losing compartment membership doesn't revoke access to past agent runs/briefs | `agents.py:399-500` | Store run compartment set; re-check on fetch |
| K-13 | Upload size unbounded (Caddy, API); Office files read fully into memory in a 512 MB container → API crash, in-flight agent runs fail | `gateway.py:546`, Caddyfile | `request_body max_size` + API cap; `ZipFile` on spooled file |
| K-14 | One `compartments.manage` holder can self-grant any compartment / bulk-release (audited, no second approval) | `compartments.py:291,533` | Two-person approval, or alert when granter is in target group |
| K-15 | Offline bundle targets legacy K3s path, misses current images, no checksums/signatures, `chmod 777` | `offline/*` | Compose-native bundle: digests + SHA-256 + detached signature verified before `docker load` |
| K-16 | No container hardening: no `cap_drop`, `no-new-privileges`, `read_only`, `pids_limit`; most services root; several without mem limits/healthchecks | `docker-compose.yml` | Add per service, non-root `USER` in our Dockerfiles |
| K-17 | Floating tags / unpinned builds (`node-red:latest`, `curl:latest`, `caddy:2-alpine`, …; pip without hashes; HF fetch without revision) | compose, Dockerfiles | Digests, `--require-hashes`, pinned model revisions (overlaps CLAUDE.md §11) |
| K-18 | Mike's Postgres superuser `root`/`password` default | `docker-compose.yml:88-89`, `deploy.sh:58-59` | Generate in `deploy.sh` like other secrets (with Mike) |
| K-19 | Login open redirect: `callbackUrl` accepts `//host` and `/\host` | `ui/src/components/auth/LoginForm.tsx:49` | Require `^/(?![/\\])` or same-origin compare |
| K-20 | Host baseline: legacy docs open 1880/30432/6443 in ufw; DNS 1.1.1.1/8.8.8.8; NTP `ntp.ubuntu.com`; no SSH baseline | `appliance/ubuntu.md`, `NOTES.md` | Appliance host baseline; local NTP source for audit timestamps |
| K-21 | rag-ui mounts `shared` RW and receives unused `NEXTAUTH_SECRET`, `ADMIN_SEED_PASSWORD`, `DEVELOPER_API_BOOTSTRAP_KEY` | compose | Drop volume and secrets |

### Low / Info

- **Auth hardening** (`security.py:72`, `auth.py:249`, `users.py:182`): TOTP replay within ±1 step; TOTP
  optional for admins; `/auth/password` failures not rate-limited; `reset-totp` doesn't revoke sessions;
  LAN-triggerable admin lockout (5 bad passwords); `/totp/enroll` doesn't re-prompt password.
- Any `agent.create` holder can edit any agent incl. lowering its ceiling (`agents.py:191`).
- Audit log: `actor_user_id ON DELETE SET NULL` + app role DELETE on `users` → user deletion rewrites audit
  rows; some refusals (409, TOTP challenge fail, admin floor) unaudited; `reset_admin_password` logs target
  as actor.
- `reset_admin_password.py` promotes *any* named user to Administrators; emergency procedure doc says
  sign-out refreshes permissions but the cache is 600 s by user id.
- `_document_exists` uses unescaped `LIKE` (`documents.py:210`); non-UUID ids → 500 instead of 404.
- No CSP header (no XSS sink found — defence in depth).
- Chat payloads/drafts in `sessionStorage` survive logout on shared PCs.
- `.env` written under default umask before `chmod 600` (`deploy.sh:46-89`); `mode.sh:58` `source`s
  `.mode.state`.
- Client IP from first `X-Forwarded-For` (`deps.py:42-44`) — set Caddy `trusted_proxies` and uvicorn
  `--forwarded-allow-ips`.
- `ui/.dockerignore` excludes `.env.local` but not `.env`.
- `kuloko.service` unhardened; boot path may build images (needs network) if any are missing.
- Sidecars accept unbounded input (pre-ingest 512 MB PyMuPDF, sparse-embed lists) — internal DoS.
- Legacy `integrations/vscode-gbox2`, `connect/*.vsix` target endpoints that no longer exist and write an
  API key to `.vscode/mcp.json` — retire.
- K3s leftovers in `auto/` (privileged node-exporter, Grafana `admin`, `curl | sh`, Azure DevOps GitOps) —
  remove from production images (§11).
- `wifi.md` describes NAT to the internet and public DNS — conflicts with the air-gap posture.

---

## 3. Findings — Windows client (`windows-client/`)

| ID | Sev | Finding | Where | Fix |
|---|---|---|---|---|
| W-1 | High | Trust store is `%PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem`; `C:\ProgramData` lets Users create subfolders and the per-user installer can't lock it → any local user plants a CA → LAN MITM of passwords, cookies, classified uploads | `src-tauri/src/commands/mod.rs:894-901`, `tauri.conf.json` (`currentUser`) | Per-machine install / elevated provisioning with admin-only ACL; refuse CA unless owned by Admins/SYSTEM; pin leaf/SPKI |
| W-2 | High | Release build falls back to `C:\kuloko-spike\venv\Scripts\python.exe`, `C:\Projects\Kuloko\sidecar\…py`, `C:\kuloko-spike\models\…` — all creatable by any authenticated user → code exec as the officer with every document | `commands/mod.rs:909-929`; also `dev.bat`/`test.bat` prefer `D:\` | Package sidecar in install dir; exe-relative admin-owned paths; dev defaults behind `#[cfg(debug_assertions)]`; fail closed |
| W-3 | High | Docling/Python exceptions carry the full source path → logged at warn into `%LOCALAPPDATA%\Kuloko\Prep\logs` (contradicts "no filenames") | `pipeline/mod.rs:289`, `sidecar/kuloko_prep_sidecar.py:647` | Send only `error_kind` + exception class |
| W-4 | Med | reqwest follows redirects, allows https→http; 307/308 re-sends login body | `appliance/client.rs:99-110` | `redirect(Policy::none())`, `https_only(true)` |
| W-5 | Med | `inspect_files` accepts arbitrary IPC paths that are then uploaded | `commands/mod.rs:457-576` | Run file dialog in Rust; frontend gets row ids |
| W-6 | Med | Offline flags don't cover RapidOCR (modelscope.cn) / EasyOCR (GitHub) downloads — *Suspected* | `kuloko_prep_sidecar.py:246-254` | Explicit model paths + probe-time existence check; socket guard |
| W-7 | Low | Appliance URL user-typed (UI default `http://127.0.0.1:8787`); `icacls`/`ffmpeg` resolved via PATH and grant by `%USERNAME%`; unsigned build; no sidecar lockfile; session not revoked on window close; unused unscoped `opener:allow-open-path` | various | See descriptions |

Client strengths: `rustls-tls-manual-roots` with no public roots and no `danger_accept_invalid_*`
(build-time egress check), strict CSP, `withGlobalTauri:false`, no shell/fs/http plugins or updater,
in-memory cookie jar, zeroized `Redacted` secrets, Docling spawned with fixed args in an ACL'd private dir,
zip-bomb limits, no HTML sinks, no build output committed.

---

## 4. Air-gap inventory (outbound internet dependencies)

| Phase | Component | Destination | Location | Status |
|---|---|---|---|---|
| **Runtime, every boot** | Node-RED `apk add qpdf bash` | Alpine CDN | compose `:383` | Verified |
| **Runtime, every boot** | Node-RED `npm install form-data` | registry.npmjs.org | compose `:384` | Verified |
| **Runtime, every `up`** | `ollama-pull` (3 models) | registry.ollama.ai | compose `:470-495` | Verified |
| Runtime | Qdrant telemetry (not disabled) | telemetry.qdrant.io | compose `:101-107` | Config verified |
| Runtime | Docling EasyOCR/layout models if not baked | huggingface.co, github.com | compose `:144-213` | Suspected |
| Runtime | fastembed cache check (no `HF_HUB_OFFLINE`) | huggingface.co | sparse-embed / reranker | Suspected |
| Runtime | Windows client RapidOCR/EasyOCR | modelscope.cn, github.com | sidecar | Suspected |
| Boot | `deploy.sh` builds/pulls missing images | Docker Hub, PyPI, npm | `deploy.sh:117-135` | Verified |
| Build | base images, pip, pnpm, HF models, torch cu128 | various | Dockerfiles | Verified (build-time, expected) |
| Legacy | get.docker.com, nvidia.github.io, nodesource, dev.azure.com | — | `auto/`, `offline/` | Verified (K3s path) |
| Host | DNS 1.1.1.1/8.8.8.8, NTP ntp.ubuntu.com | — | `NOTES.md`, OS default | Verified/default |
| Clean | Next.js telemetry off, self-hosted fonts, Docling remote services off | — | `ui/Dockerfile:31,43` | Verified |

**Recommended acceptance test:** bring the stack up on a host with egress DROPped and run the full §4
regression. Any of the "Runtime" rows will show up there.

---

## 5. What is done right

Caddy is the sole port publisher with side doors closed and `/internal/*` unrouted; TLS 1.2/1.3 + HSTS and
security headers; opaque Redis sessions with idle+absolute expiry, re-validated each request and revoked on
password change/deactivation; argon2id with dummy-hash timing equalisation and per-user + per-IP lockout;
CSRF custom header + SameSite=Strict, no CORS; all SQL parameterised (f-string SQL only uses whitelisted
columns); retrieval gated server-side by clearance (collection choice) and compartments (fail-closed,
before rerank), agents use min(agent, invoker) clearance and compartment intersection; Node-RED generation
only sees API-supplied chunks; LLM output rendered as plain text, downloads as attachments with `nosniff`
and a safe content-type list; audit log and legal holds INSERT/SELECT only; constant-time HMAC callbacks;
no default admin (bootstrap CLI + forced change); least-privilege app DB role with separate migrator;
Redis `requirepass`; secrets generated with `openssl rand` and required via `:?`; Next telemetry off;
reranker/sparse models baked, no `trust_remote_code`/pickle; Next.js `15.5.20` (CVE-2025-29927 patched,
middleware not used for auth).

---

## 6. Remediation order

1. **K-1** — filename allow-list in kuloko-api (one-line gate, closes K-5 too) + flow patch script removing
   shell strings. *Do this before the box holds real data.*
2. **K-2, K-10** — detach internal services from `kuloko-proxy`, remove `static-files`, Qdrant key,
   Node-RED `settings.js`, `internal: true`, pinned Node-RED image. These also contain any future K-1.
   (Mike's services — Mub decides.)
3. **K-3, K-4, K-6** — classification integrity and no-oracle consistency in the API/flow.
4. **K-8** — rotate the history-exposed K3s and TLS credentials.
5. **W-1, W-2, W-3** — before the Windows client ships to any shared workstation.
6. **K-7, K-9** — PKI and encryption at rest before any customer deployment.
7. Medium/Low as backlog; add a "no egress" run to the regression gates.

*Constraints honoured in these recommendations:* no history rewrite (rotate instead, §7.1); flow changes
only through new `scripts/patch-flows-*.cjs` (§7.4); changes to Mike's service definitions flagged for
Mub (§7.4/§7.5).
