# Kuloko deployment comparison — K3s (as-built) vs Docker Compose (ratified)

**The question:** holding the application identical, is single-box deployment and
operation *dramatically* simpler under Compose than Kubernetes — simple enough to
ship drop-in with no on-site tuning, as the requirements intend?

**Short answer: yes, and the gap is large.** Same images, same Node-RED flow, same
env, same service names — only the orchestration layer differs. On that one
variable, Compose removes an entire substrate (control plane, CNI, ingress
controller, GPU device plugin, RuntimeClass, host-level containerd edits) and the
per-site tuning that substrate forces. Evidence below.

> Scope note: this compares the **as-built** app under two orchestrators. Both
> sides carry the same known app bugs (embed-tag mismatch; sparse vectors not
> landing; the UI-middleware-gated ingestion callback 401). Neither is "fixed"
> here, so they don't affect the comparison.

> **Verified, not theoretical.** The Compose stack was brought up on MUBAI
> alongside the live K3s stack and exercised end to end: all services healthy,
> `/upload` → Docling→embed→Qdrant (`points_count=2`), `/query` → a correct
> grounded answer through Caddy, GPU bound to Ollama alone, and the same
> carried-over bugs reproduced. See README → *Verification*.

---

## 1. Bare box → running stack

### K3s path (from `auto/deploy.sh`, `auto/DEPLOY.md`)

1. Provision the host; ensure ≥15 GB free for containerd image storage (preflight
   in `deploy.sh:35-52`).
2. Install **k3s** itself (the control plane: API server, scheduler, controller-
   manager, etcd/SQLite, kubelet, **Traefik** ingress, CoreDNS, **Flannel CNI**).
3. Install the **NVIDIA Container Toolkit**, then **edit host containerd config**
   (`/var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl`) to register the
   `nvidia` runtime and make it default; **restart k3s** (`deploy.sh:447-510`).
4. Apply the **NVIDIA device plugin** DaemonSet, then apply a **time-slicing
   ConfigMap** (`replicas: 2`) and **patch the DaemonSet** to mount it and set
   `CONFIG_FILE` so one physical GPU advertises as 2 (`deploy.sh:524-590`).
5. Build the two local images and **import them into k3s containerd** (`ctr images
   import`) because there's no registry (`deploy.sh:352-377`).
6. Create namespace, secrets (4 of them), configmaps, a **StorageClass** +
   **6 PersistentVolumes** + **7 PVCs** with `WaitForFirstConsumer` binding.
7. Apply ~12 Deployments/Services, **2 Jobs** (qdrant-init, ollama-pull), and the
   **Traefik Ingress + 2 Traefik CRDs** (`Middleware`, `ServersTransport`).
8. **Re-apply ~40 env vars** to Node-RED and rag-ui via `kubectl set env` *after*
   apply, because the manifest literals are first-boot-only and the authoritative
   values live in `deploy.sh` (`deploy.sh:674-719`). Reading a manifest alone
   misleads (`OVERVIEW §4.5`).
9. Generate/trust a TLS secret (`rag-tls`) out of band.

`deploy.sh` is **968 lines** of orchestration to make all of that deterministic.

### Compose path (from `compose/deploy.sh`)

1. Provision the host; install Docker Engine + Compose + NVIDIA Container Toolkit.
2. `./deploy.sh` — which: generates `.env` (random secrets) and a self-signed cert
   on first run; builds the two local images; `docker compose up -d`.

`deploy.sh` is **121 lines**. There is no image import (Compose builds in place),
no host containerd surgery, no device plugin, no time-slicing patch, no post-apply
env re-application (env is declared once, in the compose file).

**Commands from bare box to running stack:** K3s ≈ 9 distinct stages wrapped in a
968-line script; Compose = install Docker, then one command (121-line script).

---

## 2. Moving parts each requires

