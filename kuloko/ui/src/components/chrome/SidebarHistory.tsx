"use client";

/**
 * WP-S1 — the search history, always in the sidebar (no History tab or
 * button). Mounted only for callers who keep history (query.history.view);
 * without it chats are not saved (CHT-02) and there is nothing to list.
 *
 * It loads the caller's own conversations once, then stays current from the
 * chat screen's events (lib/chat/conversationEvents) instead of polling.
 *
 * Searching: a conversation's title is only its FIRST question, so a title
 * filter alone misses every follow-up. Typing therefore shows the title
 * matches at once and, after a short pause, asks the server, which searches
 * every message in the caller's own conversations (CHT-13). Enter asks at
 * once. "All searches" opens the full manager (rename, archive, delete).
 */

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Search } from "lucide-react";

import { listConversations } from "@/lib/api/conversationClient";
import { onConversationEvent } from "@/lib/chat/conversationEvents";
import {
  groupConversationsByTimeframe,
  type ConversationListItem
} from "@/lib/chat/conversationGroups";
import { formatRecentWhen } from "@/lib/chrome/landing";

/** The sidebar is a quick list; "All searches" holds the rest. */
const SIDEBAR_LIMIT = 40;
/** Pause after typing before asking the server (one request per pause). */
export const HISTORY_SEARCH_DELAY_MS = 300;

function byRecent(a: ConversationListItem, b: ConversationListItem) {
  return b.updatedAt.localeCompare(a.updatedAt);
}

function toItem(c: { id: string; title: string; updatedAt: string; messageCount?: number }): ConversationListItem {
  return {
    id: c.id,
    title: c.title,
    updatedAt: c.updatedAt,
    ...(typeof c.messageCount === "number" ? { messageCount: c.messageCount } : {})
  };
}

export function SidebarHistory({ activeId, now }: { activeId?: string | null; now?: Date }) {
  const [items, setItems] = useState<ConversationListItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState("");
  const [serverResults, setServerResults] = useState<ConversationListItem[] | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listConversations()
      .then((list) => {
        if (!cancelled) setItems(list.map(toItem).sort(byRecent));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () =>
      onConversationEvent((event) => {
        setItems((prev) => {
          const list = prev ?? [];
          if (event.type === "remove") return list.filter((c) => c.id !== event.id);
          const rest = list.filter((c) => c.id !== event.item.id);
          return [event.item, ...rest].sort(byRecent);
        });
      }),
    []
  );

  const needle = filter.trim().toLowerCase();
  // Only the latest request may land: an earlier, slower answer is dropped.
  const requestRef = useRef(0);

  async function runServerSearch(q: string) {
    const ticket = ++requestRef.current;
    setSearching(true);
    try {
      const found = await listConversations({ q });
      if (ticket === requestRef.current) setServerResults(found.map(toItem));
    } catch {
      // Keep the title matches already shown; the server search is a bonus.
      if (ticket === requestRef.current) setServerResults(null);
    } finally {
      if (ticket === requestRef.current) setSearching(false);
    }
  }

  useEffect(() => {
    // Any answer still on its way is for words no longer in the box: drop it
    // now, not only when the next request goes out.
    requestRef.current += 1;
    setServerResults(null);
    const q = filter.trim();
    if (!q) {
      setSearching(false);
      return;
    }
    const timer = window.setTimeout(() => void runServerSearch(q), HISTORY_SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [filter]);

  const visible = useMemo(() => {
    const list = items ?? [];
    if (!needle) return list.slice(0, SIDEBAR_LIMIT);
    // Title matches at once; the server's matches (inside the messages) join
    // them when they arrive, without duplicates, most recent first.
    const titleMatches = list.filter((c) => c.title.toLowerCase().includes(needle));
    const merged = new Map<string, ConversationListItem>();
    for (const c of [...titleMatches, ...(serverResults ?? [])]) merged.set(c.id, c);
    return [...merged.values()].sort(byRecent).slice(0, SIDEBAR_LIMIT);
  }, [items, needle, serverResults]);
  const groups = groupConversationsByTimeframe(visible, now);

  function searchNow(event: FormEvent) {
    event.preventDefault();
    const q = filter.trim();
    if (q) void runServerSearch(q);
  }

  return (
    <section className="k-side-history" aria-label="Your searches">
      <form role="search" className="k-side-history-search" onSubmit={searchNow}>
        <Search size={14} aria-hidden="true" />
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Search your history"
          aria-label="Search your history"
        />
      </form>
      {failed ? (
        <p className="k-side-history-note" role="status">
          Couldn&apos;t load your history.
        </p>
      ) : items === null ? (
        <p className="k-side-history-note">Loading…</p>
      ) : visible.length === 0 ? (
        <p className="k-side-history-note" role="status">
          {searching ? "Searching…" : needle ? "No searches match." : "No searches yet."}
        </p>
      ) : (
        groups.map((group) => (
          <div key={group.key}>
            <div className="k-side-heading">{group.label}</div>
            {group.items.map((chat) => {
              const active = chat.id === activeId;
              const when = formatRecentWhen(chat.updatedAt, now);
              return (
                <Link
                  key={chat.id}
                  href={`/chat?conversationId=${encodeURIComponent(chat.id)}`}
                  className={active ? "k-side-history-item is-active" : "k-side-history-item"}
                  aria-current={active ? "page" : undefined}
                >
                  <span className="k-side-history-title">{chat.title}</span>
                  {when ? <span className="k-side-history-meta">{when}</span> : null}
                </Link>
              );
            })}
          </div>
        ))
      )}
      {needle && searching && visible.length > 0 ? (
        <p className="k-side-history-note" role="status">
          Looking inside your searches…
        </p>
      ) : null}
      <Link href="/chat?history=1" className="k-side-history-all">
        All searches →
      </Link>
    </section>
  );
}
