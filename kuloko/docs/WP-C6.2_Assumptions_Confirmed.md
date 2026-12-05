# WP-C6.2 §8 — assumptions confirmed against HEAD (`053910d`), 2026-08-06

Preamble state: branch `phase1b-value` at `053910d` (WP-C6.1) — as expected. Baseline healthy before
any work: `tests/smoke_phase0.sh` **81 passed, 0 failed** (`run-logs/smoke_baseline_c62_20260806-*.log`).

The brief was absent from `docs/` (not stale — genuinely missing, same as C6.2's own predecessor
briefs' first appearance). Copied from Downloads and verified against both litmus checks (§3's β marked
"VERIFIED CORRECT — assert only", §6 with 11 acceptance lines) before reading further.

1. **Is legal hold coverage-gated? — ANSWERED in the brief itself, re-confirmed by grep.** `get_document_hold`,
   `apply_document_hold`, `release_document_hold` (`legal_holds.py`) call `_document_exists(name)` and
   nothing else — no `covered()`, no `user_compartment_set()` anywhere in those three handlers. β is
   correctly assert-only; acceptance lines 6/7 are the regression guard, no code change.

2. **The purged discriminator — CONFIRMED: an `ingest.upload` row (success) AND a `document.purge` row
   (success), both keyed on `target_id = name`.** Grepped every `DELETE FROM document_classifications` in
   the backend: **exactly one call site**, `routers/purge.py`. No other code path ever removes a live
   mapping. So "no `document_classifications` row" always means either never-existed or purged — never a
   third state — and the two audit rows (both `success = true`, since a *refused* purge attempt still
   writes an audit row but never reaches the `DELETE`) are the correct, unspoofable discriminator: a
   never-existed name can produce a `document.purge` audit row only if it also has an `ingest.upload` row
   first (purge requires the document to have existed to be purged at all), so requiring **both** rows
   closes the gap the brief flags. One pre-existing, out-of-scope observation: the `ingest.upload` query
   filters on `success = true`; a document whose classification INSERT succeeded but whose pipeline call
   then failed (503/timeout) would still have a live `document_classifications` row while its own
   `ingest.upload` audit row reads `success = false` — provenance would 404 it as "never existed" even
   though it has a live mapping. This is a **pre-existing C6.1 edge case**, not introduced or worsened by
   C6.2, and not in this WP's build list; flagging for the backlog rather than silently absorbing scope.

3. **Every caller of `user_compartment_set`/`covered` — grepped and classified, nine call sites:**

   | Site | Surface | Class | Change? |
   |---|---|---|---|
   | `retrieval.py:333` (`_drop_uncovered`, used by `classified_retrieve`) | the query path | Retrieval | none |
   | `routers/gateway.py:168` (`POST /api/query`) | query path | Retrieval | none |
   | `routers/agents.py:284` (`start_run`) | agent-run C4 intersection | Retrieval | none |
   | `routers/documents.py:126` (`GET /documents/{name}`) | authenticated download | Retrieval | none |
   | `routers/documents.py:649` (`list_documents`) | the register | Display | none |
   | `routers/ingestion.py:77` (`GET /api/ingestion/events`) | ingestion events feed | Display | none |
   | `routers/gateway.py:812,855` (upload response) | the C5.1/UX1 compartment cue | Display (self-scoped) | none |
   | `routers/purge.py:224` (`purge_document`) | purge's no-oracle refusal | **neither — see below** | none |
   | `routers/legal_holds.py:191-192` (`document_provenance`) | **the one this WP fixes** | Attestation | **state-aware (α)** |

   **§1's two-row table is not quite complete — a third class exists: destructive/mutation actions on a
   named document.** `documents.purge`'s coverage check is neither "retrieval & display" (it doesn't read
   or show content) nor "attestation & preservation" (it destroys, rather than preserves, and it is
   correctly coverage-gated — a non-covering actor must not be able to purge a document they cannot even
   see exists, the same no-oracle standard `download` uses). This is a real third category — call it
   **"mutation on a specific document"** — and its coverage gating is *correct as built* and **out of
   scope to change** here (§5 of the brief doesn't mention it, and weakening it would be a new, unrelated
   defect). Recorded so §1's table is complete rather than merely plausible, per the assumption's own ask;
   no code change follows from this — legal hold (β, preservation) and provenance (α, attestation) remain
   the only two surfaces this WP's rule applies to.