| Moving part | K3s (as-built) | Compose (this build) |
|---|---|---|
| Control plane | API server, scheduler, controller-mgr, etcd/SQLite, kubelet | **none** |
| Cluster networking | Flannel **CNI** | Docker bridge (2 user networks) |
| Ingress | **Traefik** controller + `Ingress` + 2 Traefik **CRDs** | **Caddy** (1 container, 1 `Caddyfile`) |
| Service discovery | CoreDNS (`*.rag.svc.cluster.local`) | Docker DNS (service names) |
| GPU sharing | NVIDIA **device plugin** + **time-slicing ConfigMap** + **RuntimeClass** + DaemonSet patch + **host containerd edits** | one `deploy.reservations.devices` line; **Ollama is the sole GPU consumer** |
| Storage | StorageClass + **6 PV** + **7 PVC** (`WaitForFirstConsumer`) | 9 named volumes (auto-created) |
| Init jobs | 2 `kind: Job` + `backoffLimit`/`restartPolicy` | 2 one-shot services (`service_completed_successfully` gate) |
| Image delivery | build + `ctr images import` into containerd | `compose build` (in place) |
| Config authority | manifest literal → `kubectl set env` → `custom.conf` → CLI (4 layers) | one `.env` + compose defaults (1 layer) |
| Secrets | 4 `kind: Secret` objects | 1 `.env` (Docker secrets optional) |

Concretely countable on the GPU substrate alone: **4** RuntimeClass references,
a device-plugin DaemonSet, a time-slicing ConfigMap, and **36 lines** of
device-plugin/containerd/`nvidia-ctk` logic in the K3s `deploy.sh` — **all of which
have no Compose equivalent.** The single GPU is handled by *not sharing it*.

---

## 3. What requires manual per-site tuning (the crux)

This is where "drop-in, no architect on site" is won or lost.

### K3s — per-site tuning is real and unavoidable

- **Host containerd reconfiguration.** The deploy edits the node's containerd
  template and restarts k3s. On the WSL substrate this path is special-cased
  ("`[WSL] Skipping containerd NVIDIA reconfig`", `deploy.sh:477`) — i.e. the GPU
  story already needed a per-substrate branch.
- **GPU time-slicing is the headache.** One physical GPU is forced to advertise as
  2 virtual GPUs so Ollama and Docling-GPU can share it. `auto/GPU-TROUBLESHOOTING.md`
  is **12 KB** of failure modes (allocatable-GPU count wrong, RuntimeClass missing,
  dcgm `KUBERNETES_VIRTUAL_GPUS`), and `OVERVIEW §2` records that *this is exactly
  the mechanism that failed on this WSL substrate*. This is per-site, per-driver,
  per-substrate tuning that needs someone who understands the device plugin.
- **Post-apply env re-application.** ~40 env values are authoritative in `deploy.sh`,
  not the YAML; a field tech editing a manifest would get the *wrong* (first-boot)
  values silently (`OVERVIEW §4.5, obs #9`).
- **Ingress timeouts as CRDs.** Long `/query` (up to 600s generate) needs a Traefik
  `ServersTransport` (`responseHeaderTimeout 660s`) wired by annotation; editor
  websockets need a long `idleConnTimeout`. Site-specific proxy knobs expressed as
  cluster CRDs.
- **PV/PVC binding.** 6 PVs are pinned to host paths under `/mnt/data` with
  `WaitForFirstConsumer`; a path/permission mismatch is a per-site failure.

### Compose — what's left to tune is trivial and declared

- **Placement:** clean-box vs alongside is a **flag** (`./deploy.sh alongside`),
  which only changes Caddy's published ports (`:8080/:8443`) and `RAG_PUBLIC_URL`.
- **GPU:** one device reservation; **no time-slicing to tune** because there's only
  one consumer. The "lock" is structural, not configured. (`README` → GPU mode-lock.)
- **Proxy timeouts:** Caddy streams SSE and has no default response cutoff — the
  600s generate just works; no CRD, no annotation.
- **Secrets/cert:** generated on first run. Per-site change = edit `.env`.

**Net:** K3s needs a person who can debug a GPU device plugin and a CNI/ingress on
site. Compose needs someone who can run one script and edit a `.env`.

---

## 4. Lines / files of config to maintain

