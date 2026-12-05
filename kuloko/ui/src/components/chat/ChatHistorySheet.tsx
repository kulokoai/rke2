"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  CONVERSATION_LIST_LIMIT,
  groupConversationsByTimeframe,
  type ConversationListItem
} from "@/lib/chat/conversationGroups";
import { formatRecentWhen } from "@/lib/chrome/landing";

type ChatHistorySheetProps = {
  conversations: ConversationListItem[];
  activeId: string | null;
  loading: boolean;
  /** `item` is passed for a search result that may not be in the list. */
  onSelect: (id: string, item?: ConversationListItem) => void;
  onRename: (id: string, title: string) => void;
  /** CHT-13: the server returned a full page; older chats exist beyond it. */
  capped?: boolean;
  /** CHT-13: server search over the user's own titles and messages. */
  onSearch?: (q: string) => Promise<ConversationListItem[]>;
  /** UI-06: archive (true) or restore (false). Rejects on failure. */
  onArchive?: (id: string, archived: boolean, item?: ConversationListItem) => Promise<void>;
  /** UI-06: remove from the user's history. Rejects on failure. */
  onDelete?: (id: string) => Promise<void>;
  /** UI-06: the archived chats, listed on request. */
  onLoadArchived?: () => Promise<ConversationListItem[]>;
  /** UI-05: a change to this value opens the sheet (the sidebar's link). */
  openRequest?: string | null;
  /** WP-S1: false where the sidebar already lists the history; the sheet
   *  then opens only from its "All searches" link (openRequest). */
  showTrigger?: boolean;
  now?: Date;
};

// UI-05: the sheet is wider than it was (320px) and can be dragged wider.
const WIDTH_KEY = "kuloko.chatHistoryWidth";
const DEFAULT_WIDTH = 440;
const MIN_WIDTH = 320;

function storedWidth(): number {
  try {
    const value = Number(window.localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(value) && value >= MIN_WIDTH) return value;
  } catch {
    // No storage (private mode, tests): the default is fine.
  }
  return DEFAULT_WIDTH;
}

function maxWidth(): number {
  return typeof window === "undefined" ? 1200 : Math.max(MIN_WIDTH, Math.floor(window.innerWidth * 0.92));
}

function RowMeta({ chat, now }: { chat: ConversationListItem; now?: Date }) {
  const when = formatRecentWhen(chat.updatedAt, now);
  const count =
    typeof chat.messageCount === "number"
      ? `${chat.messageCount} message${chat.messageCount === 1 ? "" : "s"}`
      : "";
  const text = [when, count].filter(Boolean).join(" · ");
  return text ? <span className="gapChatHistoryMeta">{text}</span> : null;
}

