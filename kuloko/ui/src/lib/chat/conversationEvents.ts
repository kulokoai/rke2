/**
 * WP-S1 — the sidebar's history stays in step with the chat screen without
 * polling. The chat screen owns the conversations; when one is created,
 * renamed, moved by a new message, archived or deleted, it says so here, and
 * the sidebar updates its own list. Same tab, same page: a DOM event is
 * enough, and nothing leaves the window.
 */

import type { ConversationListItem } from "@/lib/chat/conversationGroups";

export type ConversationEvent =
  | { type: "upsert"; item: ConversationListItem }
  | { type: "remove"; id: string };

const EVENT = "kuloko:conversations";

export function emitConversationEvent(event: ConversationEvent) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ConversationEvent>(EVENT, { detail: event }));
}

export function onConversationEvent(handler: (event: ConversationEvent) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (e: Event) => handler((e as CustomEvent<ConversationEvent>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