| | Files | Lines |
|---|---|---|
| K3s core app manifests (excl. monitoring 730, gitops 66) | 17 YAML | **~1,452** |
| K3s orchestration script | 1 | **968** |
| **K3s total to maintain** | **18** | **~2,420** |
| Compose — all runtime config (base + 3 overrides + Caddyfile + init + nginx + deploy + teardown) | 9 | **789** |

The Compose number *includes* all three deployment-mode overrides and the
deploy/teardown scripts. The application (images, flow, UI) is byte-identical
across both, so none of it appears in either column. Roughly **3× less config**,
and it's all in one declarative file plus thin overrides rather than split between
YAML and an imperative 968-line installer.

---

## 5. Could a non-specialist field tech deploy this from a runbook, no architect on site?

- **K3s: realistically no.** The happy path is scriptable, but the moment GPU
  allocation, the device plugin, time-slicing, the CNI, or an ingress CRD
  misbehaves — and on a fresh substrate the GPU path already needed a WSL branch
  and ships a 12 KB troubleshooting guide — recovery requires Kubernetes + NVIDIA
  device-plugin expertise. The 4-layer config authority means "just edit the YAML"
  is a trap. This is an architect-on-call deployment.

- **Compose: realistically yes.** Install Docker, run `./deploy.sh`, add `hosts`
  entries, open the URL, log in. The GPU is handled by giving it entirely to
  Ollama (no sharing to misconfigure). Failure surface is `docker compose ps` /
  `logs`. A runbook of a dozen lines covers it. This matches the spec's Phase-1
  appliance intent.

---

## 6. Conformance to the ratified spec

| Requirement | Compose (this build) | K3s (as-built) |
|---|---|---|
| **DCK-04** single `docker-compose.yml` source of truth | ✅ one file + thin mode overrides | ❌ K8s manifests + 968-line `deploy.sh` |
| **DCK-05** two networks; only the proxy publishes host ports | ✅ `kuloko-internal` + `kuloko-proxy`; only Caddy maps ports | ❌ N/A (k8s Services/Ingress; also a Postgres NodePort `30432`) |
| **DCK-03** Docker json-file log rotation (100 MB × 5) | ✅ on every service | ❌ k8s/containerd logging, not the spec'd driver |
| **DCK-06** multi-stage/slim images | ✅ ui 3-stage, sparse-embed python-slim (unchanged from as-built) | ➖ same images, no compose packaging |
| **CDY-01** Caddy 2 reverse proxy | ✅ | ❌ Traefik (different proxy) |
| **CDY-02** binds 80/443 | ✅ (8080/8443 alongside) | ➖ Traefik binds 80/443 |
| **CDY-03** TLS 1.2+ | ✅ `protocols tls1.2 tls1.3` | ➖ Traefik TLS |
| **CDY-04** HTTP→HTTPS 301 | ✅ explicit `redir … 301` | ➖ Traefik redirect |
| **CDY-05** security headers | ✅ HSTS/nosniff/frame/referrer | ❌ only a CORS middleware |

The **Compose build satisfies DCK-04, DCK-05, and CDY-01…05**; the K3s build
satisfies none of the Docker/Caddy-specific requirements because it implemented a
different orchestrator and proxy. (Rate-limiting under CDY is deferred for the PoC
— add the `caddy-ratelimit` module for production.)

---

## 7. Assessment *(opinion — clearly labelled)*

- The comparison isn't close on the question asked. Kubernetes earns its
  complexity with multi-node scheduling, rolling fleets, and self-healing across
  machines — **none of which this single-box appliance uses.** On one box it's pure
  overhead, and the GPU device-plugin/time-slicing layer is overhead that
  *actively failed* on the target substrate.
- The single biggest simplification is conceptual: **stop sharing the GPU.** Once
  you accept that ingest and serve are phased (not concurrent) and that Docling is
  CPU-bound anyway, the entire time-slicing apparatus evaporates and Ollama just
  owns the card. That one decision deletes a RuntimeClass, a device plugin, a
  ConfigMap, a DaemonSet patch, and host containerd edits.