export function ChatHistorySheet({
  conversations,
  activeId,
  loading,
  onSelect,
  onRename,
  capped,
  onSearch,
  onArchive,
  onDelete,
  onLoadArchived,
  openRequest,
  showTrigger = true,
  now
}: ChatHistorySheetProps) {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  // CHT-13: the title filter narrows as you type (client-side); "Search
  // messages too" asks the server, which also looks inside the messages.
  const [filter, setFilter] = useState("");
  const [serverResults, setServerResults] = useState<ConversationListItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  // UI-06: archive / delete / the archived list.
  const [view, setView] = useState<"history" | "archived">("history");
  const [archived, setArchived] = useState<ConversationListItem[] | null>(null);
  const [archivedFailed, setArchivedFailed] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; undo?: ConversationListItem } | null>(null);
  // UI-05: resizable width, remembered on this device.
  const [width, setWidth] = useState<number>(DEFAULT_WIDTH);
  const dragRef = useRef<{ pointerId: number } | null>(null);
  const needle = filter.trim().toLowerCase();
  const visible = needle
    ? conversations.filter((chat) => chat.title.toLowerCase().includes(needle))
    : conversations;
  const grouped = groupConversationsByTimeframe(visible, now);
  const active = conversations.find((chat) => chat.id === activeId) ?? null;

  useEffect(() => {
    setWidth(storedWidth());
  }, []);

  // UI-05: the sidebar's "Chat history" link lands here with ?history=…
  useEffect(() => {
    if (openRequest) setOpen(true);
  }, [openRequest]);

  async function runServerSearch() {
    if (!onSearch || !filter.trim()) return;
    setSearching(true);
    setSearchFailed(false);
    try {
      setServerResults(await onSearch(filter.trim()));
    } catch {
      setSearchFailed(true);
    } finally {
      setSearching(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        setRenameTargetId(null);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (!open) {
      setRenameTargetId(null);
      setConfirmDeleteId(null);
      setNotice(null);
      setView("history");
    }
  }, [open]);

  // A changed filter makes earlier server results stale.
  useEffect(() => {
    setServerResults(null);
    setSearchFailed(false);
  }, [filter]);

  function commitRename(conversationId: string) {
    const next = renameValue.trim();
    setRenameTargetId(null);
    const current = conversations.find((chat) => chat.id === conversationId);
    if (!next || !current || next === current.title) return;
    onRename(conversationId, next);
  }

  async function showArchived() {
    if (!onLoadArchived) return;
    setView("archived");
    setArchived(null);
    setArchivedFailed(false);
    setConfirmDeleteId(null);
    setNotice(null);
    try {
      setArchived(await onLoadArchived());
    } catch {
      setArchivedFailed(true);
    }
  }

  async function archive(chat: ConversationListItem, toArchive: boolean) {
    if (!onArchive) return;
    setBusyId(chat.id);
    setNotice(null);
    try {
      await onArchive(chat.id, toArchive, chat);
      if (toArchive) {
        setNotice({ text: `Archived “${chat.title}”.`, undo: chat });
      } else {
        setArchived((prev) => prev?.filter((c) => c.id !== chat.id) ?? prev);
        setNotice({ text: `Restored “${chat.title}” to your history.` });
      }
    } catch {
      setNotice({
        text: toArchive
          ? `Couldn't archive “${chat.title}”. Try again.`
          : `Couldn't restore “${chat.title}”. Try again.`
      });
    } finally {
      setBusyId(null);
    }
  }

  async function remove(chat: ConversationListItem) {
    if (!onDelete) return;
    setBusyId(chat.id);
    setNotice(null);
    try {
      await onDelete(chat.id);
      setConfirmDeleteId(null);
      setArchived((prev) => prev?.filter((c) => c.id !== chat.id) ?? prev);
      setNotice({ text: `Deleted “${chat.title}”.` });
    } catch {
      setNotice({ text: `Couldn't delete “${chat.title}”. Try again.` });
    } finally {
      setBusyId(null);
    }
  }

  function setClampedWidth(next: number, persist: boolean) {
    const clamped = Math.min(maxWidth(), Math.max(MIN_WIDTH, Math.round(next)));
    setWidth(clamped);
    if (persist) {
      try {
        window.localStorage.setItem(WIDTH_KEY, String(clamped));
      } catch {
        // Not remembered; still applied for this visit.
      }
    }
  }

  function onHandleKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    // The handle is on the sheet's LEFT edge: left widens, right narrows.
    if (event.key === "ArrowLeft") setClampedWidth(width + 40, true);
    else if (event.key === "ArrowRight") setClampedWidth(width - 40, true);
    else return;
    event.preventDefault();
  }

  function deleteConfirmation(chat: ConversationListItem) {
    return (
      <div className="gapChatHistoryConfirm" role="group" aria-label={`Delete ${chat.title}`}>
        <p>
          Delete “{chat.title}”? It is removed from your history and can&apos;t be
          reopened. The deletion is audited.
        </p>
        <div className="gapChatHistoryActions">
          <button
            type="button"
            className="k-btn k-btn-sm k-btn-danger"
            disabled={busyId === chat.id}
            onClick={() => void remove(chat)}
          >
            {busyId === chat.id ? "Deleting…" : "Delete chat"}
          </button>
          <button type="button" className="k-btn k-btn-sm" onClick={() => setConfirmDeleteId(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const historyRows = grouped.map((group) => (
    <section key={group.key} className="k-os-sheet-group">
      <h3>{group.label}</h3>
      <ul>
        {group.items.map((chat) => (
          <li
            key={chat.id}
            className={["gapChatHistoryRow", chat.id === activeId ? "is-active" : ""]
              .filter(Boolean)
              .join(" ")}
          >
            {renameTargetId === chat.id ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  commitRename(chat.id);
                }}
              >
                <input
                  aria-label="Rename conversation"
                  autoFocus
                  value={renameValue}
                  onChange={(event) => setRenameValue(event.target.value)}
                  onBlur={() => commitRename(chat.id)}
                />
              </form>
            ) : confirmDeleteId === chat.id ? (
              deleteConfirmation(chat)
            ) : (
              <>
                <button
                  type="button"
                  className="k-os-sheet-item"
                  title={chat.title}
                  onClick={() => {
                    onSelect(chat.id);
                    setOpen(false);
                  }}
                >
                  {chat.title}
                </button>
                <div className="gapChatHistoryRowFoot">
                  <RowMeta chat={chat} now={now} />
                  <div className="gapChatHistoryActions">
                    <button
                      type="button"
                      className="k-os-sheet-rename"
                      onClick={() => {
                        setRenameTargetId(chat.id);
                        setRenameValue(chat.title);
                      }}
                    >
                      Rename
                    </button>
                    {onArchive ? (
                      <button
                        type="button"
                        className="k-os-sheet-rename"
                        disabled={busyId === chat.id}
                        onClick={() => void archive(chat, true)}
                      >
                        Archive
                      </button>
                    ) : null}
                    {onDelete ? (
                      <button
                        type="button"
                        className="k-os-sheet-rename gapChatHistoryDelete"
                        onClick={() => {
                          setNotice(null);
                          setConfirmDeleteId(chat.id);
                        }}
                      >
                        Delete
                      </button>
                    ) : null}
                  </div>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  ));

  const archivedRows =
    archived === null ? (
      archivedFailed ? (
        <p className="mutedText smallText">Couldn&apos;t load archived chats. Try again.</p>
      ) : (
        <p className="mutedText smallText">Loading archived chats…</p>
      )
    ) : archived.length === 0 ? (
      <p className="mutedText smallText">No archived chats.</p>
    ) : (
      <section className="k-os-sheet-group" data-testid="history-archived">
        <ul>
          {archived.map((chat) => (
            <li key={chat.id} className="gapChatHistoryRow">
              {confirmDeleteId === chat.id ? (
                deleteConfirmation(chat)
              ) : (
                <>
                  <span className="gapChatHistoryArchivedTitle" title={chat.title}>
                    {chat.title}
                  </span>
                  <div className="gapChatHistoryRowFoot">
                    <RowMeta chat={chat} now={now} />
                    <div className="gapChatHistoryActions">
                      <button
                        type="button"
                        className="k-os-sheet-rename"
                        disabled={busyId === chat.id}
                        onClick={() => void archive(chat, false)}
                      >
                        Restore
                      </button>
                      {onDelete ? (
                        <button
                          type="button"
                          className="k-os-sheet-rename gapChatHistoryDelete"
                          onClick={() => {
                            setNotice(null);
                            setConfirmDeleteId(chat.id);
                          }}
                        >
                          Delete
                        </button>
                      ) : null}
                    </div>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <div className={showTrigger ? "k-os-chat-bar" : undefined}>
      {showTrigger ? (
        <>
          <button
            type="button"
            className="k-os-chat-history-btn"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            History
          </button>
          <p className="k-os-chat-current">{active?.title ?? "Conversations"}</p>
        </>
      ) : null}

      {open ? (
        <div
          className="k-os-sheet-backdrop"
          onClick={() => {
            setOpen(false);
            setRenameTargetId(null);
          }}
        >
          <aside
            className="k-os-sheet k-os-sheet--history"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            style={{ width: `min(${width}px, 92vw)` }}
            onClick={(event) => event.stopPropagation()}
          >
            {/* UI-05: drag (or arrow keys) to make the panel wider. */}
            <div
              className="k-os-sheet-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize history panel"
              aria-valuenow={width}
              aria-valuemin={MIN_WIDTH}
              aria-valuemax={maxWidth()}
              tabIndex={0}
              onKeyDown={onHandleKey}
              onPointerDown={(event) => {
                dragRef.current = { pointerId: event.pointerId };
                event.currentTarget.setPointerCapture?.(event.pointerId);
                event.preventDefault();
              }}
              onPointerMove={(event) => {
                if (dragRef.current?.pointerId !== event.pointerId) return;
                setClampedWidth(window.innerWidth - event.clientX, false);
              }}
              onPointerUp={(event) => {
                if (dragRef.current?.pointerId !== event.pointerId) return;
                dragRef.current = null;
                setClampedWidth(window.innerWidth - event.clientX, true);
              }}
            />
            <header className="k-os-sheet-head">
              <h2 id={titleId}>{view === "archived" ? "Archived chats" : "Conversations"}</h2>
              <button
                type="button"
                className="k-os-sheet-close"
                aria-label="Close history"
                onClick={() => setOpen(false)}
              >
                Close
              </button>
            </header>

            <div className="k-os-sheet-body">
              {notice ? (
                <p className="gapChatHistoryNotice" role="status">
                  {notice.text}
                  {notice.undo ? (
                    <button
                      type="button"
                      className="gapChatLinkButton"
                      onClick={() => {
                        const chat = notice.undo as ConversationListItem;
                        void archive(chat, false);
                      }}
                    >
                      Undo
                    </button>
                  ) : null}
                </p>
              ) : null}
              {view === "archived" ? (
                <>
                  <p className="mutedText smallText">
                    Archived chats are out of your history list. Restore one to open it again.
                  </p>
                  <button type="button" className="gapChatLinkButton" onClick={() => setView("history")}>
                    ← Back to conversations
                  </button>
                  {archivedRows}
                </>
              ) : (
                <>
                  {conversations.length > 0 || filter ? (
                    <form
                      className="gapChatHistorySearch"
                      role="search"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void runServerSearch();
                      }}
                    >
                      <input
                        type="search"
                        aria-label="Filter conversations"
                        placeholder="Filter by title"
                        value={filter}
                        onChange={(event) => setFilter(event.target.value)}
                      />
                      {onSearch && filter.trim() ? (
                        <button type="submit" className="gapChatLinkButton" disabled={searching}>
                          {searching ? "Searching…" : "Search messages too"}
                        </button>
                      ) : null}
                    </form>
                  ) : null}
                  {capped && !filter ? (
                    <p className="mutedText smallText" data-testid="history-capped">
                      Showing your {CONVERSATION_LIST_LIMIT} most recent conversations.
                    </p>
                  ) : null}
                  {loading ? <p className="mutedText smallText">Loading chats...</p> : null}
                  {!loading && conversations.length === 0 ? (
                    <p className="mutedText smallText">No chats yet.</p>
                  ) : null}
                  {searchFailed ? (
                    <p className="mutedText smallText">The search didn&apos;t complete. Try again.</p>
                  ) : null}
                  {serverResults ? (
                    <section className="k-os-sheet-group" data-testid="history-search-results">
                      <h3>Titles and messages matching “{filter.trim()}”</h3>
                      {serverResults.length === 0 ? (
                        <p className="mutedText smallText">No conversations match.</p>
                      ) : (
                        <ul>
                          {serverResults.map((chat) => (
                            <li
                              key={chat.id}
                              className={["gapChatHistoryRow", chat.id === activeId ? "is-active" : ""]
                                .filter(Boolean)
                                .join(" ")}
                            >
                              <button
                                type="button"
                                className="k-os-sheet-item"
                                title={chat.title}
                                onClick={() => {
                                  onSelect(chat.id, chat);
                                  setOpen(false);
                                }}
                              >
                                {chat.title}
                              </button>
                              <RowMeta chat={chat} now={now} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  ) : null}
                  {!serverResults && needle && visible.length === 0 && conversations.length > 0 ? (
                    <p className="mutedText smallText">No titles match.</p>
                  ) : null}
                  {serverResults ? null : historyRows}
                  {onLoadArchived ? (
                    <p className="gapChatHistoryArchivedLink">
                      <button type="button" className="gapChatLinkButton" onClick={() => void showArchived()}>
                        Archived chats
                      </button>
                    </p>
                  ) : null}
                </>
              )}
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
