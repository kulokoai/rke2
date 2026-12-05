# Open Architecture Questions — running log (Decision 6)

Potentially-foundational learnings are **written down here rather than acted
on immediately**, and reviewed with the team (Mub / Mike / Paul) at each
sub-phase boundary (end of 1a, end of 1b) to decide their disposition:
**feed-forward** into the next WP, **scoped fix** within the current phase, or
**explicit foundational reconsideration** (which stops cadence for a
deliberate team decision + re-plan). See `docs/phase1-decisions.md`,
Decision 6. Never resolve an entry silently inside a work package.

Entry format: `OAQ-<n>` — title (raised in WP, date — status).

---

## OAQ-5 — Verbose prompts dilute retrieval: should the retrieval query be the user's question rather than the full rendered prompt? (raised WP2c, 2026-07-15 — open, recommendation recorded)

**Finding (from the WP2b/retrieval-fix work):** `/api/query` embeds
`body.query` — the full composer text — as the retrieval query. A rendered
prompt heavy with tone/format instructions ("respond formally, use headings,
cite policy numbers…") pollutes both the dense embedding and the sparse
keywords, so retrieval skews toward instruction-vocabulary and away from the
actual subject. Verbose org prompts measurably dilute recall.

**Option A — status quo: retrieve on the full composer text.** One source
of truth; what you see is what retrieves.
**Option B — retrieve on the user's "question" only** (e.g. the filled
variable values or a designated `{question}` token), generate on the full
text. Better retrieval precision, but introduces hidden state: after Apply
the composer is free text (P3 — editable before send), so two identical
composer texts would retrieve differently depending on whether a prompt
produced them, and edits to the "question part" would silently not affect
retrieval. That is an invisible behavioral fork of exactly the kind P3
exists to prevent.

