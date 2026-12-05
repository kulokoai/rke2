/**
 * WP-UX6-γ — the primitive barrel. FOUR primitives, one of each.
 *
 * Acceptance criterion 7 is that these are SINGULAR: a screen that needs a
 * card, a form row, a banner or a confirmation imports it from here and does
 * not write its own. If one of these does not fit, the fix is to extend the
 * primitive — and to say so in the migration checklist — never to fork it.
 *
 * The banner is StandingBanner, which WP-UX5-γ already wrote as a generic
 * component ("Generic on purpose… the brief asks for reuse rather than a
 * bespoke component per condition"). It is re-exported here rather than
 * replaced: a second banner would BE the thing this WP exists to stop, and
 * UX5's tests must keep passing unmodified.
 */

export { KCard } from "./KCard";
export { KFormRow } from "./KFormRow";
export { KConfirmDialog } from "./KConfirmDialog";
export { StandingBanner, AdminFloorBanner } from "../StandingBanner";
