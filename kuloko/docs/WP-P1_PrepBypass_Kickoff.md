# WP-P1 — Kuloko Prep: verify-then-bypass ingestion from the Windows client

**Status:** **PROPOSED (revision 1, 2026-10-02)** — directed by Tery; **architecture change, needs Mike's
ratification before anything is pushed** (handoff §2: Mike ratifies phase-level and architecture
decisions). Built and committed **locally only — never push.**
**Branch:** `temilson/windows_client` · **On top of:** `a069de7`.
**Client:** `windows-client/` (Kuloko Prep — Tauri 2 + Rust + React, Docling sidecar). Its requirements:
`windows-client/` + `Kuloko_Desktop_App_Prototype_Requirements_v1.1.docx` (guardrails G-1…G-12) ·
contract: `windows-client/docs/APPLIANCE-CONTRACT.md` · streaming design: `windows-client/docs/ADR-001`.

---

## 0. What this is, in one paragraph

Docling parsing and OCR are CPU-bound and shared by every user; under load they are the ingestion
bottleneck. Kuloko Prep runs that **one step** on the user's Windows workstation and hands the result to
the appliance. **The appliance remains the only place any security decision is made.** It verifies what
arrives; if verification passes it skips its own Docling call and chunks the supplied text; if anything
fails it parses the original itself, exactly as today. **Fallback is never rejection — no document is ever
lost to a client-side problem.**

## 1. Measured facts this WP rests on (2026-10-02, read from the repo, not assumed)

**The client's extraction profile was invented by its mock and does not match the appliance.** The
appliance's real profile is the `build Docling multipart` node in `appliance/ragtiny.json`:

| | Client before this WP (mock) | Appliance (the authority) |
|---|---|---|
| Engine | `docling` 2.127.0 library | `docling-serve` **v1.22.0** |
| OCR engine | `rapidocr` | **`easyocr`**, `ocr_lang: ["en"]` |
| OCR strategy | one pass, OCR on | **two-pass** (`DOCLING_TWO_PASS_OCR=1`): `do_ocr=false`; retry with `do_ocr=true` when the text is empty **or placeholder-only** (UX3 rule) |
| Output chunked | DoclingDocument JSON | **`md_content`** (`to_formats: ["md"]`), images embedded then replaced by `[image omitted]` |
| PDF backend / tables | — | `pdf_backend: dlparse_v2`, `table_mode: fast` (`accurate` only when the pre-ingest profiler flags tables **and** `PRE_INGEST_ACCURATE_TABLES=1`) |

**Ingestion is a filesystem queue.** `POST /upload` → `landing/` → (PDFs ≥ `PDF_SPLIT_MIN_PAGES`=80 are
page-split) → `pending/` → poller (`function 1`) reads `meta/<filename>.json` → `Read file` → Docling →
`extract + chunk (+ OCR retry)` → embed → Qdrant. `extract + chunk` consumes `payload.document.md_content`.

**`kuloko-api` mounts the same `shared` volume** (`/mnt/data/shared:rw`) as Node-RED, so a verified
extraction can be placed beside the existing per-file `meta/` sidecar with no new transport.

**Ingest status is already durable** in Postgres (`ingest_files`, `routers/finalize.py`): `accumulating ·
finalized · skipped_empty · failed · stalled` — the exact states the client's contract polls for.

**The client already calls six endpoints** (`appliance/client.rs`): `bootstrap`, `handshake`, `token`,
`submit`, `status/{id}`, `register-lookup` under `/api/prep/`. The preparation **receipt was dropped**
by the client's ADR-001 (streaming, memory-only — no staging gap to protect).

**Sign-in.** `POST /api/auth/login` (JSON) + the `x-kuloko-csrf: 1` header the client already sends.
Accounts may require **TOTP** and a **forced password change**; the client's native sign-in handles
neither — a client-side finding, addressed by signing in through the embedded web UI (client WP, not here).

## 2. Locked foundations this builds on (unchanged)

- **One enforcement predicate, reused everywhere.** Classification and compartment choices on a prep
  submit are resolved by **the same code** as `POST /api/ingest/upload` — not a second copy.
- **D4 no-oracle.** `register-lookup` and `status` must be indistinguishable between "absent" and "not
  yours"; refusals carry the same bodies the web path uses.
- **The pinned `POST /api/ingest/upload` response (C5.1 §3) does not change.** Prep is a sibling router.
- **Flows change only through an idempotent patch script with a timestamped backup** (`CLAUDE.md` §7.4,
  the `patch-flows-preingest.cjs` idiom). Node-RED function nodes have no `fetch` — no HTTP from a function.
