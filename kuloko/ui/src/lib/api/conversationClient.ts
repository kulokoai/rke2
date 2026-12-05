/**
 * WP6 — conversations live in the control plane (Postgres) now.
 * kuloko-api shapes are adapted to the ConversationDto the chat shell
 * already consumes (camelCase timestamps, metadata as a JSON string).
 */

import { ConversationDto, ConversationMessageDto } from "@/lib/types/conversation";
import { cp } from "@/lib/api/controlPlane";

type ApiMessage = {
  id: number | string;
  role: "user" | "assistant";
  content: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
};

type ApiConversation = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count?: number;
  messages?: ApiMessage[];
};

function toMessageDto(message: ApiMessage): ConversationMessageDto {
  return {
    id: String(message.id),
    role: message.role,
    content: message.content,
    metadata: message.metadata ? JSON.stringify(message.metadata) : null,
    createdAt: message.created_at
  };
}

function toConversationDto(conversation: ApiConversation): ConversationDto {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.created_at,
    updatedAt: conversation.updated_at,
    messages: (conversation.messages ?? []).map(toMessageDto),
    ...(typeof conversation.message_count === "number"
      ? { messageCount: conversation.message_count }
      : {})
  };
}

/**
 * CHT-14: titles only — no messages. Opening a conversation fetches its
 * messages through getConversation. `q` (CHT-13) searches the caller's own
 * titles and message text server-side. `archived` (UI-06) lists the archived
 * chats instead of the History list.
 */
export async function listConversations(
  options: { q?: string; archived?: boolean } = {}
): Promise<ConversationDto[]> {
  const q = options.q?.trim();
  const params: string[] = [];
  if (q) params.push(`q=${encodeURIComponent(q)}`);
  if (options.archived) params.push("archived=true");
  const data = await cp<{ conversations: ApiConversation[] }>(
    params.length ? `/api/conversations?${params.join("&")}` : "/api/conversations"
  );
  return data.conversations.map((c) => ({ ...toConversationDto(c), messagesLoaded: false }));
}

/** UI-06: archive (out of the History list) or restore. Reversible. */
export async function setConversationArchived(id: string, archived: boolean): Promise<void> {
  await cp(`/api/conversations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ archived })
  });
}

/** UI-06: removes the chat from the user's history (audited; the appliance
 *  keeps the record, so retention is unaffected). */
export async function deleteConversation(id: string): Promise<void> {
  await cp(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function getConversation(id: string): Promise<ConversationDto> {
  const data = await cp<ApiConversation>(`/api/conversations/${encodeURIComponent(id)}`);
  return toConversationDto(data);
}

export async function createConversation(title = "New chat"): Promise<ConversationDto> {
  const created = await cp<ApiConversation>("/api/conversations", {
    method: "POST",
    body: JSON.stringify({ title })
  });
  return toConversationDto(created);
}

export async function renameConversation(id: string, title: string): Promise<ConversationDto> {
  await cp(`/api/conversations/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ title })
  });
  // The control plane returns {status: ok}; synthesize the DTO the callers
  // use (they only read id/title/updatedAt after a rename).
  return {
    id,
    title,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: []
  };
}

export async function appendConversationMessage(input: {
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  metadata?: Record<string, unknown> | null;
}) {
  return cp(`/api/conversations/${input.conversationId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      role: input.role,
      content: input.content,
      metadata: input.metadata ?? null
    })
  });
}
