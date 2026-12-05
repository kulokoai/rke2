# WP-C5 §8 — assumptions confirmed against HEAD (669181f), 2026-07-26

1. **Locked chip/badge grammar + component — FOUND; reused (C5-β).**
   The chip family is `.k-chip` + colour variants
   (`ui/src/styles/kuloko-theme.css:132-148`), mapped for clearance by
   `ui/src/lib/chips.ts:clearanceChipClass`. Citations already render
   `ClassificationBadge` / `FreshnessBadge` as `k-chip` spans
   (`KulokoChatShell.tsx:277-317`); the register row renders the same
   grammar (`IngestPanel.tsx:689`). Compartment chips reuse `k-chip` with
   `k-chip-navy` — an existing family colour NOT used by the clearance
   ladder (slate/blue/gold/red) or freshness (red/amber), so no new visual
   language and no collision. One new shared component
   (`components/ui/CompartmentChip.tsx`) is the only chip renderer;
   label-driven (current label, C3 relabel reflected), never slug/UUID.

2. **Coverage predicate reusable at render time — YES, server-side.**
   Both render feeds already resolve the viewer's covered set via the C1
   resolver: `list_documents` (`documents.py:636`, `comp_set` for the C2.1
   guard) and the query gateway (`gateway.py:150`, `compartment_set` for
   retrieval). THE chip gate is one new helper in `compartments.py`
   (`covered_compartment_labels`) consuming that same set — the UI renders
   only what the server sends and holds no coverage logic at all. A
   non-coverer's payload never contains the field (absence, not null — no
   placeholder, no key-count oracle; D4), so the UI *cannot* leak what it
   never receives.

3. **The render sites — TWO in the UI, covering the three surfaces.**
   Citations: the badge cluster in `KulokoChatShell.tsx` (drawer,
   :384-388). Register + governance/freshness register + review queue: ONE
   row template in `IngestPanel.tsx` (:684-712) — by the locked WPA-2 D5
   decision the governance register and review queue ARE `/api/documents`
   filtered, one endpoint, one table. So one chip component, wired at two
   sites, covers all three §4 surfaces; the checkpoint still probes all
   three payload views separately.

4. **Print behaviour of the existing clearance badge — GAP (anticipated).**
   The only `@media print` block is dashboard-scoped (`globals.css:2085`);
   `kuloko-theme.css` has none. `.k-chip` variants are background+border
   styled, and browsers drop backgrounds in print by default — badges
   currently survive as text+border only, with colour lost. Closed for
   badges and chips together, per the brief: a `@media print` rule on
   `.k-chip` (`print-color-adjust: exact` + `-webkit-` prefix +
   `break-inside: avoid`) in `kuloko-theme.css`, so compartment chips AND
   the existing clearance/freshness badges keep their colour semantics on
   paper. (Hand print/PDF verification of all three surfaces remains
   Mub's §6 step.)

5. **Single-compartment holds everywhere.** `document_compartments` keys on
   `document_name` (PK, one tag per doc, 0016); the helper returns at most
   one `{key,label}` per name (own tag first, else the parent's — split
   pages inherit, same as classification/freshness); both render sites
   consume one optional object, no list shape anywhere.

6. **No count/visibility coupling.** In `list_documents` the field is
   attached AFTER the C2.1 hide-filter, the freshness counts, the queue
   filters, `total`, and the limit slice — it decorates only rows already
   chosen for return and can change no number. In the gateway it decorates
   the sources map beside classification/freshness — retrieval points,
   audit fields, and handoff are untouched. For a non-coverer both
   payloads are byte-identical to pre-C5 (the key is simply never
   emitted). §6.6 invariance is enforced by construction and asserted in
   the checkpoint.

**C5-α and C5-β confirmed as locked — no adjustment required.**
No migration; C5 is presentation-only (one backend helper + two payload
decorations + one UI component + print CSS + checkpoint).
