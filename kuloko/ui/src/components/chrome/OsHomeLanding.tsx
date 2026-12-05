"use client";

import { termedLabel } from "@/lib/chrome/navConfig";
import { useTerms } from "@/lib/terms";
import { FormEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth, useSession } from "@/components/providers/AuthSessionProvider";
import { listConversations } from "@/lib/api/conversationClient";
import {
  formatRecentWhen,
  greetingForHour,
  LANDING_DRAFT_KEY,
  LANDING_RECENT_LIMIT
} from "@/lib/chrome/landing";
import { formatIdentity } from "@/lib/identity";
import { visibleSidebarSections } from "@/lib/chrome/navConfig";
import { useApplianceProfile } from "@/lib/applianceProfile";
import { DOCK_ICONS } from "@/components/chrome/OsDock";
import { COMPOSER_KEY_HINT, handleComposerKeyDown } from "@/lib/chat/composerKeys";

type RecentChat = { id: string; title: string; updatedAt: string };

/** SYS-20: one line per app, saying what it is for. */
const APP_PURPOSE: Record<string, string> = {
  prompts: "Saved prompts to reuse when asking questions.",
  documents: "Upload documents and see what the appliance holds.",
  data: "Ask questions or run SQL against connected databases.",
  appliance: "How the appliance is doing.",
  agents: "Run research agents that answer in depth.",
  workflows: "Build multi-step workflows from agents.",
  users: "Create and manage accounts.",
  groups: "Roles decide what people can do and see.",
  compartments: "Create and manage topics, listed or unlisted.",
  cases: "Restricted cases you are a member of.",
  casetypes: "The kinds of restricted case your organisation uses.",
  custodian: "Every restricted case's code, owner and members.",
  organisation: "Your organisation's name, kind and features.",
  models: "The models people can choose, and appliance policies.",
  connections: "Postgres databases the appliance can query or ingest.",
  audit: "The record of every sign-in, change and refusal."
};

export function OsHomeLanding({ now }: { now?: Date }) {
  const router = useRouter();
  const { data: session } = useSession();
  const { hasPerm, me } = useAuth();
  const profile = useApplianceProfile();
  const w = useTerms();
  const canQuery = hasPerm("query.run");
  const [draft, setDraft] = useState("");
  const [recents, setRecents] = useState<RecentChat[] | null>(null);
  const [recentsFailed, setRecentsFailed] = useState(false);
  const clock = now ?? new Date();
  const greeting = greetingForHour(clock.getHours());
  const identity = formatIdentity(me?.display_name, session?.user?.username || me?.username);

  useEffect(() => {
    let cancelled = false;
    listConversations()
      .then((rows) => {
        if (cancelled) return;
        const sorted = [...rows].sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        );
        setRecents(
          sorted.slice(0, LANDING_RECENT_LIMIT).map((row) => ({
            id: row.id,
            title: row.title,
            updatedAt: row.updatedAt
          }))
        );
      })
      .catch(() => {
        if (!cancelled) setRecentsFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const apps = useMemo(
    () =>
      visibleSidebarSections(hasPerm)
        .flatMap((section) => section.items)
        .filter((item) => item.id !== "home" && item.id !== "chat"),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- profile toggles feature-gated apps
    [hasPerm, profile]
  );

  const headline = useMemo(() => {
    if (identity && identity !== "—") return `${greeting}, ${identity}`;
    return greeting;
  }, [greeting, identity]);

  function onAsk(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canQuery) return;
    const text = draft.trim();
    if (!text) return;
    try {
      // /chat picks this up, starts a NEW conversation and sends it at once —
      // the question was asked here; the user should not have to ask twice.
      sessionStorage.setItem(LANDING_DRAFT_KEY, text);
    } catch {
      // Private mode / blocked storage: /chat opens with an empty composer.
    }
    router.push("/chat");
  }

  return (
    <div className="k-os-landing">
      <div className="k-os-landing-sky" aria-hidden="true" />
      <div className="k-os-landing-body">
        <h1 className="k-os-landing-hello">{headline}</h1>
        {canQuery ? (
          <form className="k-os-landing-ask" onSubmit={onAsk}>
            <label className="k-os-landing-ask-label">
              <span className="k-os-chat-bar-label">Ask the knowledge base</span>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) =>
                  handleComposerKeyDown(
                    event,
                    () => event.currentTarget.form?.requestSubmit(),
                    setDraft
                  )
                }
                placeholder="Ask anything to begin a conversation"
                rows={2}
                autoFocus
              />
            </label>
            <div className="k-os-landing-ask-foot">
              <span className="k-composer-hint">{COMPOSER_KEY_HINT}</span>
              <button type="submit" disabled={!draft.trim()}>Ask</button>
            </div>
          </form>
        ) : null}

        {/* SYS-20: an account that can't chat still lands somewhere useful —
            the apps it holds, each with what it is for. Built from the same
            nav table and predicate as the sidebar, so it lists only what
            this account can open. */}
        {!canQuery && apps.length > 0 ? (
          <section aria-labelledby="gap-sys-apps-heading">
            <h2 className="gap-sys-home-heading" id="gap-sys-apps-heading">Your apps</h2>
            <ul className="gap-sys-apps">
              {apps.map((item) => {
                const Icon = DOCK_ICONS[item.id];
                return (
                  <li key={item.id}>
                    <Link href={item.href} className="gap-sys-app">
                      {Icon ? <Icon size={18} aria-hidden="true" /> : null}
                      <span className="gap-sys-app__text">
                        <span className="gap-sys-app__name">{termedLabel(item, w, true)}</span>
                        <span className="gap-sys-app__purpose">{APP_PURPOSE[item.id]}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section className="k-os-landing-recents" aria-labelledby="gap-sys-recents-heading">
          <h2 className="gap-sys-home-heading" id="gap-sys-recents-heading">Recent chats</h2>
          {recentsFailed ? (
            <p className="k-os-landing-note" role="status">
              Could not load recent chats. They are omitted rather than estimated.
            </p>
          ) : recents === null ? (
            <p className="k-os-landing-note">Loading recent chats…</p>
          ) : recents.length === 0 ? (
            <p className="k-os-landing-note">No recent chats.</p>
          ) : (
            <ul className="k-os-landing-grid">
              {recents.map((chat) => (
                <li key={chat.id}>
                  <Link href={`/chat?conversationId=${chat.id}`} className="k-os-landing-card">
                    <span className="k-os-landing-card-title">{chat.title}</span>
                    <span className="k-os-landing-card-when">
                      {formatRecentWhen(chat.updatedAt, clock)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {/* UI-05: the whole history, from Home — not only from inside a chat. */}
          {recents && recents.length > 0 ? (
            <p className="k-os-landing-note">
              <Link href="/chat?history=1">All chats →</Link>
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}
