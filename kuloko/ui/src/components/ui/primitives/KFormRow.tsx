"use client";

/**
 * WP-UX6-γ — THE form row: label · control · description · badge, ONE line.
 *
 * This is the primitive that fixes UX2 F7 directly. The permission grid put a
 * ~10-character description column beside acres of empty page, so "Submit
 * queries against active data sources" became a five-line stack, and 22
 * permissions spanned three screens. It also right-aligned the slug beside a
 * left-aligned description and floated `admin only` badges mid-sentence.
 *
 * So the row is a GRID, not a flex pile:
 *   [control] [label + slug] [description ....................] [badge]
 * The description column takes the remaining width — direction rule 4, use
 * the horizontal space — and everything is baseline-aligned on one line.
 *
 * `as="label"` wraps the whole row in a <label> so the entire strip is a hit
 * target for its checkbox, which is the other half of the density win.
 */

import type { ReactNode } from "react";

export function KFormRow({
  control,
  label,
  slug,
  description,
  badge,
  htmlFor,
  as = "div",
  disabled = false,
  title
}: {
  /** Checkbox, radio or switch. Omit for a read-only row. */
  control?: ReactNode;
  label: ReactNode;
  /** Machine name shown beside the label in mono — never right-aligned. */
  slug?: string;
  description?: ReactNode;
  /** Trailing qualifier: "admin only", "system", a count. */
  badge?: ReactNode;
  htmlFor?: string;
  as?: "div" | "label";
  disabled?: boolean;
  /** Native tooltip — used to explain a disabled row rather than hiding it. */
  title?: string;
}) {
  const inner = (
    <>
      {control ? <span className="k-ui-row__control">{control}</span> : null}
      <span className="k-ui-row__label">
        <span className="k-ui-row__name">{label}</span>
        {slug ? <code className="k-ui-row__slug">{slug}</code> : null}
      </span>
      <span className="k-ui-row__desc">{description}</span>
      {badge ? <span className="k-ui-row__badge">{badge}</span> : null}
    </>
  );

  const className = disabled ? "k-ui-row k-ui-row--disabled" : "k-ui-row";

  if (as === "label") {
    return (
      <label className={className} htmlFor={htmlFor} title={title}>
        {inner}
      </label>
    );
  }
  return (
    <div className={className} title={title}>
      {inner}
    </div>
  );
}
