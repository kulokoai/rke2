# Kuloko — Phase 1a Boundary Review & Next Steps
*As of 2026-07-10*

## Phase 1a: COMPLETE — what was built and verified

The classification product is functionally complete and hand-verified on the
production URL (`https://query.rag.local`), not merely passing automated tests:

- **Classification ladder** (Unclassified -> Protected A/B/C), immutable ranks,
  relabelable — enforced at the DB layer.
- **Clearance via groups** — max rank across a user's groups; verified both
  directions by hand (lower clearance cannot see higher; higher sees its level
  and everything below).
- **Classified ingest** — mandatory classification on upload, defaults to
  uploader's ceiling, server-enforced.
- **Clearance-gated retrieval** — cross-collection fan-out, native in
  kuloko-api, no over-clearance collection ever touched.
- **Classification badges + clearance-gated downloads** — check-before-existence
  (no information-leak oracle).
- **Model catalog + two-model concurrency** — Qwen 14B + Mistral 7B co-resident
  on 24GB (~21.5 GiB), both answering grounded questions; verified by hand.
- **Audited document purge** — permissioned, soft-delete (recoverable), fully
  audited; verified by hand (upload -> retrieve -> purge -> confirmed gone ->
  audit row). Blast radius = exact resolved name set, no wildcards.
- **Pipeline hardening** — ingest finalization migrated out of the fragile
  Node-RED flow into durable, native kuloko-api code after three distinct
  failure modes; corpus now finalizes exactly-once with no re-ingest loops.

**Confirmed decisions:** Mistral 7B Instruct v0.3 (`mistral:7b-instruct-v0.3-q4_K_M`,
Apache-2.0, Mistral AI / France) is the shipped Starter-tier 8B model.

**Current clean state:** all classified collections empty (A/B/C/Unclassified = 0),
legacy baseline (`rag-docs` = 242) preserved. Ready for a deliberate test-corpus
rebuild.

---

## Phase 1b: UI features & deficiencies (agreed with Paul)

**Tier 1 — safety-relevant (recommend first):**

- **UB-1 — Full-name identity display.** Show full name + username everywhere
  identity/clearance is shown. Two same-surname users created real ambiguity —
  an admin could grant clearance to the wrong person. This is a security hazard,
  not cosmetics.
- **UB-3 (expanded) — Per-document register.** Replace the per-event Documents
  screen with a per-*document* register: one row per document (classification,
  chunk count, status, dates), searchable/filterable, with a single Purge and
  Download action per document. Current per-event purge buttons caused redundant
  "already gone" purge failures. Purge *logic* is correct; this is a UI grouping
  fix, but safety-relevant for a destructive action on sensitive data.

**Tier 2 — clarity:**

- **UB-2 — Mid-conversation model switch.** Re-test now that the history/context
  bugs are fixed; likely an inline "model changed" notice rather than a hard
  picker lock.

**Guardrail for ALL UI work:** the UI is convenience; the gateway is the
authority. Every clearance/permission/download/purge check stays server-side
enforced regardless of what the UI shows or hides. A hidden control is not
access control.

---

## Parked items (deliberately deferred — not lost)

- **OAQ-1 — Token-telemetry sink.** Currently discarded (204'd); rebuild in
  kuloko-api when the usage dashboard is un-parked. Mike-successor touchpoint.
- **Permission-slug audit.** Two slugs (`classification.downgrade`,
  `documents.purge`) were found un-seeded and fixed reactively. Do a full audit —
  every referenced slug exists in a migration, every seeded slug is enforced
  somewhere — to close the drift as a class.
- **Acceptance-suite self-pollution.** The suite plants smoke-test documents
  (e.g. `smoke-gateway-upload.txt`) that persist after the run and repollute the
  collections. Suite should tear down its own ingest artifacts on completion.
- **Ingestion performance.** Move Docling to GPU (cu128 for Blackwell), disable
  OCR/table stages for digital PDFs, batch/parallelize embeds. Full analysis in
  `docs/ingestion-optimization-notes.md`. Foundational change to the just-
  stabilized ingest path — sequence deliberately; treat Node-RED parallel
  fan-out with caution given OAQ-3 history.
- **Three legacy data oddities.** `kbtest.txt` + two full-path-named sources from
  a pre-Phase-1a bug — left in place per the additive rule; need a Mike-successor
  decision.
- **`rag-files/purged/` cleanup.** ~3,500 soft-retained purged files. Delete when
  confident nothing needs recovery. No rush.
- **Test-corpus rebuild.** Build a small, deliberate corpus (Monkey.txt-style:
  small files, unmistakable unique contents) at each classification level, so
  future classification tests are unambiguous.

---

## Suggested immediate order

1. **Rebuild the deliberate test corpus** (unblocks all future hand-testing and
   gives the UI work a testbed).
2. **Phase 1b UI:** UB-1 -> UB-3 -> UB-2.
3. **Maintenance slice:** permission-slug audit, suite teardown, then ingestion
   performance.
