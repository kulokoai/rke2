# WP-UX2 — Frontend design audit (EVALUATE ONLY)

**Status:** **PROPOSED** — awaiting Mub lock.
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `9a5ca34`.
**Tool:** `frontend-design-audit` (mistyhx, MIT) — a Claude Code plugin, verified 2026-08-10 as 22 files
of markdown/JSON with **no executable code, no network calls, no credential access** outside its example
HTML demos.
**Runs while Phase D waits on D-θ** (Mike's Warehouse-tier extract).

---

## 1. Why this exists

The UI has been built work-package by work-package over several months, each one correct in isolation and
checkpoint-verified. Nobody has ever looked at it **as a whole** and asked whether it hangs together —
consistent spacing, coherent typography, sane empty states, keyboard access, contrast. Mub wants broad
feedback, and a structured heuristic pass is a cheap way to get it.

**But this codebase has a specific hazard that makes the tool's default mode unsafe.**

Kuloko's UI carries **security behaviour that a usability audit will score as defects.** The clearest
case: WP-UX1 deliberately made a non-entitled inherited compartment tag produce **no feedback at all** on
upload — byte-identical to a fresh upload — because the presence or absence of a cue was a
**filename-probe oracle** (`f373bc5`). A Nielsen-style audit reads that as *Principle 1, Visibility of
System Status: no feedback on action*, and helpfully adds a message. That single "fix" reintroduces the
exact oracle the WP existed to remove.

The same trap exists in at least three more places. So this WP is deliberately **evaluate-only.**

## 2. Objective

Produce a **design audit report** covering the visually and interactively neutral surfaces of the UI.
**No code changes.** Findings are triaged by Mub afterwards; implementation, if any, becomes `WP-UX2.1`
with its own scope and checkpoint.

## 3. Design decisions — PROPOSED

**UX2-α — EVALUATE ONLY. The tool's auto-fix modes are forbidden in this WP. (RECOMMENDED.)**
Use `/frontend-design-audit:evaluate` and nothing else. **Do not run `/frontend-design-audit`
(full mode, which implements), `:improve`, or `:quick`.** The only file this WP writes is its own report.

*Rationale:* auto-fix on a codebase whose UI encodes no-oracle guarantees is the highest-leverage way to
silently undo eight work packages of security work — and the checkpoints mostly assert **API** behaviour,
so a UI-side regression would not necessarily turn a checkpoint red.

**UX2-β — scope by surface, and the boundary is security-sensitivity, not tidiness. (RECOMMENDED.)**

**IN scope — audit these:**

| Surface | Files (indicative) |
|---|---|
| Workflow builder + library | `ui/src/components/workflows/**` |
| Prompt Library / Agent Studio | prompt + agent components |
| Query workspace presentation | `ui/src/components/query/**` (layout, typography, streaming states — **not** citation gating) |
| Admin forms | users, groups, audit views |
| Login / session surfaces | `ui/src/app/login/**`, `LoginForm.tsx` |
| Global: typography, spacing, colour, focus states, contrast, keyboard nav | app-wide CSS/tokens |

**OUT of scope — do not audit, do not propose changes to:**

| Surface | Why |
|---|---|
| `ui/src/components/upload/UploadCue.tsx` | UX1-γ: absence of a cue **is** the security property |
| `ui/src/components/upload/IngestPanel.tsx` | compartment picker + terminal-state wording, both locked |
| Any compartment picker or chip | C2-β: the picker shows only assignable compartments; the omission is the point |
| The document register's filtering / empty states | C2.1: absence only — an empty register must not explain itself |
| Error and refusal messages on `documents.*`, `/provenance`, purge, download | D4: refusals are deliberately **indistinguishable** |
| `ui/src/lib/api/controlPlane.ts`, `queryStreamClient.ts` | UX1-ε: the single 401 interceptor |

**UX2-γ — a finding that touches an out-of-scope surface is ESCALATED, never implemented.
(RECOMMENDED.)** If the audit surfaces something genuinely worth knowing about a protected surface, it
goes in a clearly separated **"Escalated — security-sensitive, Mub decides"** section of the report, with
the security property it would affect named. It does not go in the main findings list, and it is never
actioned in this WP.

**UX2-δ — the "deliberate by design" register goes to the tool UP FRONT. (RECOMMENDED.)**
Before auditing, CC records the list below in the report and treats each as **correct, not a finding.**
These will otherwise be reported as usability failures:

1. **No feedback when an upload inherits a compartment the actor cannot see** — UX1-γ, an anti-oracle.
2. **The compartment picker omits compartments without explanation** — C2-β. "Some options hidden" text
   would itself be the leak.
3. **The register never says "N documents hidden from you"** — C2.1: absence only.
4. **Identical, unhelpful 404s** on purge / provenance / download refusals — a distinguishable refusal
   *is* the oracle (WP1a-5, C6.1, C6.2).
5. **Deploy is visible but disabled** with "execution not yet available" — W1's honest stub; hiding it or
   faking success are both worse.
6. **"No extractable text — this document won't be searchable"** — UX1-β locked wording. Not to be
   reworded, and specifically must never read "failed".
7. **"No compartment change"** as the upload default — UX1-δ, deliberately not "None".
8. **No contextual help explaining compartments** near any compartment control — explaining the model to
   someone outside it is an oracle by another route.
   *Narrowed by Tery, 2026-11-05:* the **administrator-only** screens (Admin → Labels and the first-run
   wizard, both opened only by people who already see every label) may explain labels with examples
   (`ui/src/lib/help/explainers.tsx`). The upload picker, "Restrict to…", and every non-admin screen stay
   silent exactly as before.

**UX2-ε — no new runtime dependencies. (RECOMMENDED.)** The appliance is air-gap-capable. Any suggestion
involving a CDN, a hosted font, or an external icon library is **rejected on sight** — the tool's own
reference file contains a `<script src="https://unpkg.com/lucide@latest">` pattern, which is a
non-starter here. Anything of that kind must be bundled, and that is a `WP-UX2.1` decision, not this one.

## 4. What to produce

A single report: **`docs/WP-UX2_DesignAudit_Findings.md`**, containing:

- the **deliberate-by-design register** (§3-δ) stated up front, so a reader knows what was excluded and why;
- **findings** for in-scope surfaces, each with the tool's 0–4 severity, the principle, the file and line,
  and a concrete suggested fix;
- **strengths** — what the UI already does well (the tool reports these; keep them, they are useful signal);
- a separate **"Escalated — security-sensitive"** section per §3-γ, if anything arises;
- a **"Rejected — dependency"** section per §3-ε, if anything arises;
- a short **triage table** at the end: finding → severity → suggested owner (UX2.1 / backlog / won't-fix),
  so Mub can work down it rather than re-reading the whole report.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| **Implementing any fix** | UX2-α. Triage first; `WP-UX2.1` implements. |
| Auditing the out-of-scope surfaces in §3-β | Security-sensitive; escalation only |
| Adding dependencies, icon libraries, CSS frameworks | UX2-ε |
| W1 finding 6 (Condition branch edges) | Already a known defect; it will likely be re-found — note it, don't fix it |
| Anything server-side | This is a frontend audit |

## 6. Acceptance criteria

1. **Zero code changes.** `git status` shows **only** the new report file. Any modification under
   `ui/src/`, `backend/`, or `tests/` is a **failed WP** — revert and report.
2. The report covers every in-scope surface in §3-β, and **explicitly states** which files were skipped
   and why.
3. The deliberate-by-design register appears in the report, and **none of its eight items appears as a
   finding.**
4. Every finding carries severity, principle, file/line, and a concrete fix.
5. Any security-sensitive observation appears **only** in the Escalated section, naming the property it
   would affect.
6. Any CDN/external-dependency suggestion appears **only** in the Rejected section.
7. The triage table is present and complete.
8. **No regression run needed** — nothing executable changed. Confirm the working tree is clean apart from
   the report.

## 7. Commit

```
docs: WP-UX2 frontend design audit (evaluate only, no code changes)

- heuristic audit of the neutral UI surfaces: workflow builder, prompt library,
  query workspace presentation, admin forms, login, and app-wide typography /
  spacing / contrast / focus / keyboard access
- security-sensitive surfaces deliberately NOT audited: the compartment cue and
  picker, the register's filtering and empty states, refusal messages, and the
  401 interceptor. Absence of feedback is the security property on each of them
- a deliberate-by-design register is stated up front so eight known anti-oracle
  behaviours are not reported as usability defects
- report only: no fixes implemented, no dependencies added. Triage table at the
  end feeds a possible WP-UX2.1
```

**Stop after the report is committed. Report back. Do not implement anything. Do not push.**

## 8. Assumptions to confirm before starting

1. **The plugin is loaded** — CC was started as
   `claude --plugin-dir ~/plugins/frontend-design-audit` from `~/kuloko`, and
   `/frontend-design-audit:evaluate` is available. If not, stop and report.
2. **The plugin directory is OUTSIDE the repo** (`~/plugins/…`), so it can never be committed here.
   Confirm `git status` in `~/kuloko` shows nothing plugin-related.
3. **Confirm the out-of-scope file list in §3-β matches reality** — component paths may have drifted since
   UX1. Report the actual paths you will exclude before auditing.
4. **The tool's "live website audit" mode is not used.** It takes a URL; `query.rag.local` is a local
   appliance holding real fixture data, and pointing an audit tool at it is unnecessary — the code is
   right here.
