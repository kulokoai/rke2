# WP-UX2.1a — Honest signals, round two

**Status:** **PROPOSED** — awaiting Mub lock.
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `e265a76` (WP-UX2).
**Source:** `docs/WP-UX2_DesignAudit_Findings.md` — the honest-signals subset of the audit's 34 findings.
**Runs while Phase D waits on D-θ.**

---

## 1. Why this exists

Three of the audit's findings are not usability polish. They are the appliance **telling the user
something untrue**, which is the same defect class WP-UX1 was created to close — and one of them sits on
the screen where permissions and compartment grants are assigned.

| Finding | What the user is told | What is true |
|---|---|---|
| `GroupsScreen` Save on a system group | **"Saved"** | Nothing was written |
| Six unsaved-work sites | *(nothing)* | Their edits were discarded |
| Dashboard failure text | "run `kubectl -n rag logs` / `./auto/deploy.sh`" | K3s is disabled and slated for removal; the user has no such box |

**The GroupsScreen one is the serious one.** For a product whose entire pitch is auditable access
control, an administrator who removes a permission from a system group and is told it worked has been
given a false attestation on the security-administration screen. It is not a leak and not privilege
escalation — the guard is doing its job, correctly, because `tests/smoke_phase0.sh:168–171` requires
`Administrators` to hold every slug and both system groups to exist. **The defect is the lie, not the
guard.**

> **CORRECTED 2026-08-14, twice over.** *(a)* This paragraph and `§6.4` both cited
> **`checkpoint_wp_c0.sh`** as the holder of the system-group invariants. It carries **none** — they
> live in **`tests/smoke_phase0.sh:168–171`** (`system groups All Users + Administrators`,
> `Administrators granted every slug`), which runs as Part 1 of the acceptance suite. Grepped and
> confirmed in `WP-UX2.1a_Assumptions_Confirmed.md` §8.5 and `WP-UX2.1a-0_Findings.md` §0.
> *(b)* More importantly, **the premise above turned out to be false**: the guard was **not** doing
> its job. `PUT /api/groups/{All Users}/permissions` returned **200 and wrote**. The defect was the
> lie *and* the missing guard — see `a7f79df` (**WP-UX2.1a-0**), which shipped α's server half as a
> security fix. This section is left as written because it is the record of what was believed when
> the WP was scoped.

The other two are cheaper but the same shape: silence where the truth was available, and stale operational
copy that also discloses infrastructure detail (the `rag` namespace) to end users who have no use for it.

## 2. Objective

Make all three surfaces report the truth. **No enforcement changes** — the system-group guard, every
coverage predicate, and every locked wording stay exactly as they are.

## 3. Design decisions — PROPOSED

**UX2.1a-α — a system group refuses honestly, in BOTH layers. (RECOMMENDED.)**

- **UI:** the controls are **disabled** for `All Users` and `Administrators`, with a visible reason —
  e.g. *"System groups can't be modified."* No enabled Save that does nothing.
- **Server:** the API **refuses independently** — an explicit refusal status and an **audited** denial —
  regardless of what the UI did.

*Rationale, and it is this project's own idiom:* `_resolve_upload_compartment`'s docstring already states
it — *"audited 403 (server-side claim; the UI hiding the selector is convenience)."* The UI disabling a
control is a courtesy; the server refusing is the guarantee. A silent server-side no-op is neither.

**Critical: this must not become a success-shaped refusal or a refusal-shaped success.** If the server
currently returns 200 and writes nothing, that is the bug. See §8.1 — establish which layer is lying
before writing code.

**UX2.1a-β — ONE unsaved-changes pattern, reused in all six places. (RECOMMENDED.)**
Not six bespoke fixes. A single dirty-state mechanism: a visible indicator that there are unsaved
changes, and a confirm **only** on genuinely destructive navigation (cancel, close, navigate away) —
**not** on every interaction.

*Rationale:* the same "one predicate, reused everywhere" discipline Phase C ran on, applied to the UI.
Six variants is how the seventh site gets forgotten.

*Deliberately not proposed:* a browser `beforeunload` prompt. It cannot be styled, fires on legitimate
navigation, and users learn to dismiss it — which makes it worse than nothing.

**UX2.1a-γ — operational detail comes off the user-facing surface. (RECOMMENDED.)**
The user sees that the service is unavailable and who to contact. The `kubectl` invocation, the namespace,
and the deploy path go where operators actually look — logs and the audit trail — not onto an end user's
screen. This is a small **information-disclosure** improvement as well as a correctness one: `rag` is a
namespace on a deployment path that is being retired, and naming internal infrastructure to end users is
gratuitous.

*Also:* replace it with something true for the **current** deployment. The compose stack is the live one;
the K3s path is disabled. Do not simply swap one stale runbook line for another.

**UX2.1a-δ — the locked wordings and the deliberate-by-design register are untouched. (RECOMMENDED.)**
Specifically off limits: UX1-β's *"No extractable text — this document won't be searchable."*, UX1-δ's
*"No compartment change"*, the absent upload cue for a non-entitled inherited tag, the compartment
picker's unexplained omissions, identical refusal bodies, and W1's visible-but-disabled Deploy. A
consistency pass will want to normalise several of these. It must not.

## 4. What to build

