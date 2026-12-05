"use client";

/**
 * WP-UX5 (UX5-γ) — a STANDING banner: a condition the appliance is in, shown
 * until the condition changes.
 *
 * DELIBERATELY NOT DISMISSIBLE, and that is the whole design. A warning people
 * can dismiss becomes wallpaper — they close it once and never see it again,
 * including on the day it starts mattering. This one has to still be there
 * when UX5-δ lands, which may be a while: δ is held pending Mike.
 *
 * It must also not read as an ERROR. Nothing is broken; the appliance is in an
 * at-risk configuration and there is a specific thing to do about it. So:
 * amber, an actionable sentence, and a link to the screen that fixes it —
 * never red, never an exclamation, never "failed".
 *
 * Generic on purpose. γ will not be the last standing warning (an expired
 * licence, a stale credential, a full disk are all the same shape), and the
 * brief asks for reuse rather than a bespoke component per condition.
 */

import type { ReactNode } from "react";

export function StandingBanner({
  tone = "warn",
  children,
  action
}: {
  tone?: "warn" | "info";
  children: ReactNode;
  action?: { href: string; label: string };
}) {
  const warn = tone === "warn";
  return (
    <div
      // `status`, not `alert`: an alert interrupts a screen reader mid-task,
      // which is right for an error and wrong for a standing condition.
      role="status"
      data-testid="standing-banner"
      // WP-UX6-γ: styles moved from an inline style object to the primitive's
      // tokens (kuloko-primitives.css). Behaviour, wording, role and the
      // absence of a dismiss control are UNCHANGED — UX5's assertions in
      // admin-floor-ui.test.tsx pass against this file unmodified.
      className={warn ? "k-ui-banner k-ui-banner--warn" : "k-ui-banner k-ui-banner--info"}
    >
      <span aria-hidden="true" className="k-ui-banner__icon">
        {warn ? "\u26a0" : "\u2139"}
      </span>
      <span className="k-ui-banner__text">{children}</span>
      {action ? (
        <a href={action.href} className="k-ui-banner__action">
          {action.label} {"\u2192"}
        </a>
      ) : null}
      {/* NO DISMISS CONTROL. See the header. If you are adding one, the
          condition should stop being true instead. */}
    </div>
  );
}

/**
 * The single-administrator case.
 *
 * `adminCount` is absent for anyone without `groups.manage` — the API does not
 * send it (auth.py) — so this renders nothing for them. That is intentional:
 * a records officer cannot add an administrator, and telling them the
 * appliance has exactly one is a disclosure with no upside.
 */
export function AdminFloorBanner({ adminCount }: { adminCount?: number | null }) {
  if (adminCount == null || adminCount >= 2) return null;
  return (
    <StandingBanner action={{ href: "/admin/groups", label: "Roles & permissions" }}>
      {/* SYS-19: the steps, in screen names rather than slug names. */}
      {adminCount === 0 ? (
        <>
          <strong>No account can administer this appliance.</strong> Put an
          active account in the Administrators role (Roles → Administrators, tick
          them as a member, Save changes) to restore administration.
        </>
      ) : (
        <>
          <strong>This appliance has one administrator.</strong> If that account
          is lost, no one can manage users, roles or permissions without
          database access. <strong>Add a second administrator:</strong> put a
          second person in the Administrators role (Roles → Administrators, tick
          them as a member, Save changes).
        </>
      )}
    </StandingBanner>
  );
}