- Caddy vs Traefik is a wash technically, but Caddy-as-one-container with a
  ~90-line `Caddyfile` is far more legible to a field tech than Traefik
  annotations + CRDs spread across a cluster.
- Honest caveat: Compose gives up what the appliance doesn't need — multi-node
  HA, declarative self-healing, rolling updates. For a drop-in single-box
  appliance deployed by non-specialists, that trade is strongly correct and is
  exactly what the requirements ratified.

**Verdict:** the ratified Compose architecture is dramatically simpler to deploy
and operate on a single box, and is the one that can ship drop-in with no on-site
tuning. The evidence supports building the appliance on Compose + Caddy as the
requirements specify.

---

## 8. GPU mode-lock (single GPU) — design + measured evidence

The appliance has **one** GPU and two phases that never run at once: **serve**
(live queries) and **ingest** (batch document processing). The mode-lock dedicates
the card to the active phase and *enforces* that the two never contend. This
replaces the K3s "2 virtual GPUs" time-slicing that failed on WSL.

**Mechanism (`mode.sh` + compose overrides):**

| | Serve (default, boots here) | Ingest |
|---|---|---|
| GPU | Ollama, 14B chat model hot (`KEEP_ALIVE=30m`) | Ollama embed-only (`KEEP_ALIVE=0`); Docling-GPU **opt-in** |
| Docling | CPU (card hidden) | CPU by default; `--gpu-docling` flips to CUDA |
| Switch | `./mode.sh serve` | `./mode.sh ingest [--gpu-docling]` |

`mode.sh` adds three things the bare overrides lacked: a **`flock`** so two switches
can't double-allocate the card, a **`.mode.state`** marker (boots back into serve via
`kuloko.service`), and a **drain/refuse policy** (won't cut over a live query or a
half-finished batch; `--wait`/`--force` to override).

**The headline finding — confirm before committing, per the brief:** we measured the
ingest time-split on MUBAI and **GPU-Docling gives no speedup**, so it is opt-in,
not the default.

| 30-page scanned PDF (real OCR) | CPU-Docling | GPU-Docling |
|---|---|---|
| Convert wall-time | **55 s** | **49–56 s** |
| GPU utilisation during convert | — | **~6 % mean** (96 % CPU-bound) |
| Embedding (whole doc) | ~1 s | ~1 s |

The Docling *convert* pipeline (PDF rasterisation, layout, table structure,
serialisation) is ~96 % CPU-bound; easyocr neural inference — the only GPU-eligible
part — is a thin slice, and CPU-Docling already runs 8 OCR threads. Ingest
wall-time is ~98 % convert / ~2 % embed. **Moving OCR to the GPU can't speed up a
CPU-gated pipeline.**

Two bugs were fixed so GPU-Docling *can* use the card at all (it would otherwise
silently run CPU): docling reads `DOCLING_DEVICE` not `DOCLING_SERVE_DEVICE`; and
the stock image's torch is cu130 (CUDA 13) vs MUBAI's 12.8 WSL driver — fixed with
a derived cu128 image. These also bite the **dual-GPU future**, where GPU-Docling
*does* pay off (pin Ollama→device 0, Docling→device 1, no lock).

**Assessment (opinion):** on one card, the honest mode-lock is "Ollama owns the
GPU; ingest just retunes it, under a lock." The added value this round is the
operational safety (lock + state + drain + serve-on-boot), the *fixed and
demonstrated* GPU-Docling path for when a second card lands, and — most
usefully — the measurement that stops anyone shipping an 8.6 GB GPU image and a
torch downgrade for a 0 % throughput gain.

### Pre-ingest router tells the same story

The `pre-ingest` profiler sidecar (PyMuPDF; `pre-ingest/`) classifies each PDF up
front — born-digital (`text_fast`) vs scanned (`ocr`) — so the flow routes
deterministically instead of guessing by filename hash. Crucially it emits a
*device-agnostic work type*: it never says "GPU". The OCR **device** is the
flow's choice, and it is reconciled with the finding above:

| Work type | Default device | GPU pod used when |
|---|---|---|
| `text_fast` (born-digital) | CPU Docling (`DOCLING_CPU_SHARE%`) | n/a — no OCR |
| `ocr` (scanned) | **CPU Docling** | `GPU_DOCLING_ACTIVE=1` only |

So **scanned docs OCR on CPU Docling by default** — because GPU-Docling gives no
speedup on this ~96 % CPU-bound convert pipeline (table above). GPU-OCR stays
behind exactly the same opt-in as everything else: `./mode.sh ingest
--gpu-docling`, which sets `GPU_DOCLING_ACTIVE=1` in `.mode.state` and recreates
node-red so its router (`docling convert URL (routed)`, patched by
`scripts/patch-flows-preingest.cjs`) sends `ocr` passes to the GPU pod. Its real
home is the dual-GPU future. On the cc-corpus measurement set this is ~21 % of
docs (157 / 742) routed to OCR, all CPU by default. The old flow rule — "OCR
passes always run on the GPU pod" — was the one place that contradicted the
finding; it is now replaced.

#### The PyMuPDF fast-path is now a real third route (not just benchmarked)

Until this pass, `text_fast` only told the flow to run Docling with OCR *off* —
born-digital docs still went through the full Docling convert/poll/result
pipeline. The ~557×-faster / 0.92-cosine-equivalent PyMuPDF extraction lived
only in the isolated `bench_fastpath.py` harness. **That gap is now closed:** for
born-digital, *no-table* docs the sidecar extracts the text itself with PyMuPDF
and returns it inline, and the flow indexes it **without ever calling Docling**.

What changed (same app, same images, only routing + the sidecar return path):

- **Sidecar (`pre-ingest/server.py`, `profiler.py`).** `POST /v1/profile` now,
  when `route==text_fast && !has_tables`, runs `profiler.extract_text_bytes()`
  and returns `markdown` + `signals` (`chars_per_page`, `img_coverage`,
  `table_coverage`) inline. The extraction is the *same function* the benchmark
  validated — `bench_fastpath.fast_extract()` now imports `profiler.extract_text`,
  so the two can't drift. OCR / table-bearing / thin docs return the
  classification only (no markdown) and the flow falls through to Docling.
- **Minimum-text guard (`PRE_INGEST_FASTPATH_MIN_CHARS`, default 200).** If the
  full PyMuPDF extraction strips to fewer than 200 chars, the sidecar returns
  `fast_path:false, fast_path_skip:"thin_text(<200)"` and **no markdown** — the
  doc is forced onto Docling instead of being indexed near-empty. *Why 200:* the
  profiler's `T_text` floor is 100 non-whitespace chars **per page**; 200 total
  is ~two pages above that floor, the point below which a born-digital doc is
  effectively contentless and Docling/OCR is more likely to recover more than a
  raw text pull. This mirrors the existing "no text → `failed/`" philosophy.
- **Node-RED (`patch-flows-preingest.cjs`).** `[pi apply]` gained a second output
  wired straight to `extract + chunk (+ OCR retry)`. On a usable `text_fast`
  result it sets `msg.payload = {md_content, filename}` and takes out1 — skipping
  build-multipart → convert → poll → result entirely. Everything else takes out0
  to Docling, unchanged. The Catch-node fail-safe is intact: a sidecar error or
  malformed reply leaves `resp` without a route and falls through to Docling, so
  a sidecar hiccup can never drop or empty-index a doc. The chunker is
  provenance-agnostic — it just needs `doc.md_content`, which the fast-path
  supplies — so no chunk-node changes were needed.
- **Qdrant payload `parser` tag.** Every chunk now carries a queryable `parser`
  field: `pymupdf` (fast-path), `docling-ocr` (scanned), `docling-tables`
  (born-digital *with* tables), `docling-text` (Docling, no-OCR, no-tables — the
  fall-through case). Set once at routing time (`pi apply` / `build Docling
  multipart`) and threaded per-chunk through `accumulate embed (96)` into
  `build qdrant req`.

**Verification (live, on the running compose stack — pasted output, not summary):**

