# WP-B2 Follow-up — Comparative/Aggregation Guardrail

WP-B2's functional checkpoint passed (planning, decomposition, grounded cited
HTML brief, classification banner, freshness badges incl. Red on the expired
source, honest "could not determine" gaps, and the download gate — 403 for
non-agent.run users AND clearance-below-brief refusal, both proven by hand).

But the checkpoint surfaced one real accuracy finding to fix before WP-B3:

## The finding
On a cross-document COMPARISON sub-question ("which was the busiest day"), the
agent produced a confident, cited, WRONG answer. The brief stated *"the busiest
day was Friday, July 17, with 179 calls-for-service"* — but the corpus has
**Saturday = 179, Friday = 171**. It conflated Friday's day-label with
Saturday's count. This is the known `agg-busiest-day` boundary (the model can
retrieve figures but cannot reliably rank/compare/sum across them — the R5
structured-data boundary) now manifesting in the flagship brief. The danger is
specifically a confident, authoritative-looking, cited claim that is wrong —
worse than a hedge, because a reader trusts it.

By contrast the agent is reliable at (a) stating single retrieved facts
(falcon-207 ✓, the 733 weekly total stated verbatim in the summary doc ✓) and
(b) admitting when it has nothing (crimson-walrus → five honest "could not
determine" ✓). The failure is narrowly: **computing/comparing across retrieved
facts.**

## The fix — Option A (plan-time tag) + structural synthesis backstop + 2b presentation

**1. Tag comparative/aggregation sub-questions AT PLANNING TIME.**
When the planner decomposes the question, classify each sub-question as either
`factual` or `comparative` (comparative = requires ranking, superlatives,
aggregation, trend, or arithmetic across multiple retrieved values: "busiest /
most / highest / lowest / total across / compare / which day / trend /
increase / average", and semantic equivalents — bias toward tagging
`comparative` when unsure; a false-positive is safe, a false-negative
reintroduces the bug). The tag rides with the sub-question through the whole
pipeline.

**2. Structural synthesis backstop.**
For a `comparative`-tagged sub-question, the synthesis is STRUCTURALLY
constrained — it cannot emit a bare confident conclusion. It must:
  - Present the underlying retrieved figures as a list, each with its `[n]`
    citation (e.g. "Tue 129 [2], Wed 106 [3], Thu 148 [4], Fri 171 [3],
    Sat 179 [2]"). This is the grounded, trustworthy part.
  - Then, per 2b, it MAY offer a conclusion, but ONLY as an explicitly-flagged
    unverified statement (e.g. "Based on these figures, Saturday (18 July)
    appears highest at 179 — comparison not independently verified; confirm
    against the figures above").
The backstop is structural: a `comparative` finding physically cannot render as
a plain authoritative sentence with no figures. Even if the model tries, the
renderer forces the figures-list + unverified-marker form.

**3. The visual marker — an Amber "Unverified comparison" chip, reusing the
existing freshness-chip visual language.**
NOT a stop sign, NOT a hazard triangle (both over-signal danger/error). The
meaning is "lower-confidence, please verify," which is exactly what Amber
already means in the freshness system — so reuse that visual grammar for
consistency (a user who learned "Amber = be careful" reads it instantly).
  - The caveated conclusion carries an Amber chip labelled "Unverified
    comparison — verify against figures" (or similar concise wording).
  - CRITICAL rendering requirements (learned from the freshness-chip CSS-clip
    bug): the chip must be a real styled element with a TEXT LABEL + shape/glyph
    — NOT color-only (fails for colorblind users and in grayscale print). It
    must render in BOTH the on-screen brief AND the print/PDF path (Ctrl-P), and
    must not clip out of view. Confirm in a headless-browser/geometry check like
    the citation-chip probe.

This gives the brief three consistent, visible trust tiers: grounded facts
(plain, cited), source freshness (Red/Amber/Green), and now claim-confidence
(Amber "unverified" on computed comparisons). The brief becomes honest about
which claims it RETRIEVED vs. which it COMPUTED-and-can't-fully-stand-behind.

**4. Harness pin.**
Update/replace the `agg-busiest-day` eval question to assert the NEW behavior:
a comparative question must (a) surface the underlying daily figures with
sources, and (b) any conclusion must carry the unverified-comparison marker —
and it must NOT emit a bare confident bald conclusion. The old "model gets the
answer right" expectation is retired; the correct behavior is now "presents
figures + flags the comparison as unverified." Add a rendering assertion (the
chip is present in the generated brief HTML) so a future CSS/clip regression is
caught. Keep the full suite green.

## Scope
This is synthesis/planning/rendering only — no change to clearance, retrieval
gating, or the read-only constraint (all proven in WP-B1, must stay green).
Don't touch the min() model or the download gates.

## Hand checkpoint after the fix
Re-run the exact WP-B2 question ("Summarize the calls-for-service picture across
the NVPRS testing week of 14 to 18 July, including the busiest day, and state
the amber falcon relay code"). The brief must now:
  - Present the five daily figures (Tue 129 / Wed 106 / Thu 148 / Fri 171 /
    Sat 179) with citations, instead of the bald "Friday, 179".
  - Carry the Amber "Unverified comparison — verify" chip on any busiest-day
    conclusion (and if it concludes, it should say Saturday/179, but flagged).
  - Still return falcon-207 as a normal grounded fact (single-fact lookups are
    unaffected — do NOT over-tag them as comparative).
  - Chip visible on screen AND in print preview.
Commit as a WP-B2 follow-up.
