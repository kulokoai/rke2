import { ThemeColorPreference } from "@/lib/types/user-data";

export const THEME_COLOR_OPTIONS: Array<{
  value: ThemeColorPreference;
  label: string;
}> = [
  { value: "slate", label: "Slate" },
  { value: "blue", label: "Blue" },
  { value: "emerald", label: "Emerald" },
  { value: "violet", label: "Violet" },
  { value: "rose", label: "Rose" }
];

export function isThemeColorPreference(value: string): value is ThemeColorPreference {
  return THEME_COLOR_OPTIONS.some((option) => option.value === value);
}
