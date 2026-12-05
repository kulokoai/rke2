"use client";

import { termedLabel } from "@/lib/chrome/navConfig";
import { useTerms } from "@/lib/terms";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, Home, Menu, Plus, ShieldCheck } from "lucide-react";
import { DOCK_ICONS, type OsDockExtra } from "@/components/chrome/OsDock";
import { itemIsActive, visibleSidebarSections, type OsDockItem } from "@/lib/chrome/navConfig";
import { useApplianceProfile } from "@/lib/applianceProfile";

type SidebarChromeProps = {
  children: ReactNode;
  pathname: string;
  hasPerm: (slug: string) => boolean;
  /** New search: a BUTTON, so the shell can ask the navigation guard first. */
  extraAction?: OsDockExtra;
  /** The caller's search history (SidebarHistory), when they keep one. */
  history?: ReactNode;
  /** Status light + notifications + account menu, at the end of the top bar. */
  account?: ReactNode;
};

/** The workspace apps shown under Tools, in this order. Home, Chat and History
 *  are the search screen and the history list themselves; Faces is a results
 *  tab; Appliance is the status light and an Admin entry. */
// WP-AC5b: My cases sits beside Documents (every session; see navConfig).
const TOOL_IDS = ["documents", "cases", "inventory", "prompts", "data", "agents", "workflows"];
const COLLAPSE_KEY = "kuloko.sidebarHidden";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

/** UI review (2026-11-05): on a phone-width window the sidebar is a drawer
 *  over the page (kuloko-sidebar-chrome.css). Left open, it took 240 of 390
 *  pixels and squeezed every screen into a one-word-wide column. So on a
 *  narrow window it starts hidden on every page and the choice is not saved
 *  (the saved desktop preference is left alone). */
const NARROW_QUERY = "(max-width: 640px)";
function isNarrow(): boolean {
  try {
    return typeof window.matchMedia === "function" && window.matchMedia(NARROW_QUERY).matches;
  } catch {
    return false;
  }
}

/**
 * WP-S1 — the app shell (wireframe addendum rev 2, "F + G"): a light top bar
 * and a sidebar that is the search's history plus the tools. In the admin area
 * the sidebar becomes the admin menu, with a way back to search.
 *
 * ONE NAV SOURCE. Every entry still comes from navConfig through the same
 * `itemIsVisible` predicate, so who-sees-what cannot drift. A heading renders
 * only when the caller holds something under it (UX6-eta): an account with no
 * admin slug never sees "Admin".
 *
 * This component owns layout only. The navigation guard, the admin-floor
 * banner, notifications and the history data stay with AppSidebarShell.
 */
export function SidebarChrome({
  children,
  pathname,
  hasPerm,
  extraAction,
  history,
  account
}: SidebarChromeProps) {
  // WP-AC5F-1: features (e.g. restricted cases off) hide nav entries; the
  // profile loads after first paint, so it is a memo dependency.
  const profile = useApplianceProfile();
  const w = useTerms();
  const sections = useMemo(() => visibleSidebarSections(hasPerm), [hasPerm, profile]);
  const path = pathname.replace(/\/+$/, "") || "/";
  const items = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const adminItems = useMemo(
    () => sections.find((s) => s.id === "admin")?.items ?? [],
    [sections]
  );
  const appliance = items.find((i) => i.id === "appliance");
  const tools = TOOL_IDS.map((id) => items.find((i) => i.id === id)).filter(
    (i): i is OsDockItem => Boolean(i)
  );
  const isAdminRoute = path.startsWith("/admin/");
  // WP-AC5b: the custodian's screen lives at /custodian, not under /admin/,
  // but is an admin-menu entry; keep the admin menu open there.
  const adminMode =
    adminItems.length > 0 && (isAdminRoute || path === "/appliance" || path === "/custodian");
  const canSearch = hasPerm("query.run");

  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => setCollapsed(isNarrow() ? true : readCollapsed()), []);
  function toggle() {
    setCollapsed((was) => {
      const next = !was;
      if (isNarrow()) return next;
      try {
        window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
      } catch {
        // No storage: the choice lasts for this page only.
      }
      return next;
    });
  }

  function navLink(item: OsDockItem) {
    const Icon = DOCK_ICONS[item.id] ?? Home;
    const active = itemIsActive(item, pathname);
    return (
      <Link
        key={item.id}
        href={item.href}
        className={active ? "k-side-item is-active" : "k-side-item"}
        aria-current={active ? "page" : undefined}
      >
        <Icon size={16} aria-hidden="true" className="k-side-icon" />
        {termedLabel(item, w, true)}
      </Link>
    );
  }

  return (
    <div className="k-side-shell">
      <header className="k-side-top">
        <button
          type="button"
          className="k-side-toggle"
          aria-label={collapsed ? "Show sidebar" : "Hide sidebar"}
          aria-expanded={!collapsed}
          onClick={toggle}
        >
          <Menu size={20} aria-hidden="true" />
        </button>
        <Link href="/" className="k-side-brand" aria-label="Kuloko, start a new search">
          KULOKO
          {profile?.organisation_name ? (
            <span className="k-side-org">{profile.organisation_name}</span>
          ) : null}
        </Link>
        <div className="k-side-top-spacer" />
        <div className="k-side-top-end">{account}</div>
      </header>
      <div className="k-side-body">
        {collapsed ? null : (
          <nav className="k-side-nav" aria-label="Main">
            {adminMode ? (
              <>
                <Link href="/" className="k-side-item k-side-back">
                  <ArrowLeft size={16} aria-hidden="true" />
                  Back to search
                </Link>
                <div className="k-side-heading">Admin</div>
                {adminItems.map(navLink)}
                {appliance ? navLink(appliance) : null}
              </>
            ) : (
              <>
                {extraAction && canSearch ? (
                  <button type="button" className="k-side-new" onClick={extraAction.onClick}>
                    <Plus size={16} aria-hidden="true" />
                    {extraAction.label}
                  </button>
                ) : null}
                {history}
                {tools.length > 0 || adminItems.length > 0 ? (
                  <div className="k-side-tools">
                    {tools.length > 0 ? <div className="k-side-heading">Tools</div> : null}
                    {tools.map(navLink)}
                    {adminItems.length > 0 ? (
                      <Link href={adminItems[0].href} className="k-side-item" aria-label="Admin">
                        <ShieldCheck size={16} aria-hidden="true" className="k-side-icon" />
                        <span>
                          Admin
                          <span className="k-side-item-sub">Users, roles, models, audit</span>
                        </span>
                        <ChevronRight size={14} aria-hidden="true" className="k-side-chevron" />
                      </Link>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </nav>
        )}
        <div className={isAdminRoute ? "k-side-stage k-side-stage--records" : "k-side-stage"}>
          {children}
        </div>
      </div>
    </div>
  );
}