**Recommendation (Claude, WP2c): stay with Option A for Phase 2.** The
P3/WYSIWYS property — the composer text is the single, visible input to the
gated query — outweighs the retrieval cost today, and hybrid RRF keeps
keyword anchors from the subject even amid boilerplate. Mitigate editorially
(author org prompts retrieval-lean: subject first, tone/format brief and
last — the Builder's char-budget counter already nudges this way). If
dilution proves painful in real use, the fix should be a VISIBLE feature —
e.g. a separate "retrieval focus" field in the composer the user can see and
edit — never a hidden query split. Natural review point: Phase 3 Agent
Studio, where structured prompt execution makes an explicit
question/instructions split first-class. **Clearance note:** either option
is gating-neutral — retrieval stays clearance-filtered by rank regardless of
what text is embedded; this OAQ is about relevance, never access.

## OAQ-2 — Re-upload reclassification leaves stale vectors (raised WP1a-1, 2026-07-06 — **RESOLVED 2026-07-10, WP1a-5**)

**RESOLVED by WP1a-5's purge machinery, exactly as scoped.** The upload
gate now detects a reclassification (`reclassified_from`) and immediately
removes the document's vectors — exact resolved names, split pages
included — from every collection except the new target, before the fresh
ingest runs; the per-collection counts land in the `ingest.upload` audit
row (`stale_vectors_removed`). Acceptance Part 8 proves it end to end:
a fixture uploaded at Protected A and re-uploaded at Protected B has ZERO
remaining A-level vectors and full B-level indexing. Up-classifying a
document no longer leaves readable copies at the old level.

Original finding, for the record: re-upload at a different level updated
`document_classifications` and routed the NEW embedding correctly, but
deterministic point IDs only overwrite within the same collection, so the
old collection kept serving the stale copy.

## OAQ-4 — Clearance-ceiling editing UI (WP note, raised at the WP1a-2 checkpoint, 2026-07-07 — deferred, not foundational)

Assigning a group's clearance ceiling still requires psql
(`INSERT INTO group_classifications ...`). WP1a-3 added READ-ONLY display
(each group's ceiling on the Groups screen, each user's effective clearance
on the Users screen and in /me), so operators can always see the state, but
editing lands in a later WP — natural home: alongside WP1a-4's admin-screen
work or a small dedicated slice after it (a per-group ceiling select on the
Groups screen; server-side PUT behind groups.manage; audited; calls
invalidate_permissions()). Not architectural — just scheduled work; recorded
here per Mub so it isn't lost.

## OAQ-3 — Ingest finalize never completes for part of the corpus; silent re-ingest loop (raised WP1a-1, 2026-07-07 — **RESOLVED FOUNDATIONALLY 2026-07-08**: finalization migrates OUT of Node-RED into native kuloko-api code)

**FOUNDATIONAL RESOLUTION (2026-07-08, explicit team decision — this entry
is the Decision-6 record).** The flow's finalize/completion tracker has now
failed **three distinct ways**:

1. **Docling poll-routing** (primary cause, fixed 2026-07-07 by
   `patch-flows-docling-task-affinity.cjs`) — convert submitted to one
   Docling instance, status polled on the other; ~half the corpus by
   filename could never index.
2. **Spaced-filename flow-context key parse bug** (fixed 2026-07-07,
   commit `55a7557`) — Node-RED parses context KEYS as property
   expressions; `flow.get('ingestUpsertFailed:' + path)` threw on spaces
   *after* the dedupe guards were released → 2-second silent re-ingest
   loop for any filename containing a space.
3. **Large multi-hundred-page split PDFs** (2026-07-08) — 2,067 split-page
   files (no spaces — a distinct trigger) looping in `pending/`, pinning
   the GPU on the embedding model. Quarantined to `failed-oaq3-recheck/`.
   **Root cause CONFIRMED from the quarantined evidence:** the tracker's
   multi-file return path. When ONE 96-chunk embed batch completes
   SEVERAL files at once (routine for split pages at ~5 chunks each), the
   node does `return moveMsgs` — a bare array from a single-output
   function node, which Node-RED maps to *output indexes*: element 0 is
   delivered, every later element goes to a nonexistent output and is
   silently discarded — AFTER the per-file guards were released and the
   tracker records deleted. Evidence: 765 distinct it-1_E pages logged
   "[ingest-finalize] moving …" but only 438 arrived in `processed/`
   (zero overlap with the 625 stranded); page-0199 logged "moving" twice
   and moved zero times. Solo uploads always take the
   `return moveMsgs[0]` single-message path — which is why every prior
   test and probe passed. This also retro-explains facet (b) of the
   original 16-file Counterpart loop (multiple files completing per
   batch). The one-line `return [moveMsgs]` fix exists but is explicitly
   NOT taken: it would be the fourth patch on the same component.

Three independent failure modes in the same component is a verdict on the
design, not on any one bug: completion accounting that lives in in-memory
flow context, keyed by mutable strings, released before its own failure
paths, with silent-by-default logging, cannot be made reliable by further
patching. **Team decision (Mub, under the ASAP-reliability mandate; Mike
permanently reassigned to backend OS + monitoring, so the
"Node-RED remains the pipeline engine, migration never as a rewrite"
commitment is explicitly amended):** ingest finalization / completion /
dedupe accounting moves NATIVELY into `kuloko-api`, per the strangler
pattern already proven for retrieval in WP1a-2 — durable state in
Postgres, idempotent, loud on failure, structurally incapable of a
fast re-ingest loop. Mike's ingest/embed/upsert mechanics stay in the
flow where they work; only the completion/finalize/dedupe accounting
migrates. Classification routing (WP1a-1) and clearance-gated retrieval
(WP1a-2) are explicit non-regression guardrails, and the three failure
classes above get permanent acceptance tests.

### History (for the record)

**RESOLVED (primary cause, approved scoped fix):**
`scripts/patch-flows-docling-task-affinity.cjs` (2026-07-07) makes the
status-poll ("function 6") and result-fetch ("inspect") nodes prefer
`msg._doclingBase` — the backend the convert was actually submitted to —
with the env value as fallback. Verified live after the patch: all status
polls hit the submitting instance (zero 404s), OCR ran to completion, and
all six formerly zero-point Counterpart docs now have vectors in rag-docs.
The corpus is complete.

**RESIDUAL (open — logged per the blocking-and-scoped bar, not auto-fixed):**
the finalize tracker still never marks these six PDFs complete, so they
re-ingested every dedupe cycle (~5 min) without ever moving out of
`pending/`; this facet PRE-DATES Phase 1a (they never finalized even before
the WP1a-1 patches, and fresh txt/PDF uploads DO finalize on the patched
flow). Upserts overwrite deterministically so the loop is harmless to data
but burns Docling/embedding cycles. Operator workaround applied: after
verifying vectors, the files were moved to `processed/` by hand (what
finalize intended). Root cause in the flow's chunk-completion accounting
("finalize ingest (batch-aware)" — suspicion: dual-chunk / OCR-retry parts
counting) — a Mike touchpoint; not blocking WP1a-2.

Found while chasing a flaky WP1a-1 exit test: the 16 Counterpart PDFs reloaded
into `pending/` on 2026-07-05 22:31 never reached the `indexed` stage, never
moved to `processed/`, and re-ingested every dedupe-TTL cycle (~5 min) for
28+ hours — ~700–1300 queued/embedding events per hour, continuous Docling
CPU + embedding GPU churn that nobody noticed because upserts succeed
(deterministic point IDs overwrite in place) and queries stayed green. This
PRE-DATES Phase 1a (visible in ingestion_events long before the WP1a-1 flow
patch). Seven of the 16 files (scanned-looking: Cheque, Payment, NetZero,
Roadmap, Release Notes, GST Period, plus the smoke txt caught in the jam)
produced ZERO points in any collection despite the churn. Suspected root
cause: the finalize tracker requires every chunk index to be upserted, and
[ingest-skip-empty] (or empty OCR output) drops chunks, so `parts.count` can
never be satisfied — an interaction between two of the flow's own patches.
**Root cause CONFIRMED 2026-07-07 (primary):** the flow's Docling CPU-share
routing submits the convert to one instance but polls task status on the
other. Verified live: `POST /v1/convert/file/async` landed on `docling-cpu`
(02:13:45) while every `GET /v1/status/poll/<task>` for it hit the main
`docling` → 404 → `task_status: unknown` retried forever. Routing is
per-filename, so the SAME documents lose every time — with
DOCLING_CPU_SHARE=50, roughly half the corpus by name can never index. This
explains the 7 zero-point Counterpart files and the perpetually-cycling
smoke txt. Secondary facets: (a) txt files under the 80-char
DOCLING_OCR_RETRY_MIN_CHARS floor enter an OCR retry a txt can never satisfy
(suite marker files lengthened in WP1a-1 to clear it — necessary but not
sufficient given the routing bug); (b) the finalize tracker requires every
chunk index upserted, so any lost/skipped chunk strands the file in
`pending/` for endless re-ingest.
Operator quiesce applied 2026-07-07: vectors-present files moved to
`processed/`, zero-point files to `failed/`, pending drained (including the
suite's own upload marker, which re-plants a looper on every acceptance run
until the routing is fixed — its filename hashes to the CPU instance).
**Recommendation for the 1a-boundary review (or sooner as a scoped fix at
the start of WP1a-2): a small idempotent patch script making the status poll
use the same base URL the convert was submitted to, plus a terminal-failure
path for 404/unknown polls.** Fix design should be confirmed with Mike —
it is his flow's docling-route/hybrid lineage.

## OAQ-1 — Token telemetry sink (raised WP7, 2026-07-06 — open)

Mike's flow still POSTs token telemetry to rag-ui, which now HMAC-verifies and
returns 204 but persists nothing (the SQLite writer was removed in WP7). No
telemetry is collected anywhere until the usage dashboard is un-parked.
Decision deferred: rebuild the sink in kuloko-api (Postgres) and confirm
whether the flow's POST target changes — a Mike touchpoint.