- **"Does a 5-user appliance need this?"** No new container, no new secret, no new permission slug.

## 3. Decisions

**P1-α — Contract.** The six endpoints the client already calls, behind **`source.upload`** (prep is an
upload; a new slug would be a second door to the same room). Receipt endpoint not built (ADR-001).

**P1-β — Authority reuse.** `submit` calls the existing upload handler for the source document — the same
classification ceiling, compartment no-oracle resolution, governance fields, audit and Node-RED forward.
Prep adds verification and the sidecar, nothing else.

**P1-γ — Hand-off.** A verified extraction is written to `meta/<filename>.prep.json`
(`{md_content, docling_version, profile_hash, source_sha256, extraction_sha256, received_at}`)
**before** the source is forwarded, so the poller always sees it. If the upload is refused, the sidecar
is removed.

**P1-δ — Verify, then bypass; otherwise fall back.** Accepted only if **all** hold: token valid, bound to
this user + `source_sha256` + the chosen classification/compartment; recomputed source SHA-256 matches;
recomputed extraction SHA-256 matches; `docling_version` and `profile_hash` in policy; text non-empty and
**not placeholder-only** (the UX3 hollow rule — a hollow extraction must re-parse, never be trusted).
Anything else → `accepted-fallback` with a reason; the appliance parses the original. **Never reject a
document for a client-side defect.**

**P1-ε — The profile is what the appliance ACTUALLY runs.** *(Revised 2026-10-02, after A13.)* The §1
table records what the flow *sends*; the service ignores it (A13) and converts with its defaults. So
`bootstrap` publishes the resolved default request of `docling-serve` v1.22.0, plus the export recipe
and the chunker's thin-text floor, and `profile_hash` covers all of it. The client feeds `request`
verbatim to the same `docling-jobkit`. If the flow defect is fixed, the hash changes and old clients fall
back rather than silently diverge.

**P1-ζ — Provenance.** The flow's existing `_parser` tag carries `prep-docling-text` / `prep-docling-ocr`
into the Qdrant payload. Token issue, submit and outcome are audited (`prep.token`, `prep.submit`) with
hashes and reason codes; **no document content in any audit row.**

**P1-η — No split for bypassed PDFs.** A document with an accepted extraction is queued whole; the
extraction is whole-document.

**P1-θ — Status visibility.** `status/{document_id}` answers only the submitting user; anyone else gets the
same 404 as a nonexistent id.

## 4. Out of scope

Client UI, client sign-in, installer, cert pinning (client WPs). Parity tuning beyond matching the
profile. MinIO (unused by the backend; its image is no longer publicly pullable — separate finding).

## 5. Acceptance

1. A text PDF submitted with a valid extraction → `accepted-bypass`; Qdrant payload `parser =
   prep-docling-text`; chunks equal the web-upload path's chunks for the same file **when the client
   uses the published profile** (the parity bar — measured, not assumed).
2. Tampered extraction (hash mismatch) → `accepted-fallback (extraction hash mismatch)`; document still
   ingested via Docling.
3. Placeholder-only extraction → `accepted-fallback (hollow extraction)`.
4. Unaccepted `docling_version` → handshake `unsupported`; forced submit → `accepted-fallback (version)`.
5. Classification above the user's ceiling → refused at `token` **and** at `submit`, same body as the web path.
6. Non-member compartment key → the same response as a nonexistent key (D4) — **paired with a positive
   control** proving a member's key succeeds.
7. `status/{id}` for another user's submission → identical to a nonexistent id.
8. `POST /api/ingest/upload` response body byte-identical before/after.
9. Full regression per `CLAUDE.md` §4; record appended to handoff §9a.

## 6. Checkpoint

`docs/checkpoint_wp_p1.sh` — every leak/refusal assertion paired with its positive control; audit
assertions use an `id` watermark, never a `ts` window.

## 7. Commit message (exact)

```
WP-P1: Kuloko Prep verify-then-bypass ingestion

Six /api/prep endpoints behind source.upload. Classification and
compartment resolved by the existing upload path, not a copy. A verified
workstation extraction is placed beside the per-file meta sidecar; the
flow (patched, idempotent, backed up) chunks it instead of calling
Docling. Anything unverifiable falls back to the appliance's own parse:
never a rejection. Pending Mike's ratification; not pushed.
```
