"use client";

/**
 * WP-UX6-γ — THE card. One of these exists. There is not a variant per screen.
 *
 * Before this there were eight: .card, .k-card, .k-card-sm, .k-login-card,
 * .promptCard, .promptCardHeader, .dashboardChatCard, .ingestionSourceCard.
 *
 * NO CARD WITHIN A CARD (design direction rule 2). If content inside a card
 * needs its own boundary it wants a table row or a divider, not another card.
 * `flush` exists for exactly that: a card whose body is a table, where the
 * table supplies its own padding.
 */

import type { ReactNode } from "react";

export function KCard({
  title,
  meta,
  actions,
  footer,
  flush = false,
  children
}: {
  title?: ReactNode;
  /** Short qualifier beside the title — a count, a timestamp, a source. */
  meta?: ReactNode;
  /** Right-aligned controls in the header. */
  actions?: ReactNode;
  footer?: ReactNode;
  /** Drop body padding, for a card whose body is a table. */
  flush?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className="k-ui-card">
      {title || actions ? (
        <header className="k-ui-card__head">
          <div className="k-ui-card__titles">
            {title ? <h2 className="k-ui-card__title">{title}</h2> : null}
            {meta ? <p className="k-ui-card__meta">{meta}</p> : null}
          </div>
          {actions ? <div className="k-ui-card__actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className={flush ? "k-ui-card__body k-ui-card__body--flush" : "k-ui-card__body"}>
        {children}
      </div>
      {footer ? <footer className="k-ui-card__foot">{footer}</footer> : null}
    </section>
  );
}
