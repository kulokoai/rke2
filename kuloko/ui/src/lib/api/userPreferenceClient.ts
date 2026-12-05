/**
 * WP6 — preferences live in the control plane (user_preferences.prefs JSONB).
 * The old per-column DTO is preserved for callers; unknown keys default.
 */

import { ThemeColorPreference } from "@/lib/types/user-data";
import { cp } from "@/lib/api/controlPlane";

export interface UserPreferenceDto {
  userId: string;
  theme: "system" | "light" | "dark";
  themeColor: ThemeColorPreference;
  defaultTopK: number;
  lastConversationId: string | null;
}

const DEFAULTS: Omit<UserPreferenceDto, "userId"> = {
  theme: "system",
  themeColor: "slate",
  defaultTopK: 30,
  lastConversationId: null
};

export async function getUserPreferenceClient(): Promise<UserPreferenceDto> {
  const data = await cp<{ prefs: Partial<UserPreferenceDto> }>("/api/preferences");
  return { userId: "me", ...DEFAULTS, ...(data.prefs ?? {}) };
}

export async function patchUserPreferenceClient(input: {
  theme?: UserPreferenceDto["theme"];
  themeColor?: ThemeColorPreference;
  defaultTopK?: number;
  lastConversationId?: string | null;
}): Promise<UserPreferenceDto> {
  const current = await getUserPreferenceClient();
  const next = { ...current, ...input };
  const { userId: _ignored, ...prefs } = next;
  await cp("/api/preferences", { method: "PUT", body: JSON.stringify({ prefs }) });
  return next;
}