*1. Born-digital no-table doc takes the fast-path; Docling is never called.*
Dropped `fp_141715_engagement.pdf` (4 pp, born-digital, no tables) into `pending/`:
```
[pi apply] [pre-ingest] routed …/fp_141715_engagement.pdf -> text_fast (pymupdf, chars/page=2597, img_cov=0, table_cov=0, md_chars=12771)
[extract + chunk] [chunk-headings] 10 chunks from …/fp_141715_engagement.pdf (1 section(s), pass=fast)
```
Docling side — convert-request counts before vs after, and a filename grep:
```
              before   after
docling     :   5       5
docling-cpu :  25      25
docling     filename matches: 0
docling-cpu filename matches: 0
(no convert/POST in the 21:17:xx window on either replica)
```
Counts did not move and the filename never appears in either Docling log → the
fast-path doc reached Qdrant without Docling being invoked at all.

*2. The minimum-text guard triggers.* A constructed born-digital page with 126
non-whitespace chars (classifies `born_digital`/`text_fast`, *above* the scanned
threshold, but below the 200-char fast-path floor):
```
{ "route":"text_fast", "has_tables":false, "fast_path":false,
  "fast_path_skip":"thin_text(<200)", "_markdown_len":0 }
```
Live, the same file fell through to Docling rather than fast-path:
```
[pi apply] [pre-ingest] routed …/thin_142027.pdf -> docling (thin_text(<200))
```
(Docling then indexed its 144 chars as `docling-text` — i.e. the guard's job is
to refuse the fast-path and hand thin docs to Docling's own thin-text/OCR logic,
not to drop them.)

*3. Qdrant chunks carry the correct `parser` value.* Filter query result
(`source` is the basename — see the source-key note below):
```
filter parser=pymupdf -> source=fpfix_152758.pdf  chunk_index=2,7,9 … (10 pts)
per-doc parser labels (live scroll):
  fast-path(born,no-table)  fp_141715_engagement.pdf  chunks=10  parser=['pymupdf']
  thin-guard                thin_142027.pdf           chunks= 2  parser=['docling-text']
  tables                    tbl_142027.pdf            chunks=17  parser=['docling-tables']
  scanned                   ocr_142027.pdf            chunks=10  parser=['docling-ocr']
```
(The 53 points that predate this change carry no `parser` key — expected.)

*4. A table-bearing born-digital doc still goes to Docling.* `ASA Configuration.pdf`
(born-digital, 5/5 sampled pages have tables) was **not** swept into the
fast-path:
```
sidecar: { "route":"text_fast", "has_tables":true, "fast_path":false, "fast_path_skip":"has_tables", "_markdown_len":0 }
[pi apply] [pre-ingest] routed …/tbl_142027.pdf -> docling (has_tables)
→ Docling convert count rose; chunks tagged parser=docling-tables (17 chunks)
```

*5. A scanned doc is unaffected (no regression).* `2010 Final.pdf` (5 pp, image-only)
took the same OCR path as before:
```
[pi apply] [pre-ingest] routed …/ocr_142027.pdf -> docling (ocr)
[extract + chunk] [chunk-headings] dual: 1 full + 9 fragments from ocr_142027.pdf (7378 chars, 8 section(s), pass=ocr)
→ chunks tagged parser=docling-ocr (10 chunks)
```
Docling OCR ran and produced heading-structured markdown exactly as before.

*6. Wall-time on a live ingest (not the harness).* Same 4-page engagement doc,
end-to-end (drop in `pending/` → moved to `processed/`), through the real flow:

| Path | Route | End-to-end wall time |
|---|---|---|
| Fast-path | `text_fast` (pymupdf) | **2.12 s** |
| Docling | forced (guard raised) | **6.68 s** |

~3.1× end-to-end on this doc — deliberately *not* the harness's 557×, and the
gap is honest: 557× was *extraction-only* (PyMuPDF ms vs Docling seconds),
whereas end-to-end wall time is dominated by the embed + sparse-embed + Qdrant
upsert tail that **both** paths share. On a small 4-page doc that shared tail
swamps the extraction win; the advantage widens with document size (the 5-page
table doc took ~30 s through Docling, the scanned doc ~58 s). The number that
matters for a README is "fast-path indexes a typical born-digital doc in ~2 s vs
~7 s," with the multiple growing for larger docs.

