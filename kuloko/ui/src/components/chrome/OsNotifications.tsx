"use client";

/**
 * The notification area: a bell in the top bar, beside the account button,
 * and the panel it opens. Reads `lib/notifications/store` — see that module
 * for what a notification may and may not say.
 *
 * Every entry carries a glyph and words as well as colour (NF-7): ✓ done,
 * △ needs a look, ✕ did not happen, → in progress, • information.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  clearNotifications,
  dismissNotification,
  markAllRead,
  useNotifications,
  type AppNotification,
  type NotificationTone
} from "@/lib/notifications/store";
import {
  SERVER_NOTICE_POLL_MS,
  markServerNoticesRead,
  pullServerNotices
} from "@/lib/notifications/serverNotices";

const GLYPH: Record<NotificationTone, string> = {
  progress: "→",
  info: "•",
  success: "✓",
  warning: "△",
  error: "✕"
};

const SOURCE_LABEL: Record<AppNotification["source"], string> = {
  upload: "Upload",
  prep: "Workstation prep",
  agent: "Agent",
  system: "Kuloko",
  case: "Cases"
};

function timeOf(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function OsNotifications() {
  const items = useNotifications();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const unread = items.filter((n) => !n.read).length;
  const active = items.filter((n) => n.tone === "progress").length;

  // The latest outcome, announced once to assistive tech.
  const latestOutcome = items.find((n) => n.tone !== "progress" && !n.read);

  // WP-AC5b (Q-20): the appliance's own notices join the bell.
  useEffect(() => {
    void pullServerNotices();
    const timer = setInterval(() => void pullServerNotices(), SERVER_NOTICE_POLL_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    markAllRead();
    void markServerNoticesRead();
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, items.length]);

  const label =
    unread > 0
      ? `Notifications, ${unread} new`
      : active > 0
        ? `Notifications, ${active} in progress`
        : "Notifications";

  return (
    <div className="k-os-account k-os-notify" ref={rootRef}>
      <button
        type="button"
        className="k-os-account-btn k-os-notify-btn"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {active > 0 ? <span className="k-os-notify-activity" aria-hidden="true" /> : null}
        {unread > 0 ? (
          <span className="k-os-notify-badge" aria-hidden="true">
            {unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </button>

      <span className="k-os-notify-live" aria-live="polite">
        {latestOutcome ? `${latestOutcome.title}. ${latestOutcome.detail ?? ""}` : ""}
      </span>

      {open ? (
        <div className="k-os-account-menu k-os-notify-panel" role="dialog" aria-label="Notifications">
          <div className="k-os-notify-head">
            <span>Notifications</span>
            {items.some((n) => n.tone !== "progress") ? (
              <button type="button" className="k-os-notify-clear" onClick={clearNotifications}>
                Clear finished
              </button>
            ) : null}
          </div>
          {items.length === 0 ? (
            <p className="k-os-notify-empty">Nothing yet. Uploads, workstation prep, agent runs and your cases report here.</p>
          ) : (
            <ul className="k-os-notify-list">
              {items.map((n) => (
                <li key={n.id} className={`k-os-notify-item k-os-notify-item--${n.tone}`}>
                  <span className="k-os-notify-glyph" aria-hidden="true">{GLYPH[n.tone]}</span>
                  <div className="k-os-notify-body">
                    <div className="k-os-notify-meta">
                      {SOURCE_LABEL[n.source]} · {timeOf(n.updatedAt)}
                    </div>
                    <div className="k-os-notify-title">{n.title}</div>
                    {n.detail ? <div className="k-os-notify-detail">{n.detail}</div> : null}
                    {n.progress && n.tone === "progress" ? (
                      <div
                        className="k-os-notify-bar"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={n.progress.total}
                        aria-valuenow={n.progress.done}
                      >
                        <i
                          style={{
                            width: `${Math.min(100, (n.progress.done / Math.max(1, n.progress.total)) * 100)}%`
                          }}
                        />
                      </div>
                    ) : null}
                    {n.href ? (
                      <Link href={n.href} className="k-os-notify-open" onClick={() => setOpen(false)}>
                        Open
                      </Link>
                    ) : null}
                  </div>
                  {n.tone !== "progress" ? (
                    <button
                      type="button"
                      className="k-os-notify-dismiss"
                      aria-label={`Dismiss: ${n.title}`}
                      onClick={() => dismissNotification(n.id)}
                    >
                      ×
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
