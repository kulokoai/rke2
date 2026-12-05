"use client";

import type { ReactNode } from "react";
import { PageHelp } from "@/components/help/PageHelp";
import type { HelpTopic } from "@/lib/help/explainers";

/**
 * WP-UX8 (γ): the wireframe's admin page header — title and a one-line count
 * on the left, search and the primary action on the right — with the
 * screen's error / notice line under it. One component so every admin screen
 * reads the same way (docs/Kuloko_UI_Prototype_v2_1.html, `.page-header`).
 */
export function AdminPageHeader({
  title,
  subtitle,
  actions,
  error,
  notice,
  help
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  error?: string | null;
  notice?: string | null;
  /** A plain-language "what does this page do?" panel (admin screens only). */
  help?: HelpTopic | HelpTopic[];
}) {
  return (
    <>
      <header className="k-admin-head">
        <div className="k-admin-titles">
          <h1 className="k-page-title">{title}</h1>
          {subtitle ? <p className="k-admin-sub">{subtitle}</p> : null}
        </div>
        {actions ? <div className="k-admin-actions">{actions}</div> : null}
      </header>
      {(Array.isArray(help) ? help : help ? [help] : []).map((t) => (
        <PageHelp key={t} topic={t} />
      ))}
      {error || notice ? (
        <div className="k-admin-flash">
          {error ? <p className="k-chip k-chip-red">{error}</p> : null}
          {notice ? <p className="k-muted">{notice}</p> : null}
        </div>
      ) : null}
    </>
  );
}
