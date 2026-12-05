# WP-AC2 — Assumptions confirmed (per-upload document identity)

**Status:** step 2 of the CLAUDE.md §6 rhythm. **No code written.** Read against
`temilson/access-control` @ `a79f240` (2026-11-04).
**Brief:** `docs/WP-AC2_DocumentIdentity_Kickoff.md` (DRAFT, awaiting Tery's go-ahead).
**Scope source:** `WP-AC0_AccessControl_Design.md` §14 row AC2, §5-h, §3.3 (`documents`), §8 (Prep
row), §11 (UI-03 row); decisions Q-7, Q-8, Q-13, Q-24; gaps G-1, G-2, G-8, G-10 in
`WP-AC0_Assumptions_Confirmed.md` §12.

**Verdict: no STOP condition.** The locked scope can be built as written. Three assumptions fail
as worded (A-9, A-12, A-13). Each is a test or wording consequence the brief must state, not a
contradiction in the design. One security observation outside scope is recorded at the end (O-1).

---

## The assumptions

| # | Assumption AC2 depends on | Verdict | Evidence |
|---|---|---|---|
| A-1 | **The gateway alone chooses the stored name.** Whatever file name it forwards becomes the landing file, the sidecar key and the Qdrant `source` | **CONFIRMED** | The gateway forwards the multipart name: `routers/gateway.py:1042-1048`. The flow's `extract file` node stores it unchanged: `appliance/ragtiny.json`, `msg.filename = '/mnt/data/shared/rag-files/landing/' + original`. Callbacks, the `.json` meta sidecar and the point payload all key on that name (`readIngestMeta(fileName)`; `payload: { source: src, … }`). **No flow patch is needed to store under a new name** |
| A-2 | The identity format in §5-h, `<stem>__<12 hex>.<ext>`, survives the split-PDF page rule | **CONFIRMED** | Pages are `<stem>-page-N.pdf` and map back with `PAGE_RE` (`governance.py:32-37`; `routers/purge.py:124-150`; AC1's payload rule `scripts/patch-flows-document-name-payload.cjs:36`). `x__a1b2c3d4e5f6.pdf` gives pages `x__a1b2c3d4e5f6-page-3.pdf`, whose parent is the identity. It also removes today's ambiguity for a user file that itself ends in `-page-3.pdf` |
| A-3 | Every access table is keyed on the name, so switching the *value* to an identity needs no schema change to them | **CONFIRMED** | `document_classifications` (`alembic/versions/0004_classification_ladder.py:77`), `document_compartments` (`0016_compartments.py:93`), `document_governance` (`0013_document_governance.py:46`), `media_assets` (`0024_media_assets.py:41`) are all `document_name TEXT PK`. Legal holds use `artifact_id TEXT` (`0019_compartment_lifecycle.py:69-87`; read by `legal_holds.py:37-49`). AC1's `hidden_document_names` and the Qdrant `document_name` payload use the same value |
| A-4 | Legacy documents can keep their names as identities, unchanged (§5-h "Legacy documents keep their names") | **CONFIRMED** | Nothing renames them: no file moves, no Qdrant rewrite, no key rewrite. A missing `documents` row falls back to `display_name = document_name` (proposed, brief β) |
| A-5 | A per-upload id already exists and can be reused | **CONFIRMED, but it is not the identity** | `document_id = str(uuid.uuid4())` (`gateway.py:856`) is sent to the flow (`:1046`) and lands in `ingest_files.document_id`, where purge uses it to find split pages (`purge.py:131-137`). It groups one generation's pages. It is **not** a key of any access table, so it cannot be the identity without rekeying four tables. The identity stays the stored name, as §3.3 says |
| A-6 | New uploads can no longer collide, so the C6-θ guard and "inheritance by name" vanish from the new-upload path | **CONFIRMED** | Collision happens only because `doc_name = Path(filename).name` (`gateway.py:832`) is looked up in `document_classifications` (`:888-912`) and `document_compartments` (`:933-950`). A fresh identity has no rows, so the θ 404 (`:950`), the reclassification and vector removal (`:995-1008`) and the inherited-tag cue (`:1109-1133`) can only run on an explicit replace |
| A-7 | **G-1 closes**: a lower-level upload can no longer overwrite a higher-level document | **CONFIRMED by construction** | The overwrite path is the `ON CONFLICT … DO UPDATE` at `gateway.py:904-912` plus stale-vector removal at `:995-1008`, reached by name. With a new identity there is no conflict. Replace requires the target to be visible (`visible(P, target)`), so an A-level user cannot name a B-level target: the uniform 404 |
| A-8 | **G-2 closes**: the θ refusal stops being an existence oracle | **CONFIRMED by construction** | Today the 404 fires only for a hidden *existing* name (`gateway.py:944-950`; Prep `prep.py:618-623`). After AC2 a new upload never 404s for that reason, and replace answers the same 404 for "hidden" and "does not exist" |
| A-9 | **G-8 closes** with no other Prep change | **FAILS as worded; closes with a reorder** | `submit` removes the sidecar for the token's name (`prep.py:576`) and writes the new one (`:578`) before the handler's visibility checks run. With a minted identity the sidecar is keyed on a name nobody else has, so new submissions are safe. **A Prep replace must check visibility before touching any sidecar.** The brief makes that ordering explicit |
| A-10 | **G-10 closes**: a held document cannot be overwritten | **CONFIRMED, with one added check** | Holds are read only by the register and purge (`documents.py:935`, `purge.py:244`), never by upload. New uploads cannot touch a held document after AC2. **Replace must call `current_hold` and refuse.** The target is visible to the caller, and the hold badge is already shown to anyone who can see the row (DOC-09), so a "held" refusal is not an oracle |
| A-11 | Retry keeps working | **Needs the replace path** | `reingest` re-sends the stored file through `ingest_upload` **by name** (`documents.py:1083-1145`, call at `:1140`). Unchanged, it would mint a *second* identity, a duplicate. Retry must call the handler in replace mode, with its own identity as the target |
| A-12 | The UI-03 "already exists" dialog carries over unchanged | **FAILS as worded** | It finds matches by exact name in the register (`IngestPanel.tsx:1045-1053`, `d.name === name`) and then uploads by name. After AC2 the register name is the identity, so the exact match never fires. AC0 §11 already says "same dialog; the API takes the identity": the dialog must list visible documents **with the same display name** and send the chosen identity. The desktop's `duplicate_on_appliance` (`windows-client/app/src/prep/model.ts:150-160`) comes from `GET /api/prep/register-lookup`, which returns only a boolean (`prep.py:713-732`). Both change shape |
| A-13 | **AC1's checkpoint and the C-checkpoints run unmodified after AC2** | **FAILS** | Eleven checkpoints and the acceptance suite upload through `/api/ingest/upload` and then address the document **by the name they sent**, e.g. `checkpoint_wp_ac1.sh:63` then `:201-212` (`/api/documents/$DOCH/governance`). After AC2 the stored name differs. **Each needs its upload helper to read the identity back from the response's `filename`.** The assertions themselves stay. Separately, assertions that test same-name behaviour *change meaning on purpose*: C6 θ (`checkpoint_wp_c6.sh:90-103`, `:164`), UX1 γ inherited cue (`checkpoint_wp_ux1.sh:236-264`), and acceptance failure class 3, re-upload idempotency (`tests/acceptance_phase1.sh:558-579`) |
| A-14 | The T-9 probe and the retrieval eval are untouched | **CONFIRMED** | `tests/wpac1_starvation_probe.py` seeds Postgres and Qdrant directly (`:130-154`) and cleans up by exact names (`:226-228`). Its names are valid legacy identities. `tests/retrieval-eval/` has no API upload |
| A-15 | The upload response can carry the identity without breaking the pinned C5.1 contract | **CONFIRMED** | The flow answers `{ ok: true, filename: msg.uploadedName, size }` (`ragtiny.json`, node `upload response`). C5.1 pins the keys exactly (`checkpoint_wp_c5_1.sh:159-160`, `['filename', 'ok', 'size']`). With the gateway sending the identity, `filename` *is* the identity. The keys and the raw passthrough are unchanged |
| A-16 | The web upload screen can follow progress by identity | **CONFIRMED, needs a change** | It follows events by the local file name (`IngestPanel.tsx:1193`, `latestEventId(file.name)`). Events carry the stored name (the flow's `callbackDisplayName`). The screen must switch to the response's `filename` once the upload returns |
| A-17 | The model's answer text may contain stored names | **CONFIRMED, cosmetic** | The prompt asks for `Sources: <comma-separated SOURCE filenames actually used>` (`ragtiny.json`, build-prompt node), and answers quote file names in prose (test fixture `ui/src/__tests__/search-tabs.test.tsx:756`). After AC2, new documents would appear as `report__a1b2c3d4e5f6.pdf`. Only names the caller may see reach their answer (AC1), so this is not a leak. It needs a display rule (brief γ) |
| A-18 | Q-24 (file name only, no folder path) needs new work | **CONFIRMED already true** | Web: `Path(filename).name` (`gateway.py:832`). Prep: `_doc_name` rejects anything but a bare name (`prep.py:209-213`). No folder path is stored anywhere today |
| A-19 | The desktop and appliance can be made to refuse a mismatched pair | **CONFIRMED** | `API_LEVEL = 3` (`build_info.py:18`), reported by the handshake (`prep.py:302`). The desktop requires `REQUIRED_API_LEVEL = 3` (`ui/src/lib/apiCompat.ts:15`) and shows "Appliance too old" (`windows-client/app/src/shell/ApplianceTooOld.tsx`). Bumping both to 4 is the whole compatibility story. Standing direction: no shims for old clients |
| A-20 | Face-collection imports are documents and need identities | **CONFIRMED not documents; out of scope** | They write no Postgres rows; access rides the point payload (`faces.py:576`, `"source": filename`). There is no register row to replace and nothing to collide with in an access table. Video faces carry the video's `source`, so they get its identity automatically |
| A-21 | The existing `document-versioning` flow patch is part of the running flow | **CONFIRMED NOT applied** | `scripts/patch-flows-document-versioning.cjs` (added in `ce514e1`) has its own `vector_source_key` scheme. Its marker appears 0 times in `appliance/ragtiny.json`, and no deploy script runs it (`auto/deploy.sh:376-381` runs only the AC1 patch). AC2 does not build on it and does not apply it. It is prior art, noted so nobody assumes it is live |

## O-1 — outside scope: the web upload forwards the raw multipart name

`ingest_upload` computes `doc_name = Path(filename).name` (`gateway.py:832`) but forwards the raw
`filename` to the flow (`:1048`). The flow writes `landing/ + original` with no sanitising
(`ragtiny.json`, `extract file`). A `source.upload` holder who sends a multipart name containing
`../` *may* be able to write outside `landing/`. **This is a read, not a run.** Multer may already
strip it. AC2 closes it as a side effect, since the gateway will forward only the minted identity,
built from the basename. Logged here so it is verified by a run (brief §6 line 14), not assumed.

## What this means for the brief

- **No STOP.** Every gap AC2 owns closes by construction once new uploads get fresh identities and
  replace is explicit and visibility-checked.
- **Must state:** the replace path (Retry, UI-03, Prep), the hold check on replace, and the Prep
  ordering for G-8.
- **Must state:** which checkpoint assertions change on purpose (A-13) and that the rest change only
  in how they learn the identity.
- **Decisions for Tery:** the display rule for answer text (A-17), the UI-03 default (A-12), and
  the level used on a replace.

---

## What the build found (2026-11-04, go-ahead Tery: γ yes, δ Keep both, ε old level, step 9 skipped)

1. **Prep needed the identity before the handler (G-8).** `ingest_upload` was split into the
   route and `ingest_document(…, replace=, identity=)`. `identity` is for in-process callers only
   (Prep mints before it writes a sidecar) and is never a form field. Web upload, Prep submit and
   Retry all go through `ingest_document`.
2. **A replace must keep the file type.** The flow parses by extension and the bytes land under
   the target's name, so a replace whose extension differs is refused 422 ("A replacement must be
   the same file type…"). The target is visible to the caller by then, so this is not an oracle.
3. **Replace keeps the target's display name.** `documents.display_name` is not changed by a
   replace or a retry (UPDATE is granted on that column only, for a later rename).
4. **Retry of a held document is now refused** ("under legal hold"), because Retry is a replace
   of itself (A-11) and replace checks the hold. Before AC2 a retry ignored holds.
5. **γ on the stream:** the flow sends the answer as one SSE frame, so the gateway re-cuts frames
   on their blank-line boundary and rewrites only the `answer` frame; every other frame passes
   byte-for-byte. The classification frame also carries `display_names`.
6. **The events feed's `display_name` field already meant the stored name** (the flow's
   `callbackDisplayName`, also the filter parameter). It keeps that meaning (the identity); the
   human name rides beside it as `document_display_name`. Same in the details route's events.
7. **A refused new upload is audited under the file name sent**, not the minted identity (which
   is never created). Found by the test-script pass.
8. **Old desktop against the new appliance:** the appliance does not refuse an API-3 desktop. Its
   register-lookup parse fails, so it treats every file as "no match" and never sends `replace`:
   every upload becomes a new document. Safe direction (nothing is overwritten); the new desktop
   requires 4.
9. **Not in scope, found broken before AC2:** `checkpoint_wp_ux1.sh` and `ux3` still read the
   events feed's global `id` (AC1 replaced it with `seq`); `checkpoint_wp_v4a.sh` line B expects
   alembic head `0024`. Logged in handoff §10.

## Verification on Mike Rosen's appliance (run sheet `WP-AC2_Appliance_RunSheet.md`)

| Part | Result |
|---|---|
| §2 deploy checks (Mike, 2026-11-04, `cxolab2`, branch at `700b7c1`) | **PASSED.** `alembic_version` → `0027`; `import kuloko_api.document_identity` → `AC2`; `API_LEVEL` → `4` |
| Desktop app rebuilt from the branch | **DONE** (connects at API level 4, no "Appliance too old") |
| §3 click test (Tery, 2026-11-04, `https://query.rag.local:7443`, accounts ac1-inside / ac1-outside / ac1-lower) | **PASSED, all 8 lines.** B1 upload shows the file name, tagged AC2 Test; the answer text reads `Sources: report.txt.txt` (γ rewrite seen live). B2 Lower's same-name upload is a new Protected A document, Inside's still answers (G-1). B3 Outside's same-name upload just uploads, Inside's tagged document is absent from Outside's register and search, Outside's own search works (G-2, variant h). B4 the dialog lists Inside's three visible matches, Keep both default, Replace keeps the identity and tag, Keep both adds a row. B5 a held document refuses Replace "under legal hold"; after release it replaces (G-10). B6 Retry keeps one row. B7 the download saves as `report.txt.txt`. B8 the rebuilt desktop app shows the same choice and sends |
| §4 `checkpoint_wp_ac2.sh` on the appliance (k3s-native since `9b9d569`; ingress on 443; run id `ac2chk`) | **PASSED, all 15 lines; `WP-AC2 checkpoint PASSED`** (Mike, 2026-11-04). Log on the box: `docs/run-logs/wp-ac2/checkpoint-20261104-184528.log`. Highlights: G-1 (LOW's same-name upload is a new A document; MEM's B document keeps identity, level, vectors and content); G-2 (NON's upload of a compartmented name is byte-identical to a never-seen name but for the identity); replace of a hidden (5) or above-clearance (6) target is the uniform 404, identical to a missing identity; G-10 (409 under hold, replace works after release); G-8 (no sidecar removed or written; NON's token for the hidden target is the uniform 404); retry keeps one row; an 81-page split PDF is one register row and purges every page; legacy documents work under their old name; display names on register, details, events, query sources, answer text (γ) and download; variant (h); O-1 (`../` name stored as a basename identity inside rag-files); the code pin is clean |

**AC2 is VERIFIED on Mike Rosen's appliance (2026-11-04).** G-1/K-3, G-2, G-8 and G-10 are closed.

**Notes from the click test (none is an AC2 defect):**
- **The QA gateway is on port 7443** (router 7443 → appliance 443, `auto/lib/vscode-artifacts.sh:78`).
  `https://query.rag.local` on 443 is refused from the VM. The run sheets should say `:7443` for this box.
- **Windows hid the `.txt` extension**, so the test files were `report.txt.txt`. The appliance showed
  the true name; the same-name tests are unaffected.
- **A three-word file scored below the answer floor** for a full question ("What does the report say
  about the purple heron?" → nothing found), but the exact phrase found it. Scoring, not access: the
  run sheet now searches exact phrases.
- **Outside sees no compartment picker** (member of none): the locked "picker's unexplained
  omissions" design (UX2 §3-δ), not a defect.
- **Admin is Unclassified** (the Administrators ceiling is fixed by seed), so admin cannot see or
  hold a Protected B document. The hold was placed by ac1-inside after granting
  `documents.legalhold` to the AC2 INSIDE group.
