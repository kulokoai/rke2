# Kuloko — Compartments Phase, Advisory Audit / Resume Log

**Written 2026-07-22, immediately before a full reboot (MUBAI + app).**
**Author: Claude (advisor).** Companion to Claude Code's own audit log. Paste/attach this to resume the advisory thread with full state.

---

## 0. One-line state

Compartments phase is **planned and LOCKED**; **WP-C0 and WP-C1 are fully specced** (kickoff brief + hand-checkpoint each). **Nothing is built yet.** The only blocker is mechanical: getting the five phase files off the sandbox and into `~/gbox2/docs/` — the app's file **download/Save action glitched mid-session** (files could only be "opened"), and the sandbox outputs folder is **not** on the real disk, so WSL can't read it directly. Reboot is expected to clear the download glitch.

## 1. Where we are in the project arc

- Phases A (governance/freshness) and B (read-only research agent) are DONE, hand-verified, internal demo green. (Per the 2026-07-22 handoff.)
- Next-phase market call = **YES → Compartments** (police narrative; law/accounting/customs share the same "isolation by client" pattern).
- This advisory session produced the full Compartments plan and the first two Work Packages, ready to hand to Claude Code.

## 2. The five deliverables (all written; all pending transfer into the repo)

Target home: `~/gbox2/docs/`. Filenames are cross-referenced, keep them exact.

1. `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` — the D1–D8 authority + WP map + locked-future linking. (Also exists as the reviewed `.docx`.)
2. `WP-C0_Compartments_Kickoff.md` — data-model build spec.
3. `checkpoint_wp_c0.sh` — WP-C0 hand-checkpoint.
4. `WP-C1_Compartments_Kickoff.md` — enforcement-core build spec (C1-α resolved to B in-file).
5. `checkpoint_wp_c1.sh` — WP-C1 hand-checkpoint (the IA bar).

Both `.sh` scripts pass `bash -n` and carry repo-specific vars at the top to fill in before running.

## 3. Locked decisions (do not relitigate)

- **D1** Compartment = client/case/file container; non-hierarchical; orthogonal to clearance; relabelable (police: *File*).
- **D2** Enforce as a filter **inside `classified_retrieve`, NOT new collections** (per-file scale). Supersedes the July 4 "additional collections" note.
- **D3** Coverage rule: object's compartment must be covered by user's membership; **untagged = visible to all at clearance** (additive, non-breaking).
- **D4** No-oracle: hidden objects absent from results + **404 (not 403)** on direct fetch; compartment existence is itself need-to-know.
- **D5** Membership via **groups** (mirrors clearance-via-groups).
- **D6** Two slugs: `compartments.manage`, `documents.compartment`; tagging editor separate from classification/governance editors.
- **D7** Agent scoping: effective set = **intersection(agent ceiling, invoker)**; creation ceiling ⊆ creator. Extends the locked min() guarantee.
- **D8** (revised) Compartment selector is a **first-class upload control from day one**; default value **none**; editable after upload.
- **C1-α RESOLVED = (B)** Postgres is the **query-time authority** (look up each candidate's compartment in `document_compartments`); Qdrant-native payload filtering deferred as a future perf optimisation (sync-lag = leak risk).

## 4. Locked-FUTURE: Compartment Linking (not this phase)

Associate files across compartments so a top-of-hierarchy role (police: Chief Constable / DCC) sees the big picture. **Scope confirmed = option (b): full read of the linked files.** Principles banked: link = its own audited/classified object (never blanket membership); least-privilege (linked files only); link existence is need-to-know behind its own slug; master-overview is link-scoped, not god-mode. **Open design note:** support a **sealed compartment** that excludes even the master-overview role (the IA subject can be the Chief). WP-C0 schema must not preclude it — do **not** add a `sealed` column now; a later clean `ALTER` adds it. Placeholder = WP-CL.

## 5. The blocker + resume options (in order of preference)

1. **After reboot, retry the download cards** — save the five files to `C:\Users\MUB\Downloads`, then:
   `mkdir -p ~/gbox2/docs && cp /mnt/c/Users/MUB/Downloads/{Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md,WP-C0_Compartments_Kickoff.md,WP-C1_Compartments_Kickoff.md,checkpoint_wp_c0.sh,checkpoint_wp_c1.sh} ~/gbox2/docs/ && chmod +x ~/gbox2/docs/checkpoint_wp_c*.sh && ls -l ~/gbox2/docs/`
2. If Save still fails: **connect a folder** via the app's folder access, then the advisor writes the files directly into it. NOTE: the folder picker **rejects UNC paths** (`\\MUBHOST\Kuloko` failed) — pick a **local** folder (e.g. `C:\Users\MUB\Downloads`), not the share.
3. Last resort: advisor pastes each file's contents; recreate in WSL with **`nano`** (not heredocs — bracketed-paste breaks them in this terminal).

Note: the earlier `.txt`/share round-trip (`\\MUBHOST\Kuloko` → `/mnt/mubhost`) works for reading, but only `WP-C1.txt` was ever placed there; the other four were never saved to the share.

## 6. Next actions (once files are in `~/gbox2/docs/`)

1. Claude Code executes **WP-C0**: migration (next number after alembic 0015), three tables (`compartments`, `group_compartments`, `document_compartments`; `document_compartments` PK on `document_name` = one compartment/doc), seed the two slugs to Administrators; run `checkpoint_wp_c0.sh`; commit. Must prove **suite + eval unchanged**.
2. Then **WP-C1** on top: compartment filter in `classified_retrieve` (approach B), caller set as predicate input, no-oracle 404, eval leak-gate; run `checkpoint_wp_c1.sh` (the IA bar); commit.
3. Advisor to draft **WP-C2..C5** on request.
4. Suggested: run **Paul's demo** around this phase boundary so he co-owns direction before the security core is touched.

## 7. Advisor carryovers / flags

- **Second Protected-B account needed** for the WP-C1 same-level test. Cassie is B **via the "Classification Two" group** — so the investigator compartment must be granted through a **separate** group, not that one. No named 2nd account chosen; Claude Code may create a fixture pair.
- Repo specifics still to confirm when building: migration format/number, real `users`/`groups`/permissions table names + the `agent.*` seed pattern, query endpoint + body field, direct doc-fetch endpoint (for the 404 check), `audit_log` retrieval-event columns (no `created_at` → order by `id DESC`), harness fixture format, current over-fetch/candidate-pool depth.
- Model note from handoff: Claude Code runs on Fable 5, which occasionally reroutes security-heavy prompts — expect the odd inconsistency on this security work; verify by hand.