4. **The retire gate's only caller is `retire_compartment` itself — CONFIRMED — but a second, DISPLAY-only
   count exists and will now read inconsistently.** `_document_count` (the raw
   `SELECT count(*) FROM document_compartments WHERE compartment_id = :id`) has exactly one caller,
   `retire_compartment`. However `GET /compartments/manage` (`manage_list`) computes its own,
   **separate**, identically-raw `document_count` subquery for the admin list/UI ("N document(s)" next to
   each compartment, and the `CompartmentsScreen.tsx` "Contents (N)" button label) — not through
   `_document_count`, an independent inline query with the same "counts orphans" property. After gamma,
   retire's internal count will exclude orphans while this DISPLAY count still includes them: a manager
   could see "Contents (1)" next to a compartment whose one document is a purged orphan, open Contents
   (which already correctly shows 0 visible / 0 hidden, unaffected by this WP), and then successfully
   retire it despite the stale "1" label. **Recommendation: report, do not fix in this WP.** Making
   `manage_list`'s display consistent would require an `_document_exists` check per document per
   compartment on every load of the admin list (N+1 across the whole compartment list) purely for a
   cosmetic label; the brief's own §4 "what to build" for gamma names only the retire gate's count. Not
   fixing it does not create a security or correctness gap — the CONTENTS view (the authoritative,
   already-correct list) and the retire outcome are both accurate; only the summary label is now
   optimistic. Flagging as a small, bounded follow-up rather than silently expanding scope.

5. **Alpha must not weaken the live branch — CONFIRMED, by construction, not by weakening anything.** The
   three-branch design keeps the entire C6.1 live-branch code path (`document_tags`/`covered`/
   `user_compartment_set`/`effective_clearance`, uniform 404) completely untouched — it becomes one
   `if`-branch among three, reached only when a live `document_classifications` mapping exists, with the
   exact same predicate calls in the exact same order. The purged and never-existed branches are added
   *around* it, never inside it. No stop condition triggered.

**Live orphan confirmed exactly as the brief states.** `document_compartments` still has
`Indiana Jones.docx → cassie` (compartment `cassie`, label "Cassie Compartments", **active = true**);
`document_classifications` and `ingest_files` both show **zero** rows for that name; audit row `16888`
(`document.purge`, `ts` 2026-08-01 00:12:47, `success: true`) shows `mappings_deleted: 1`,
`document_classification: PROTECTED_B`, `retained_under: purged/Indiana Jones.docx-20260801T001247Z`.
`Indiana Jones.docx` is the **only** document ever tagged into `cassie`; the compartment currently holds
**3** live group grants (unaffected by retirement — grants survive, per C6-alpha, they just become inert
under an inactive compartment, identical to dormancy). No retrieval-eval or checkpoint script references
this compartment by key. Once gamma is built, cleaning this up means: **retiring `cassie`** via the
supported path (its only tagged document is permanently gone, so live-count is 0, orphan-count is 1) —
a genuine, one-time administrative action performed for real via an ephemeral manager account (no
standing admin credential is available to this session), reported explicitly below and in the final
summary, not silently absorbed into checkpoint fixture noise. Retirement is **terminal and irreversible**
for this compartment; flagged here in advance since the brief's own instruction is exactly this action.

**All five confirmed; the stop condition (assumption 5) does not trigger.** Proceeding to build alpha
(the three-branch provenance gate), gamma (retire counts only existing documents, clears orphaned tags,
audits the count), and the `cassie` cleanup.