- System-group refusal: UI disabled state + reason; server-side refusal with an audited denial (α).
- One dirty-state mechanism, applied to all six sites named in the findings doc (β).
- Replace the dashboard failure copy; move operational detail to logs (γ).

## 5. Out of scope

| Not this WP | Why |
|---|---|
| **Accessibility** (focus rings, keyboard operation, `aria-current`) | `WP-UX2.1b` — procurement-relevant, needs a real budget and probably an external audit |
| **Visual consistency** (`.k-btn` background, Preview/Edit divergence, spacing/type scale) | `WP-UX2.1c` — judgement about rendered pixels, needs someone at the screen |
| The three §7 escalations from the audit | Mub's decision; protected surfaces |
| W1 finding 6 (Condition branch edges) | Still open, still separate |
| Re-running `:improve` or any auto-fix mode | **`e265a76` is the spec.** Re-auditing would expand scope |
| Any enforcement change | The system-group guard is correct and stays |

## 6. Acceptance criteria — `checkpoint_wp_ux2_1a.sh`

1. **α server-side, the core assertion:** a `PATCH`/`PUT` against a **system group** via the **API
   directly** (not the UI) returns an **honest refusal status**, writes **no** rows to
   `group_permissions` / `group_compartments` / `groups`, and emits an **audited denial**. It must not
   return 200.
2. **α positive control (non-vacuous):** the same call against a **non-system** group **succeeds** and
   writes. Without this, line 1 can pass because the fixture or auth is broken.
3. **α UI:** the system-group controls render disabled with a visible reason; no enabled Save exists on
   that path (vitest).
4. **System-group non-regression:** the invariants at **`tests/smoke_phase0.sh:168–171`** — both
   groups exist, `Administrators` holds every slug — still pass **unmodified**.
   *(**Corrected 2026-08-14**: this line said `checkpoint_wp_c0.sh`, which carries no system-group
   assertion at all. See the correction note in §1.)*
5. **β:** the dirty-state mechanism is **one** implementation, applied at all six sites; leaving a dirty
   form by a destructive route prompts, and a clean form does **not** (vitest).
6. **γ, scriptable:** `grep -rniE "kubectl|deploy\.sh|namespace rag|-n rag" ui/src/` returns **nothing**
   in user-facing strings. The replacement copy names no internal infrastructure.
7. **δ, scriptable:** the locked strings are byte-identical — *"No extractable text — this document won't
   be searchable."* and *"No compartment change"* both still present, verbatim.
8. **Regression:** C0–C6.2 + W1 + UX1 checkpoints green; `tests/acceptance_phase1.sh` green; retrieval
   eval `--gate` GREEN with the C1 leak gate armed; tsc clean; vitest green apart from the known
   `query-workspace.test.tsx` failure.

**Hand check (short).** Cassie: open `Administrators`, confirm the controls are visibly disabled and say
why, and that there is no Save that appears to work. Start editing a group, navigate away, confirm the
warning. Confirm the dashboard failure message names no infrastructure. **This is the part no script can
assert** — the whole finding was that a success message appeared where nothing happened.

## 7. Commit

```
WP-UX2.1a: honest signals round two — system-group refusal, unsaved-work warning, stale ops copy

- a system group now REFUSES honestly in both layers: the UI disables its
  controls with a visible reason, and the API refuses independently with an
  audited denial. It previously reported success while writing nothing — a false
  attestation on the screen where permissions and compartment grants are assigned
- one dirty-state mechanism, reused at all six sites that previously discarded
  unsaved work silently (not six bespoke fixes)
- the dashboard failure message no longer instructs end users to run kubectl in
  the rag namespace or ./auto/deploy.sh: stale (K3s is disabled and slated for
  removal) and gratuitous infrastructure disclosure. Operational detail moved to
  logs; the user is told the service is unavailable and who to contact
- no enforcement change: the system-group guard is correct and untouched, and
  every locked wording from UX1 and the deliberate-by-design register is intact
```

**Stop after the checkpoint is green and committed. Report back. Do not push.**

## 8. Assumptions to confirm before coding

1. **Which layer is lying?** Establish whether the system-group guard is **client-side only** (server
   would happily write) or **server-side but silently no-op** (returns 200, writes nothing). The fix
   differs, and if the server would actually write, that is a **more serious finding than the audit
   recorded** — report it before proceeding.
2. **The six silent-discard sites**, named from the findings doc, with their file paths — confirm they
   are six and that none sits on an out-of-scope surface from `WP-UX2_DesignAudit_Kickoff.md` §3-β.
3. **Is there an existing dirty-state or unsaved-changes pattern anywhere in the UI** to reuse rather
   than invent? Check the workflow builder first — it has save/reopen semantics already.
4. **Where the `kubectl` copy lives**, and whether that surface is genuinely end-user-facing or
   admin-only. If admin-only, γ becomes "make it accurate for the compose stack" rather than "remove it".
5. **Does anything in the suite or `checkpoint_wp_c0.sh` assert the current 200-on-system-group
   behaviour?** If a test encodes the lie, it needs correcting with the fix — and say so in the header,
   per the supersession convention C6.1 established.
6. **Do the hand-check sheets reference any string this WP changes?** UX1 invalidated one by relabelling
   a control. If so, update the sheet in the same commit rather than leaving it to go stale.
