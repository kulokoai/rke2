# GitHub guardrails — setup before Paul starts

**Repo:** `github.com/Synciant-Systems-Inc/kuloko` (private) · **Org:** Synciant Systems Inc.
**Do these in order.** Menu names shift between GitHub UI revisions, so treat the paths as approximate
and the *settings* as the point.

---

## ⚠️ Read this first — protecting `main` changes your daily workflow

Today you run:

```
git push origin phase1b-value && git push origin phase1b-value:main
```

**That second command stops working the moment `main` is protected.** That is the intended effect, not a
problem — but it means the rhythm becomes:

1. CC commits locally to `phase1b-value` (unchanged).
2. You push `phase1b-value` (unchanged).
3. **You open a PR from `phase1b-value` into `main`.**
4. Paul reviews and merges.

**Practical consequence for a two-person team:** with "require 1 approval", **you cannot merge your own
PR** — Paul must approve it, and vice versa. That is the discipline working as designed, but if Paul is
away for a week, `main` stalls while `phase1b-value` keeps moving. That is survivable (`phase1b-value` is
your working trunk anyway), but decide it deliberately rather than discovering it.

*If the friction proves wrong for you, the setting to relax is "require approvals" — keep everything else.*

---

## 1. Branch protection on `main`

**Settings → Rules → Rulesets → New branch ruleset.** Name it `main protection`.

- **Target:** the default branch (`main`).
- **Enforcement status:** Active.

Enable these rules:

| Rule | Setting | Why |
|---|---|---|
| Restrict deletions | ✅ | `main` is the record |
| Block force pushes | ✅ | you force-pushed `main` twice during the migration; that should now be impossible |
| Require a pull request before merging | ✅ | the whole point |
| — Required approvals | **1** | Paul reviews |
| — Dismiss stale approvals on new commits | ✅ | an approval should apply to what actually merges |
| — Require conversation resolution | ✅ | cheap, stops comments being merged past |
| Require linear history | optional | tidier log; blocks merge commits. Your history is already linear |
| **Require status checks** | ❌ **leave OFF** | there is no CI — the suite needs Docker plus an 11 GB model and cannot run on a hosted runner. Turning this on with no checks configured either blocks everything or asserts nothing |

**Do not** enable "Require signed commits" yet. It is worth doing eventually — an appliance shipping
attestable audit trails from an unattested repo is an odd look — but it needs GPG set up on both machines
first, and this weekend is the wrong time.

## 2. Secret scanning and push protection

**Settings → Advanced Security** (or **Code security and analysis**).

- **Secret scanning:** ✅
- **Push protection:** ✅ ← **this is the valuable one.** It *rejects* a push containing a detected
  credential rather than reporting it afterwards. It converts the manual review recorded in
  `docs/Kuloko_Repo_Migration_Security_Review.md` into a standing control.

If the org-level toggle is available (**Org settings → Code security**), set it there so future repos
inherit it — Pulse, Counterpart and SBFS will all want it.

**Expect one flag:** the two test-fixture passwords (`compartment-smoke-password-55`,
`retrieval-eval-password-55`) may trip a generic-password detector. They are documented, ephemeral, and
deliberately retained. Dismiss as "used in tests" — do not remove them.

## 3. Team access and Paul

**Settings → Collaborators and teams → Add teams.**

- Add **`kuloko-dev`** with **Write**.
- Add Paul to `kuloko-dev` (**Org → Teams → kuloko-dev → Members**).
- Grant permissions **through the team**, not to Paul individually — that is why the teams exist, and it
  is how access survives people joining and leaving.

If Paul needs to merge PRs into a protected `main`, Write is sufficient.

## 4. A PR template — the cheapest thing here

Create `.github/pull_request_template.md`. It formalises what you already do by hand and gives Paul the
context to review without asking:

```markdown
## Work package

WP-___ — brief: `docs/WP-___.md`

## Verification

- [ ] Checkpoint: `docs/checkpoint_wp____.sh` — ___ checks, 0 failed
- [ ] `tests/acceptance_phase1.sh` — GREEN (see handoff §9a for the current count)
- [ ] Retrieval eval `--gate` — GATE: GREEN, 0 fail, 0 skipped, C1 leak gate armed
- [ ] `tsc --noEmit` clean · vitest green apart from the known `query-workspace.test.tsx`
- [ ] Run-log: `docs/run-logs/___`
- [ ] Verification record appended to the handoff §9a

## Leak-gated lines

Which acceptance lines are leak-gated, and did the **positive control** pass first?
(A negative check that passes because auth or a fixture is broken proves nothing —
this has happened five times on this project.)

## Scope

- [ ] No locked wording or deliberate-by-design item changed (`WP-UX2_DesignAudit_Kickoff.md` §3-δ)
- [ ] No enforcement predicate changed, or the change is stated and justified
```

Commit it on `phase1b-value` and it takes effect once merged.

---

## For Paul specifically

He is pulling features across from the old `gbox2`, so three things will save him time:

- **`CLAUDE.md` is the entry point** — refreshed at `0437133`, and it now points at
  `docs/Kuloko_Project_State_Handoff.md` for anything that moves.
- **Branch layout:** `main` and `phase1b-value` are the same commit; `phase1b-value` is where work lands.
  `fix/ingestion-callback-and-reindex` is **archive only** — Mike's July fixes, both since carried across
  by other routes, preserved for provenance.
- **`docs/` is the change-management record**, not scratch: briefs with their locked decisions,
  assumptions confirmations, findings, checkpoint scripts, hand-check sheets. If he wants to know *why*
  something is the way it is, it is written down.

**One thing to tell him out loud:** several UI behaviours that look like defects are deliberate anti-oracle
choices — the absent upload cue, the compartment picker's unexplained omissions, identical 404s on
refusals. They are listed in `docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ. It would be an easy and costly
thing for a new contributor to "fix".
