/**
 * OS-shell navigation config.
 *
 * Mirrors AppSidebar NAV_TIERS / permission families:
 *   Chat    = Workspace  (query.*, prompt.*, source.*)
 *   Agents  = Operations (agent.*)
 *   Admin   = System     (*.manage, audit.view)
 *
 * Empty `slugs` = every authenticated session. An item is hidden unless the
 * caller holds ANY listed slug — same rule as the sidebar, not a second
 * predicate. Appliance is live at `/appliance` (Phase 2); Home is `/`.
 */

import { featureOn, type ApplianceFeature } from "@/lib/applianceProfile";

export type OsSegmentId = "chat" | "agents" | "admin";

export type OsDockItem = {
  id: string;
  href: string;
  label: string;
  segment: OsSegmentId;
  /** Any ONE grants the icon. Empty = every authenticated session. */
  slugs: string[];
  /** Default true. False = configured but not live-wired. */
  available?: boolean;
  /** WP-UX8: the sidebar has room for the wireframe's full name. Falls back
   *  to `label`; the dock keeps the short one. */
  sidebarLabel?: string;
  /** WP-AC5F-1: hidden while this appliance feature is switched off
   *  (Admin → Organisation). Display only; the appliance enforces. */
  feature?: ApplianceFeature;
};

export const OS_SEGMENTS: Array<{ id: OsSegmentId; label: string }> = [
  { id: "chat", label: "Chat" },
  { id: "agents", label: "Agents" },
  { id: "admin", label: "Admin" }
];

/**
 * WP-UX8: the sidebar's section headings — one per segment, same order, same
 * slug families. A heading renders only when its section has a visible item,
 * so a user is never shown a heading they cannot act under (UX6-eta).
 */
export const SIDEBAR_HEADINGS: Record<OsSegmentId, string> = {
  chat: "Workspace",
  agents: "Operations",
  admin: "Admin"
};

export const OS_DOCK_ITEMS: OsDockItem[] = [
  { id: "home", href: "/", label: "Home", segment: "chat", slugs: [] },
  { id: "chat", href: "/chat", label: "Chat", segment: "chat", slugs: ["query.run"] },
  // UI-05: History was reachable only from inside an open chat. Gated on the
  // slug that keeps history at all — without it chats aren't saved (CHT-02).
  {
    id: "history",
    href: "/chat?history=1",
    label: "History",
    sidebarLabel: "Chat history",
    segment: "chat",
    slugs: ["query.history.view"]
  },
  {
    id: "prompts",
    href: "/prompts",
    label: "Prompts",
    segment: "chat",
    slugs: ["prompt.use", "prompt.create.personal"]
  },
  {
    id: "documents",
    href: "/documents",
    label: "Documents",
    segment: "chat",
    slugs: ["source.view", "source.upload"]
  },
  // WP-AC5b: every session — anyone may be made a member of a restricted
  // case. The screen lists only the caller's own cases; it is the same empty
  // screen whether or not any case exists (D4).
  { id: "cases", href: "/cases", label: "My cases", segment: "chat", slugs: [], feature: "restricted_cases" },
  {
    id: "inventory",
    href: "/inventory",
    label: "Inventory",
    segment: "chat",
    slugs: ["source.upload"]
  },
  {
    id: "data",
    href: "/data",
    label: "Data",
    sidebarLabel: "Data",
    segment: "chat",
    slugs: ["query.run"]
  },
  { id: "appliance", href: "/appliance", label: "Appliance", segment: "chat", slugs: [] },
  {
    id: "agents",
    href: "/agents",
    label: "Agent Studio",
    segment: "agents",
    slugs: ["agent.run", "agent.create"]
  },
  {
    id: "workflows",
    href: "/workflows",
    label: "Workflows",
    sidebarLabel: "Workflow Builder",
    segment: "agents",
    slugs: ["agent.create"]
  },
  { id: "users", href: "/admin/users", label: "Users", segment: "admin", slugs: ["users.manage"] },
  {
    id: "groups",
    href: "/admin/groups",
    label: "Roles",
    sidebarLabel: "Roles & permissions",
    segment: "admin",
    slugs: ["groups.manage"]
  },
  {
    id: "compartments",
    href: "/admin/compartments",
    // WP-AC4b (Q-9) then the terminology ruling (2026-11-06): the screen
    // says Topics; the route keeps its name.
    label: "Topics",
    segment: "admin",
    slugs: ["compartments.manage"]
  },
  {
    id: "casetypes",
    href: "/admin/case-types",
    label: "Case types",
    segment: "admin",
    slugs: ["groups.manage"],
    feature: "restricted_cases"
  },
  {
    // WP-AC5b (Q-5): the custodian's screen — handles, never names.
    id: "custodian",
    href: "/custodian",
    label: "Custodian",
    sidebarLabel: "Restricted cases",
    segment: "admin",
    slugs: ["cases.custodian"],
    feature: "restricted_cases"
  },
  {
    id: "models",
    href: "/admin/models",
    label: "Models",
    // SYS-13: the appliance policies live on this screen, so a holder of
    // policies.manage alone can navigate to them (the screen then shows
    // only the policies). The sidebar name says both.
    sidebarLabel: "Models & Policies",
    segment: "admin",
    slugs: ["models.manage", "policies.manage"]
  },
  {
    id: "connections",
    href: "/admin/connections",
    label: "Connections",
    segment: "admin",
    slugs: ["structured.manage"]
  },
  {
    id: "audit",
    href: "/admin/audit",
    label: "Audit",
    sidebarLabel: "Audit Log",
    segment: "admin",
    slugs: ["audit.view"]
  },
  {
    // WP-AC5F-1: the organisation profile (name, industry, features). Gated
    // on policies.manage, an Administrators-only slug, as the API is.
    id: "organisation",
    href: "/admin/organisation",
    label: "Organisation",
    segment: "admin",
    slugs: ["policies.manage"]
  }
];

