export type ConversationRole = "user" | "assistant";

export interface ConversationMessageDto {
  id: string;
  role: ConversationRole;
  content: string;
  // JSON-serialized assistant metadata (sources, images, model,
  // outputFormat, originalUserPrompt). Persisted so the sources pill /
  // image renders survive a chat page refresh.
  metadata?: string | null;
  createdAt: string;
}

export interface ConversationDto {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ConversationMessageDto[];
  // CHT-14: false when the row came from the title-only list and its
  // messages still have to be fetched. Absent = messages are complete.
  messagesLoaded?: boolean;
  // CHT-13: the server's count, shown in History before messages load.
  messageCount?: number;
}
