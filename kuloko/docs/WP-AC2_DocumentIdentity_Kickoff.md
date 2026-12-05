# WP-AC2 — Every upload gets its own identity; replace is explicit

**Status:** **LOCKED — go-ahead Tery 2026-11-04; BUILT (see §9a record).** Assumptions confirmed in
`docs/WP-AC2_DocumentIdentity_Assumptions_Confirmed.md` (cited as **A-n**): no STOP condition. The
proposed decisions in §3: **γ, δ, ε answered by Tery 2026-11-04, all as proposed (§10)**; §4 step 9
skipped (§10).
This is the second build WP of the WP-AC0 design (**LOCKED**, ratified by Mub 2026-11-03). It moved
up to second by Tery's decision Q-13, because it carries the G-1 overwrite fix.
**Standing direction (Tery, 2026-11-03): backwards compatibility is not a goal.** No shims for old
API shapes or old desktop builds. **The data rules still hold** (CLAUDE.md §6, §7.5): never
hard-delete; freeze, don't drop.
**Branch:** `temilson/access-control`. Local commits only, **never push**.
**Depends on:** AC1 (`c12f142`) verified on Mike Rosen's appliance (run sheet
`WP-AC1_Appliance_RunSheet.md`). **Do not start coding AC2 until that record is in handoff §9a.**
**Source:** `WP-AC0_AccessControl_Design.md` §3.3 (`documents`), §5-h, §8 (Prep row), §11 (UI-03),
§14 row AC2; decisions Q-7, Q-8, Q-13, Q-24; `WP-AC0_Assumptions_Confirmed.md` §12 (G-1, G-2, G-8,
G-10), §15.

---

## 1. Why this exists

**A document's identity is its file name** (AC-§15). So a second upload with the same name must
either refuse or overwrite, and both are wrong:
- **Overwrite (G-1, audit K-3, open since 2026-10-02).** A user at Protected A who uploads
  `report.pdf` silently replaces a Protected B `report.pdf` they cannot see. The mapping is
  rewritten and the B-level vectors are deleted (`gateway.py:904-912`, `:995-1008`). Any
  `source.upload` holder can do this by knowing or guessing a name.
- **Refuse (G-2).** For a compartment-hidden name, the C6-θ guard answers 404, while a new name
  succeeds (`gateway.py:944-950`). The difference tells the uploader the hidden name exists.
- **Prep deletes before it checks (G-8).** A desktop submission removes the pending sidecar for its
  name before any visibility check (`prep.py:576`).
- **Holds don't stop it (G-10).** A re-upload overwrites a document under legal hold.

**The fix is the one AC0 locked (Q-8):** every upload is stored under its own identity, and the
file name becomes a display name. Two people's `report.pdf` are two documents. Replacing a
document means explicitly picking one you can see.

## 2. Objective

