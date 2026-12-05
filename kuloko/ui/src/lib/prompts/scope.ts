// Prompt scope wording, shared by the Library, the Builder and the chat
// picker so a scope reads the same everywhere (PRM-21).

import type { PromptClassification, PromptScope } from "@/lib/api/promptClient";
import { termsNow, type Terms } from "@/lib/terms";

export const SCOPE_LABEL: Record<PromptScope, string> = {
  system: "🔵 System",
  org: "🏢 Organisation",
  personal: "👤 Personal"
};

/**
 * PRM-05: who will see a prompt, in one line. Restates prompt_visible
 * (routers/prompts.py) for a level the viewer can already see, so it tells
 * them nothing they are not entitled to know.
 */
export function promptAudience(
  scope: PromptScope,
  classification: Pick<PromptClassification, "display_label">,
  w: Terms = termsNow()
): string {
  if (scope === "personal") return "Visible to: only you";
  // Levels are a held SET (WP-AC3a): the server checks the exact level
  // (prompt_visible: levels.holds_rank), so never "or higher".
  return `Visible to: ${w.everyoneWho} ${classification.display_label}`;
}
