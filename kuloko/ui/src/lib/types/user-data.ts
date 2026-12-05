export type ThemePreference = "system" | "light" | "dark";
export type ThemeColorPreference = "slate" | "blue" | "emerald" | "violet" | "rose";

export interface UserPreferenceRecord {
  userId: string;
  theme: ThemePreference;
  themeColor: ThemeColorPreference;
  defaultTopK: number;
  lastConversationId: string | null;
}

export interface ConversationRecord {
  id: string;
  userId: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConversationMessageRecord {
  id: string;
  conversationId: string;
  role: string;
  content: string;
  createdAt: Date;
}
