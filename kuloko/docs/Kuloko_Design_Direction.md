# Kuloko — Design Direction

**Status:** **LOCKED**, 2026-08-27, as `WP-UX6-α`. **Written down because it was never written down**
— which is why ten screens each invented their own.
**Companions:** `docs/Kuloko_Information_Architecture.md` · `docs/Kuloko_UI_Migration_Checklist.md`
**Source of truth for pixels:** `docs/Kuloko_UI_Prototype_v2_1.html` — *the wireframe is the spec*
(`CLAUDE.md` §9).

---

## 1. The direction, in one sentence

**Kuloko looks like a records system, not a consumer application:** dense, information-first,
high-contrast, undecorated, and legible at a glance to someone working through volume.

## 2. Why this and not something else

The users are officers and records officers **working through volume**, not visitors being persuaded.
That single fact settles most arguments:

- **Density is a feature.** A screen that shows 22 permissions at once is better than a prettier one
  that shows eight and hides fourteen behind a scroll. The tester's *"surely it can be compressed"*
  is a density complaint, not a styling one.
- **An undecorated interface ages better.** This appliance has a long deployment life and no
  update channel to the outside world. Anything fashionable dates; anything structural does not.
- **Contrast is an accessibility floor, not a taste.** Public-sector procurement asks about WCAG,
  and the honest answer has to be yes.

## 3. The rules

1. **Tabular data is a table.** Not cards in a grid, not a list of divs pretending to be rows.
2. **No card within a card.** One level of elevation. If something needs a border inside a bordered
   thing, it needs a table row or a divider instead.
3. **One accent colour, and it means "primary action".** `--k-accent` (the prototype's `--blue`)
   is not decoration. If two things on a screen are blue, one of them is wrong.
4. **Use the horizontal space.** The current layout wastes it — a ten-character description column
   beside acres of empty page is the single most-cited UX2 finding.
5. **Vertical rhythm comes from the spacing scale**, never from a hand-typed `px`.
6. **Every interactive element shows focus.** Non-negotiable; the token makes it free.
7. **Colour is never the only carrier of meaning.** A status dot gets a word beside it.
8. **State what is true, show nothing otherwise.** No placeholder metrics, no dashes standing in for
   numbers we could compute but didn't, no progress bars that are animations.

## 4. Type

| Role | Face | Why |
|---|---|---|
| Headings, metrics, labels | **Rajdhani** 600/700 | condensed — carries a long label in a narrow column |
| Body, tables, prose | **DM Sans** 400/500/700 | high x-height, unambiguous at 13px |
| Legacy / unmigrated screens | Manrope | pre-restyle default; migrates screen by screen |

**All three are self-hosted from `/fonts`** (SIL OFL 1.1). **No CDN, no hosted font, ever** — the
appliance must build and run with zero external network references. This is a sovereignty
constraint, not a performance preference.

## 5. Colour

The palette is the prototype's, **verbatim**. Raw values are never used directly in a component;
components consume the **semantic layer** (`--k-surface`, `--k-text`, `--k-accent`, …) so that dark
mode is a re-map of the semantic layer and not a rewrite of every screen.

**Status colours are paired** — a foreground and a background that are legible together
(`--k-ok` / `--k-ok-bg`), because a status is almost always a chip.

## 6. Density target

**1366×768.** The constraining case is a records officer on a standard-issue laptop, not a
developer on a 27-inch monitor. A layout that fits 1366×768 fits everything above it.

## 7. What this direction does NOT license

**A tidy-up pass must not normalise the eight deliberate-by-design behaviours**
(`docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ). Several of them read as defects and are load-bearing
anti-oracles: the absent upload cue, the compartment picker's unexplained omissions, the identical
refusal bodies, the register's silent empty state, W1's visible-but-disabled Deploy, and the locked
wordings. **Coherence stops where the security model begins.** When the two conflict, the security
model wins and the inconsistency is correct.
