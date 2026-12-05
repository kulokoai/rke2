"use client";

import { termedLabel } from "@/lib/chrome/navConfig";
import { useTerms } from "@/lib/terms";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { formatIdentity } from "@/lib/identity";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import { postLogout } from "@/lib/api/controlPlane";
import { type AppRole } from "@/lib/auth/roles";
import { AboutModal } from "@/components/about/AboutModal";
import { formatVersion } from "@/lib/version";
import {
  groupConversationsByTimeframe,
  type ConversationListItem
} from "@/lib/chat/conversationGroups";

export type SidebarConversation = ConversationListItem;

/**
 * WP-UX6-eta — the navigation, regrouped into three tiers.
 *
 * It grew one item per work package, so a daily tool and a quarterly
 * compliance surface sat at identical weight in a flat list of ten. The tiers
 * are not decoration: they MIRROR THE PERMISSION MODEL (see
 * docs/Kuloko_Information_Architecture.md section 5). Each tier maps to a slug
 * family, and A TIER RENDERS ONLY WHEN THE USER HOLDS A SLUG INSIDE IT — so a
 * user is never shown a heading they cannot act under. Same discipline as
 * UX5-gamma's banner being gated on groups.manage.
 *
 *   WORKSPACE   query.* prompt.* source.*   what you use
 *   OPERATIONS  agent.*                     what you build
 *   SYSTEM      *.manage, audit.view        what you administer
 *
 * CONTENT DOES NOT MOVE IN THIS WP. Every renamed item routes exactly where it
 * routed before. Compartments stays its own screen; Groups & Permissions is
 * NOT renamed to "Groups & Access" because it does not hold compartments yet —
 * that migrates in WP-UX6.1, and renaming ahead of the content would promise a
 * screen that is not there.
 *
 * NO ITEM WITHOUT A ROUTE. `policies.manage` is a seeded slug with no screen
 * behind it, so it is deliberately ABSENT rather than listed and dead — a nav
 * item for an unbuilt screen is its own kind of lie. It lands in WP-UX7.
 */
type NavItem = {
  href: string;
  label: string;
  icon: string;
  /** Any ONE of these grants the item. Empty = every authenticated session. */
  slugs: string[];
};

const NAV_TIERS: Array<{ id: string; heading: string; items: NavItem[] }> = [
  {
    id: "workspace",
    heading: "Workspace",
    items: [
      { href: "/", label: "Appliance", icon: "\u25c9", slugs: [] },
      { href: "/chat", label: "Chat", icon: "\ud83d\udcac", slugs: ["query.run"] },
      {
        href: "/prompts",
        label: "Prompts",
        icon: "\ud83d\udcda",
        slugs: ["prompt.use", "prompt.create.personal"]
      },
      {
        href: "/documents",
        label: "Documents",
        icon: "\ud83d\udcc1",
        slugs: ["source.view", "source.upload"]
      },
      {
        href: "/inventory",
        label: "Inventory",
        icon: "\ud83d\udcc2",
        slugs: ["source.upload"]
      },
      {
        href: "/data",
        label: "Data",
        icon: "\ud83d\udcca",
        slugs: ["query.run"]
      },
      { href: "/cases", label: "My cases", icon: "\ud83d\udcbc", slugs: [] }
    ]
  },
  {
    id: "operations",
    heading: "Operations",
    items: [
      {
        href: "/agents",
        label: "Agent Studio",
        icon: "\ud83e\udd16",
        slugs: ["agent.run", "agent.create"]
      },
      {
        href: "/workflows",
        label: "Workflow Builder",
        icon: "\ud83e\udde9",
        slugs: ["agent.create"]
      }
    ]
  },
  {
    id: "system",
    heading: "System",
    items: [
      { href: "/admin/users", label: "Users", icon: "\ud83d\udc65", slugs: ["users.manage"] },
      {
        href: "/admin/groups",
        label: "Roles & permissions",
        icon: "\ud83d\udd10",
        slugs: ["groups.manage"]
      },
      {
        href: "/admin/compartments",
        label: "Topics",
        icon: "\ud83d\uddc2",
        slugs: ["compartments.manage"]
      },
      { href: "/admin/case-types", label: "Case types", icon: "\ud83d\uddc3", slugs: ["groups.manage"] },
      { href: "/custodian", label: "Restricted cases", icon: "\ud83d\udd11", slugs: ["cases.custodian"] },
      { href: "/admin/models", label: "Models", icon: "\ud83e\udde0", slugs: ["models.manage"] },
      {
        href: "/admin/connections",
        label: "Connections",
        icon: "\ud83d\udd0c",
        slugs: ["structured.manage"]
      },
      { href: "/admin/audit", label: "Audit Log", icon: "\ud83d\udccb", slugs: ["audit.view"] }
    ]
  }
];

type AppSidebarProps = {
  pathname: string;
  currentUsername?: string;
  currentRole?: AppRole;
  conversations: SidebarConversation[];
  loadingChats: boolean;
  historyError: string | null;
  activeConversationId?: string | null;
  onCreateNewChat: () => Promise<void> | void;
  onRenameConversation: (conversationId: string, title: string) => Promise<void> | void;
  getConversationHref: (conversationId: string) => string;
  onSelectConversation?: (conversationId: string) => void;
};

