import type { PromptTemplateRecord, PromptVariableDef } from "@/lib/api/promptClient";

const KEY = "kuloko.prompt.copyDraft";

export type PromptCopyDraft = {
  name: string;
  description: string;
  body: string;
  category: string;
  tags: string;
  packLabel: string;
  variables: PromptVariableDef[];
};

export function promptCopyDraftFromRecord(prompt: PromptTemplateRecord): PromptCopyDraft {
  return {
    name: `${prompt.name} (copy)`,
    description: prompt.description ?? "",
    body: prompt.body,
    category: prompt.category ?? "",
    tags: prompt.tags.join(", "),
    packLabel: prompt.packLabel ?? "",
    variables: prompt.variables ?? []
  };
}

export function savePromptCopyDraft(draft: PromptCopyDraft) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(KEY, JSON.stringify(draft));
}

export function loadPromptCopyDraft(): PromptCopyDraft | null {
  if (typeof window === "undefined") return null;
  const raw = window.sessionStorage.getItem(KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PromptCopyDraft;
  } catch {
    window.sessionStorage.removeItem(KEY);
    return null;
  }
}

export function consumePromptCopyDraft(): PromptCopyDraft | null {
  const draft = loadPromptCopyDraft();
  if (typeof window !== "undefined") {
    window.sessionStorage.removeItem(KEY);
  }
  return draft;
}