1. **A new upload never touches an existing document,** whatever its name, level, label or hold.
   It always succeeds the same way (subject to the type gate and the caller's own level rules).
2. **Replace is explicit and visibility-checked.** It names a target identity. If the caller cannot
   see that target, the answer is the uniform 404, identical to a target that does not exist. A
   held target is refused with "under legal hold".
3. **People see the file name, not the identity,** everywhere a document is named.
4. **Existing documents are untouched.** Their names are their identities. Nothing is renamed,
   moved, re-embedded or deleted.
5. **G-1, G-2, G-8 and G-10 are closed,** and variant (h) passes (§6).

## 3. Design decisions

The first six are AC0's, restated. **γ, δ and ε: answered by Tery 2026-11-04, all as proposed.**

| # | Decision | Status |
|---|---|---|
| α | **Identity = the stored name `<stem>__<12 lowercase hex>.<ext>`**, minted by the appliance for every new upload. 48 random bits, never sequential, never derived from content or user. The display name is the uploaded file name (basename only, Q-24). If the stem would push the name past 255 bytes, the stem is cut at a character boundary; the display name is kept whole | AC0 §5-h, Q-8: **locked** |
| β | **A new `documents` table:** `document_name` (PK, the identity), `display_name`, `first_uploaded_by`, `first_uploaded_at`, `created_at`. Written in the same transaction as the classification mapping. **Legacy documents get no row by default:** every reader uses `COALESCE(d.display_name, <identity>)`, so a legacy name shows as itself. An optional backfill (§4 step 9) adds rows for tidiness only. The four existing `document_name`-keyed tables are not changed (A-3) | AC0 §3.3: **locked**; the legacy fallback is proposed |
| — | **Replace keeps the identity.** It re-sends the new bytes under the target's identity, so every tag, governance row, hold and audit trail stays attached. Checks, in order: target visible to the caller (`visible(P, target)`: clearance + `hidden_document_names`, the same predicate AC1 uses), then not held (`current_hold`), then the caller's level rules. Only then is anything written, including any Prep sidecar (A-9) | AC0 §5-h, §11: **locked** |
| — | **Retry is a replace of itself** (A-11) | follows from the above |
| — | **No compatibility layer.** `API_LEVEL` goes 3 → 4 and the desktop requires 4 (A-19). A mismatched pair shows "Appliance too old" or refuses the old client | standing direction |
| — | **Face-collection imports are out of scope** (A-20) | — |
| **γ** | **How stored names appear in answer text.** The model is told to cite "SOURCE filenames" (A-17), so new documents would read `report__a1b2c3d4e5f6.pdf` in answers. **Proposed:** the gateway rewrites each identity in the answer text to its display name, only for sources in that response's own visible source list (so it can never name anything AC1 filtered out). The identity still travels in the structured `sources` for links. Alternative: leave answer text as-is and rely on the source chips | **Tery 2026-11-04: as proposed** |
| **δ** | **The UI-03 dialog when a visible document has the same display name** (A-12). **Proposed:** "A document named `report.pdf` already exists" with two buttons, **Replace it** and **Keep both**. Several matches: a list to pick from (level, date, uploader). **Keep both** is the default button, because a mistaken replace destroys and a mistaken keep is undone with one purge. Today's dialog defaults to replace. The desktop shows the same choice before Send | **Tery 2026-11-04: as proposed** |
| **ε** | **The level on a replace.** **Proposed:** the review defaults to the target's current level. Choosing a lower level still needs `classification.downgrade`, exactly as today's resolver demands (`gateway.py:574-626`). Choosing a higher level is allowed up to the caller's ceiling, and moves the vectors as today's reclassification does (`:995-1008`) | **Tery 2026-11-04: as proposed** |

## 4. What to build

**Backend**
1. **Migration `0027_document_identity`:** the `documents` table (β). The app role gets SELECT,
   INSERT and UPDATE on `display_name` only. No DELETE. Downgrade drops the table only.
2. **One helper, `document_identity.py`:** `mint(display_name) -> identity`, `display_names(conn,
   identities) -> dict`, and `resolve_replace_target(ctx, identity)`, which runs the visibility,
   hold and level checks in that order and raises the uniform 404. Every caller goes through it.
   A grep pin in the checkpoint keeps new `Path(filename).name`-as-identity code out of routers.
3. **`ingest_upload` gains `replace: str | None`.** Absent: mint an identity, forward **only** the
   identity as the multipart name (this also closes O-1), write the `documents` row. Present:
   `resolve_replace_target`, then today's reclassify path under the target's identity. The C6-θ
   compartment check runs only on replace, where a hidden target already gets the uniform 404.
4. **Prep (`prep.py`), contract v2, identity half:** the token carries `display_name` and an
   optional `replace` identity, re-checked at submit. `submit` mints (or resolves) the identity
   **before** any sidecar is removed or written, and keys the sidecar on it (closes G-8).
   `status()` matches on the identity. `register-lookup` returns
   `{"matches": [{"document": <identity>, "display_name", "level", "added_at"}]}`, visible matches
   only, the same guards as today (`prep.py:713-732`).
5. **Retry (`documents.py:1083-1145`):** call `ingest_upload(…, replace=name)`.
6. **Display names on every read surface:** register rows, document details, the events feed,
   query `sources`, the source drawer payload, faces and video moments, conversation history, the
   audit reader, and download `Content-Disposition` (display name). Each response gains
   `display_name` beside the identity it already carries. Answer text per γ.
7. **`API_LEVEL = 4`** (`build_info.py:18`).

**Web UI (`ui/src`)**
8. Upload screen: follow progress by the response's `filename` (the identity) instead of the local
   name (A-16, `IngestPanel.tsx:1193`); the UI-03 dialog per δ; send `replace` when chosen.
   Every list shows `display_name`. **"No compartment change" stays word for word** (δ-7, Q-10).
9. *(Optional, decide at go-ahead)* `python -m kuloko_api.backfill_document_identity`: adds a
   `documents` row with `display_name = document_name` for every legacy name. Idempotent.
   Cosmetic only, because of β's fallback.

**Desktop (`windows-client`)**
10. Contract v2 identity half in the Rust client and types (`appliance/client.rs:272`,
    `appliance/types.rs:335`, `commands/mod.rs:411, :623`); `REQUIRED_API_LEVEL = 4`
    (`ui/src/lib/apiCompat.ts:15`); the replace choice before Send (`prep/model.ts:150-160`); the
    mock appliance (`mock-appliance/main.py:62`, `kprep-contract/2`); `docs/APPLIANCE-CONTRACT.md`.

**Flow:** **no flow patch** (A-1). The flow already stores whatever name it is sent.

## 5. Out of scope

- Labels, levels as tags, cases, folders (AC3–AC7).
- Renaming legacy files on disk, or rewriting Qdrant payloads. Legacy names stay identities.
- G-3 (clearance 403 vs 404), Q-22. G-4/G-5/G-6 were AC1's. G-7, G-9, G-11 belong to later WPs.
- Face-collection imports (A-20).
- The `document-versioning` flow patch (A-21). Not applied, not built on.

## 6. Acceptance criteria — `docs/checkpoint_wp_ac2.sh`

Positive control before every negative. Accounts: **MEM** (Protected B, in the test compartment),
**NON** (Protected B, not in it), **LOW** (Protected A). Audit assertions use an `id` watermark.

| # | Check | Pass |
|---|---|---|
| 1 | **Positive control:** MEM uploads `zz-ac2-a.txt`; it reaches done; MEM finds it by its phrase | the response's `filename` matches `^zz-ac2-a__[0-9a-f]{12}\.txt$`; register shows display name `zz-ac2-a.txt` |
| 2 | **G-1:** LOW uploads `zz-ac2-a.txt` (same display name, different text) | 200. MEM's B document is unchanged: same identity, same level, same vector count, still answers its phrase. LOW's is a new A-level document |
| 3 | **G-2:** MEM tags a document into the compartment; NON uploads a file with the same display name | NON gets 200 with a fresh identity, **byte-for-byte the same response shape** as uploading a never-seen name (check 1 for NON). No 404 anywhere |
| 4 | **Replace, positive:** MEM replaces their own document by identity | same identity; new content answers; old content does not; tag and governance kept |
| 5 | **Replace, hidden target:** NON replaces the compartmented identity | 404 `document not found`, **identical** to replacing `zz-ac2-missing__000000000000.txt`; no audit `ingest.upload` success row; MEM's document untouched |
| 6 | **Replace, above clearance:** LOW replaces MEM's B identity | the same uniform 404 as check 5 |
| 7 | **G-10:** a holder applies a legal hold; MEM replaces the held document | refused "under legal hold"; content unchanged. Positive: release, replace succeeds |
| 8 | **G-8 (Prep):** MEM obtains a Prep token naming a replace target NON cannot see, used by NON | submit rejected; **no `.prep.json` sidecar for the target is removed or written** (sidecar mtime unchanged) |
| 9 | **Retry:** reingest MEM's document | same identity; no second register row |
| 10 | **Split PDF:** upload a multi-page PDF | pages are `<identity-stem>-page-N.pdf`; register shows one row; purge removes every page (`resolve_purge_names`) |
| 11 | **Legacy:** a document uploaded before AC2 | listed, opened, downloaded, retried and replaced under its old name; display name = its name |
| 12 | **Display names:** register, details, events feed, query sources, download | each shows `zz-ac2-a.txt`; download `Content-Disposition` carries the display name |
| 13 | **Variant (h):** NON uploads `Smith_interview.docx` while a compartmented `Smith_interview.docx` exists | identical outcome to check 3; MEM's document untouched; MEM's search still returns theirs |
| 14 | **O-1:** a multipart name containing `../` | stored under a minted identity inside `landing/`; nothing written outside it |
| 15 | **Pin:** no router derives an identity from `Path(filename).name` except through `document_identity` | grep clean |

**Existing gates (A-13, A-14):**
- **Unchanged, must stay identical:** the T-9 probe (`tests/wpac1_starvation_probe.py`), the
  retrieval eval (`GATE: GREEN`, 0 fail, 0 skipped), `tsc`, `vitest` (the one known failure only).
- **Mechanical change only, assertions identical:** every checkpoint that uploads then addresses a
  document by name (`checkpoint_wp_ac1.sh`, `c5_1`, `c6`, `c6_1`, `c6_2`, `p1`, `ux1`, `ux3`,
  `v3a`, `v4a`, `v5`; `acceptance_phase1.sh`; `smoke_phase0.sh`). Their `upload()` helper reads the
  identity from the response's `filename`. C5.1's key pin (`['filename', 'ok', 'size']`) holds as is
  (A-15).
- **Changed on purpose, recorded in the checkpoint headers:** C6 θ (a same-name upload now succeeds
  as a new document; the 404 moves to replace), UX1 γ (the inherited cue fires only on replace),
  acceptance failure class 3 (re-upload idempotency becomes **replace** idempotency, same
  assertions). Each is shown first failing on the old expectation, then passing on the new one.

## 7. Commit

```
WP-AC2: every upload gets its own identity; replace is explicit and visibility-checked
```

## 8. Verification on Mike Rosen's appliance

Tery's default (normal deploy, a click test, one command). Same shape as
`WP-AC1_Appliance_RunSheet.md`:
1. Deploy the branch the usual way. The deploy output shows the `0027` migration. Then rebuild and
   install the desktop app from the branch (`windows-client\build-qa-installer.bat`): AC2 changes
   the contract, so an older app reports "Appliance too old".
2. **Click test** (browser and the new desktop app):
   - Two users at different levels each upload `report.txt`. Both documents exist; each sees only
     what they may; the higher one's still answers its own phrase (G-1).
   - Upload a file whose name matches one you can see: the dialog offers Replace / Keep both (δ).
     Replace keeps one row; Keep both makes two.
   - A user outside a compartment uploads a file with the same name as a tagged one: it simply
     uploads (G-2, variant h).
   - Put a document on legal hold and try to replace it: refused.
   - Retry a document: still one row.
3. **One command:** `checkpoint_wp_ac2.sh` through the k3s stand-in (`tests/k3s/docker`), for the
   checks with no button (5, 6, 8, 14, 15).

## 9. Size

About **25 files**: one migration; one new backend module; `gateway.py`, `prep.py`, `documents.py`,
`ingestion.py`, `purge.py`, `faces` read paths, `conversations.py`, `audit_log.py`,
`build_info.py`; roughly 8 UI files; 5 desktop files plus its mock and contract doc; a new
checkpoint; the mechanical helper change in ~13 test scripts. **No flow patch, no Qdrant change,
no file moves.** Larger than AC1 in surface, smaller in risk: the enforcement predicate does not
change.

## 10. Decisions needed before coding

**Answered by Tery, 2026-11-04** (all three as proposed in §3):

- **γ** answer-text rewrite: **yes** — answer citations show the file name (display name), only for
  sources in that response's own visible list.
- **δ** the UI-03 default: **Keep both.**
- **ε** the level on replace: **defaults to the target's current (old) level**; lower still needs
  `classification.downgrade`, higher allowed up to the caller's ceiling.
- **§4 step 9: skip** (Tery, 2026-11-04). No backfill; legacy documents rely on the
  `COALESCE(display_name, document_name)` fallback. The backfill stays possible later (it would be
  idempotent).

AC1 was recorded in handoff §9a on 2026-11-04 (verified on Mike Rosen's appliance). **Go-ahead:
Tery, 2026-11-04 ("skip and continue").**