export function itemIsVisible(item: OsDockItem, hasPerm: (slug: string) => boolean): boolean {
  if (item.available === false) return false;
  if (item.feature && !featureOn(item.feature)) return false;
  if (item.slugs.length === 0) return true;
  return item.slugs.some((slug) => hasPerm(slug));
}

export function visibleDockItems(
  segment: OsSegmentId,
  hasPerm: (slug: string) => boolean
): OsDockItem[] {
  return OS_DOCK_ITEMS.filter((item) => item.segment === segment && itemIsVisible(item, hasPerm));
}

export function visibleSegments(hasPerm: (slug: string) => boolean): OsSegmentId[] {
  return OS_SEGMENTS.map((segment) => segment.id).filter(
    (id) => visibleDockItems(id, hasPerm).length > 0
  );
}

export function firstDockHref(
  segment: OsSegmentId,
  hasPerm: (slug: string) => boolean
): string | null {
  return visibleDockItems(segment, hasPerm)[0]?.href ?? null;
}

/** WP-UX8: the sidebar — every visible segment with its visible items. */
export function visibleSidebarSections(
  hasPerm: (slug: string) => boolean
): Array<{ id: OsSegmentId; heading: string; items: OsDockItem[] }> {
  return visibleSegments(hasPerm).map((id) => ({
    id,
    heading: SIDEBAR_HEADINGS[id],
    items: visibleDockItems(id, hasPerm)
  }));
}

/** Exact match for "/", prefix match for the rest. */
export function itemIsActive(item: OsDockItem, pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (item.href === "/") return path === "/";
  return path === item.href || path.startsWith(`${item.href}/`);
}

export function segmentForPath(pathname: string): OsSegmentId {
  const path = pathname.replace(/\/+$/, "") || "/";
  const hit = OS_DOCK_ITEMS.find((item) => {
    if (item.available === false) return false;
    if (item.href === "/") return path === "/";
    return path === item.href || path.startsWith(`${item.href}/`);
  });
  return hit?.segment ?? "chat";
}

/**
 * WP-AC5F-2: the case entries in this appliance's words (police = today's
 * labels). `sidebar` picks the sidebar wording where it differs.
 */
export function termedLabel(
  item: { id?: string; href?: string; label: string; sidebarLabel?: string },
  w: import("@/lib/terms").Terms,
  sidebar = false
): string {
  const key = item.id ?? item.href;
  if (key === "cases" || key === "/cases") return w.myCases;
  if (key === "casetypes" || key === "/admin/case-types") return w.caseTypes;
  if (key === "custodian" || key === "/custodian") {
    return sidebar ? w.rcases[0].toUpperCase() + w.rcases.slice(1) : w.custodian;
  }
  return sidebar ? item.sidebarLabel ?? item.label : item.label;
}
