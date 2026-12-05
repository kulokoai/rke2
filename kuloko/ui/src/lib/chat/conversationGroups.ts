// CHT-13: the server lists at most this many conversations (conversations.py
// LIST_LIMIT); a full page means older ones exist beyond it.
export const CONVERSATION_LIST_LIMIT = 200;

export type ConversationListItem = {
  id: string;
  title: string;
  updatedAt: string;
  // CHT-13: shown on each History row when known.
  messageCount?: number;
};

export type ConversationTimeframeGroup = {
  key: "today" | "week" | "month" | "older";
  label: string;
  items: ConversationListItem[];
};

function startOfDay(value: Date) {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate());
}

function startOfWeek(value: Date) {
  const day = value.getDay();
  const diff = day === 0 ? 6 : day - 1;
  const copy = new Date(value);
  copy.setDate(value.getDate() - diff);
  return startOfDay(copy);
}

function startOfMonth(value: Date) {
  return new Date(value.getFullYear(), value.getMonth(), 1);
}

/** Same buckets the old sidebar used: Today / This Week / This Month / Older. */
export function groupConversationsByTimeframe(
  chats: ConversationListItem[],
  now = new Date()
): ConversationTimeframeGroup[] {
  const dayStart = startOfDay(now);
  const weekStart = startOfWeek(now);
  const monthStart = startOfMonth(now);

  const groups: ConversationTimeframeGroup[] = [
    { key: "today", label: "Today", items: [] },
    { key: "week", label: "This Week", items: [] },
    { key: "month", label: "This Month", items: [] },
    { key: "older", label: "Older", items: [] }
  ];

  for (const chat of chats) {
    const updated = new Date(chat.updatedAt);
    if (updated >= dayStart) {
      groups[0].items.push(chat);
    } else if (updated >= weekStart) {
      groups[1].items.push(chat);
    } else if (updated >= monthStart) {
      groups[2].items.push(chat);
    } else {
      groups[3].items.push(chat);
    }
  }

  return groups.filter((group) => group.items.length > 0);
}