**A query still answers from a fast-pathed doc** (query path untouched; serve
mode, qwen2.5:14b, 9.1 s) — proof the PyMuPDF chunks are retrievable and
generation-equivalent, not just present:
```
Q: What firm signed the T2 tax engagement letter and who was it addressed to?
A: …signed by BDO Canada LLP and addressed to Michael Rogers at MIRIS Systems Inc.
   Sources: fp_141715_engagement.pdf  (parser=pymupdf)
```

**Scope held: table-bearing born-digital docs are NOT fast-pathed in this pass.**
The benchmark's own table split is the reason: born-digital *with tables* drops
to ~0.905 cosine / ~0.86 jaccard, versus 0.97 / 0.94 for the no-table class a raw
PyMuPDF text pull loses the table's row/column structure that Docling's
`do_table_structure` reconstructs. Those docs stay on Docling and are tagged
`docling-tables`, so the split is auditable per-chunk in Qdrant. If we later want
to fast-path tables too, that's a separate, separately-validated change — not
something to fold in silently here.

**Known differences / what didn't behave as a naive reading would expect (stated
plainly, not buried):**

- *PyMuPDF text has no Markdown headings.* The chunker is heading-aware: Docling
  markdown carries `#` headings, so it chunks into many sections with a
  heading-path prefix; the fast-path's `get_text("text")` is plain text, so a
  fast-pathed doc chunks as a **single section** (the engagement doc: 10 chunks /
  1 section via fast-path vs 14 chunks / 12 sections via Docling). The chunker
  *works* — it doesn't require headings — but fast-pathed chunks lose the
  heading-path context prefix. Retrieval still answered correctly (check above),
  and this stays inside the validated scope (the benchmark measured raw
  `get_text("text")`, which is exactly what ships). Moving to a markdown-emitting
  extractor would be unvalidated scope, so it was not done.
- *Source-key consistency (caught during verification, then fixed).* The first
  cut set the fast-path chunk `source` to the full path
  (`/mnt/data/shared/rag-files/pending/…`), while Docling's result yields the
  **basename** — so the same logical doc would have keyed differently depending
  on route, breaking dedup / document-tracking / max-per-source grouping. Reading
  the actual Qdrant payloads surfaced it; `pi apply` now basenames the filename
  before handing it to the chunker, and a re-test confirmed
  `source=fpfix_152758.pdf` (basename) with `parser=pymupdf`, identical in form
  to the Docling routes.
- *Telemetry callback does not carry a route/parser signal.* I checked end-to-end:
  the BFF ingestion callback (`emit ingestion callback`) payload is
  `{displayName, stage, attemptNumber, occurredAt, chunkCount, documentId, …}` —
  it never carried route/parser, and this change does not add it (that would mean
  touching the BFF/UI, out of scope). The route decision *is* observable two
  ways that were verified above: the per-file `[pre-ingest] routed … -> …` log
  line in Node-RED, and the per-chunk `parser` field in Qdrant. Separately, the
  callback POST currently returns `401 (secret mismatch)` on this box — a
  pre-existing `INGESTION_CALLBACK_SECRET` mismatch unrelated to this change; it
  does not affect indexing (chunks land in Qdrant regardless).

**Reproducibility.** `patch-flows-preingest.cjs` is idempotent (re-run → "already
patched, no changes") and is the single source for the flow edits; `compose/
deploy.sh` seeds the regenerated `appliance/ragtiny.json` on boot. `docker compose
config` parses with the new `PRE_INGEST_FASTPATH_MIN_CHARS` env. One open
follow-up (flagged, not silently fixed): `patch-flows-preingest.cjs` is applied
manually and committed — it is **not** in `auto/deploy.sh`'s patch list (it never
was). The compose path is unaffected because it seeds the committed flow, but the
K3s `auto/deploy.sh` would not re-derive these edits from scratch until the patch
is added to its list.