export function AppSidebar({
  pathname,
  currentUsername,
  currentRole,
  conversations,
  loadingChats,
  historyError,
  activeConversationId,
  onCreateNewChat,
  onRenameConversation,
  getConversationHref,
  onSelectConversation
}: AppSidebarProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [collapsedFrames, setCollapsedFrames] = useState<Record<string, boolean>>({});
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  // WP6: nav items are gated by permission slugs from /api/auth/me — an item
  // is hidden when its slug is absent from the user's effective set.
  const { hasPerm, me } = useAuth();
  const w = useTerms();
  const groupedConversations = groupConversationsByTimeframe(conversations);
  const roleLabel = hasPerm("users.manage") ? "Administrator" : "Member";

  async function signOutViaControlPlane() {
    try {
      await postLogout();
    } catch {
      // Session may already be gone; the redirect below is what matters.
    }
    window.location.assign("/login");
  }

  async function persistRename(conversationId: string, title: string) {
    const cleanTitle = title.trim();
    setRenameTargetId(null);
    if (!cleanTitle) return;
    await onRenameConversation(conversationId, cleanTitle);
  }

  return (
    <aside className={`leftRail ${sidebarCollapsed ? "collapsed" : ""}`}>
      <div className="leftRailTop">
        <button
          type="button"
          className="railIconButton"
          onClick={() => setSidebarCollapsed((prev) => !prev)}
        >
          {sidebarCollapsed ? "»" : "«"}
        </button>
        {!sidebarCollapsed ? (
          <Image
            src="/kuloko-logo.png"
            alt="Kuloko"
            width={232}
            height={130}
            className="railBrandLogo"
            priority
            unoptimized
          />
        ) : null}
      </div>

      <button type="button" className="newChatButton" onClick={() => onCreateNewChat()}>
        {sidebarCollapsed ? "+" : "+ New chat"}
      </button>

      {!sidebarCollapsed ? (
        <div className="railSections">
          <div className="sectionHeading">Chats</div>
          <div className="historyScroller">
            {loadingChats ? <p className="mutedText smallText">Loading chats...</p> : null}
            {!loadingChats && groupedConversations.length === 0 ? (
              <p className="mutedText smallText">No chats yet.</p>
            ) : null}
            {historyError ? <p className="errorText">{historyError}</p> : null}
            {groupedConversations.map((group) => {
              const collapsed = collapsedFrames[group.key] ?? false;
              return (
                <section key={group.key} className="timeframeGroup">
                  <button
                    type="button"
                    className="timeframeHeader"
                    onClick={() =>
                      setCollapsedFrames((prev) => ({
                        ...prev,
                        [group.key]: !collapsed
                      }))
                    }
                  >
                    <span>{group.label}</span>
                    <span className="timeframeArrow">{collapsed ? "▸" : "▾"}</span>
                  </button>
                  {!collapsed ? (
                    <div className="timeframeList">
                      {group.items.map((chat) => (
                        <div
                          key={chat.id}
                          className={`historyItem ${chat.id === activeConversationId ? "active" : ""}`}
                        >
                          {onSelectConversation ? (
                            <button
                              type="button"
                              className="historyItemLabel"
                              onClick={() => onSelectConversation(chat.id)}
                            >
                              {chat.title}
                            </button>
                          ) : (
                            <Link href={getConversationHref(chat.id)} className="historyItemLabel">
                              {chat.title}
                            </Link>
                          )}

                          <button
                            type="button"
                            className="historyRename"
                            onClick={() => {
                              setRenameTargetId(chat.id);
                              setRenameValue(chat.title);
                            }}
                            title="Rename chat"
                          >
                            ✎
                          </button>
                          {renameTargetId === chat.id ? (
                            <form
                              className="renameForm"
                              onSubmit={(event) => {
                                event.preventDefault();
                                persistRename(chat.id, renameValue);
                              }}
                            >
                              <input
                                autoFocus
                                value={renameValue}
                                onChange={(event) => setRenameValue(event.target.value)}
                                onBlur={() => persistRename(chat.id, renameValue)}
                              />
                            </form>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="railProfile">
        {/* WP-UX6-eta: three capability-gated tiers, replacing a flat list of
            ten independent hasPerm() ternaries. `visible` is computed per
            tier and the HEADING renders only when the tier has at least one
            item — so Alba (query/upload only) sees Workspace alone, and never
            an empty "System" heading telling her a tier exists. */}
        {NAV_TIERS.map((tier) => {
          const visible = tier.items.filter(
            (item) => item.slugs.length === 0 || item.slugs.some((slug) => hasPerm(slug))
          );
          if (visible.length === 0) return null;
          return (
            <div className="navTier" key={tier.id} data-tier={tier.id}>
              {!sidebarCollapsed ? (
                <div className="navTierHeading">{tier.heading}</div>
              ) : null}
              {visible.map((item) => {
                // Exact match for "/" so the dashboard is not marked active on
                // every route; prefix match for the rest.
                const active =
                  item.href === "/"
                    ? pathname === "/"
                    : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`appNavButton ${active ? "active" : ""}`}
                    title={sidebarCollapsed ? termedLabel(item, w) : undefined}
                  >
                    {sidebarCollapsed ? item.icon : termedLabel(item, w)}
                  </Link>
                );
              })}
            </div>
          );
        })}
        <button
          type="button"
          className="profileButton"
          onClick={() => setProfileMenuOpen((prev) => !prev)}
        >
          {sidebarCollapsed ? "⚙" : `${formatIdentity(me?.display_name, currentUsername) === "—" ? "Account" : formatIdentity(me?.display_name, currentUsername)} · ${roleLabel} ▾`}
        </button>
        {profileMenuOpen ? (
          <div className="profileMenu">
            <Link href="/profile">Profile & Security</Link>
            <button
              type="button"
              onClick={() => {
                setProfileMenuOpen(false);
                setAboutOpen(true);
              }}
            >
              About <span className="profileMenuMeta">{formatVersion()}</span>
            </button>
            <button type="button" onClick={() => signOutViaControlPlane()}>
              Sign out
            </button>
          </div>
        ) : null}
      </div>

      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </aside>
  );
}
