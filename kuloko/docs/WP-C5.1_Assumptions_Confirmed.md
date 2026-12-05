# WP-C5.1 §8 — assumptions confirmed against HEAD (5138d04), 2026-07-28

(The kickoff brief was found in `/mnt/c/Users/MUB/Downloads/` and copied to
`docs/WP-C5.1_Compartments_Kickoff.md` — it was not in the repo at session
start.)

1. **Upload flow returns enough for an accurate cue — YES, cheaply.**
   `POST /api/ingest/upload` (`gateway.py:560`) resolves the compartment
   BEFORE forwarding: `_resolve_upload_compartment` returns the chosen
   `{id, key, label}` from `assignable_compartments` — so at response time
   the handler already holds the assigned compartment's id AND label.
   Membership is one call to the C1 resolver (`user_compartment_set`,
   already imported at `gateway.py:31-32`): member ⇔ `chosen["id"] ∈ set`
   (the resolver returns compartment-id strings). The response today is a
   raw passthrough of Node-RED's `/upload` reply — on success a JSON object
   `{ok, filename, size}` (flow's `upload response` function node) — so the
   cue rides as ONE added key (`compartment_cue`) on the compartmented
   path only, no second round-trip. The uncompartmented path keeps the
   passthrough untouched (byte-identical, §6.3/D8).

2. **Group-members editor carries two principal types — YES via decoration,
   no new endpoint.** The editor is the right-hand members panel of
   `GroupsScreen.tsx` (checkbox list; membership state is PUT whole-set to
   `PUT /api/groups/{id}/members`). It derives CURRENT user membership from
   `/api/users` (`u.groups.includes(name)`); nothing equivalent exists for
   agents — `GET /api/groups` returns only user `member_count`, and
   `/api/agents` doesn't expose groups. Closure WITHOUT a new endpoint:
   decorate the existing `GET /api/groups` rows (already `groups.manage`-
   gated, so §6.7's no-oracle inherits) with `agent_members [{id,name}]`
   from `agent_group_members ⋈ agents`; the agent roster for the picker
   comes from the existing `GET /api/agents` (Administrators hold every
   slug, so a real `groups.manage` holder can always read it; the UI
   degrades to showing current members only if it can't). Writes go through
   the C4 `agent_ids` field on the SAME members PUT (`groups.py:41,171-213`
   — validated, `groups.manage`-enforced, audited with
   `agent_member_count`).

3. **Visual distinction — existing chip-marker idiom reused.** The members
   list marks special rows with small `.k-chip` markers already: `system`
   (`k-chip-navy`, group list) and `admin only` (`k-chip-slate`, permission
   rows). Agent members get the same idiom: the agent's name plus a
   `k-chip k-chip-slate` "agent" marker. No new visual language; the navy
   chip stays reserved for compartment labels (C5-β grammar).

4. **`groups.manage` is the gate — CONFIRMED consistent.** Every
   `/api/groups` route, including the C4 `agent_ids` PUT, is
   `require("groups.manage")` (`groups.py:66,161`). `compartments.manage`
   is not involved anywhere on this surface; C5.1 adds no new gate and the
   agent-member editor inherits exactly the C4 enforcement (403
   server-side for non-holders, §6.6).

5. **C1 resolver callable at upload completion — CONFIRMED.**
   `user_compartment_set` is a standalone per-principal lookup (uncached,
   active-only, `compartments.py:27`) already imported and used by
   `gateway.py` for retrieval; calling it once more at upload completion
   (only on the compartmented branch) is the same pattern
   `routers/ingestion.py:77` uses. No bespoke membership check anywhere —
   the cue's member/not-member branch consumes the resolver's set
   directly.

6. **Cue render site — the upload status list in `IngestPanel.tsx`.**
   Uploads already render a per-file status row (`uploads` state,
   `:568-577` — ⏳/✓/✗ + optional message). The cue attaches to the "done"
   row of a compartmented upload only: `cp()` parses the upload JSON, so
   the `compartment_cue` key is available exactly where status flips to
   done (`:406-409`). An uncompartmented upload's response carries no key
   → state unchanged → render unchanged (D8, §6.3). The compartment name
   in the cue renders through `CompartmentChip` (the ONLY compartment
   label renderer, C5-β), fed by the cue's `{key,label}` — which by
   construction (assumption 1) is the compartment the actor was entitled
   to assign, never anything else (§6.4).

**C5.1-α and C5.1-β confirmed as locked — no adjustment required.**
No migration; C5.1 is presentation/management only (one response
decoration + one GET decoration + two UI surfaces + checkpoint).
