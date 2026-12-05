export const QWEN_14B_MODEL = "qwen2.5:14b-instruct-q4_K_M";
export const PHI4_14B_MODEL = "phi4:14b-q4_K_M";
export const DEFAULT_OLLAMA_CHAT_MODEL_GENERAL = QWEN_14B_MODEL;

export const CHAT_MODEL_OPTIONS = [
  {
    id: QWEN_14B_MODEL,
    label: "Qwen 2.5 14B",
    description: "Balanced general RAG answers"
  },
  {
    id: PHI4_14B_MODEL,
    label: "Phi 4 14B",
    description: "Alternative general inference model"
  }
] as const;

export type ChatModelOptionId = (typeof CHAT_MODEL_OPTIONS)[number]["id"];

export function getOllamaChatModelGeneral(): string {
  return (
    process.env.OLLAMA_CHAT_MODEL_GENERAL?.trim() ||
    DEFAULT_OLLAMA_CHAT_MODEL_GENERAL
  );
}

export function getOllamaChatModelPhi4(): string {
  return (
    process.env.OLLAMA_CHAT_MODEL_PHI4?.trim() ||
    PHI4_14B_MODEL
  );
}

/** Friendly label for the chat composer badge (General · …). */
export function formatChatModelDisplayLabel(modelTag: string): string {
  const tag = modelTag.trim();
  const lower = tag.toLowerCase();

  if (lower.startsWith("phi4")) {
    return lower.includes("14b") ? "Phi 4 14B" : "Phi 4";
  }
  if (lower.includes("qwen2.5") && lower.includes("14b")) {
    return "Qwen 2.5 14B";
  }
  if (lower.includes("deepseek-coder")) {
    return "DeepSeek Coder";
  }

  return tag;
}

export function generalChatBadgeText(modelTag?: string | null): string {
  const label = formatChatModelDisplayLabel(
    modelTag?.trim() || DEFAULT_OLLAMA_CHAT_MODEL_GENERAL
  );
  return `General · ${label}`;
}

export function isSelectableChatModel(model: string): model is ChatModelOptionId {
  return CHAT_MODEL_OPTIONS.some((option) => option.id === model);
}
