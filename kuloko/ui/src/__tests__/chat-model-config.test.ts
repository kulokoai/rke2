import { describe, expect, it } from "vitest";
import {
  CHAT_MODEL_OPTIONS,
  formatChatModelDisplayLabel,
  generalChatBadgeText,
  PHI4_14B_MODEL,
  QWEN_14B_MODEL
} from "@/lib/chat/modelConfig";

describe("formatChatModelDisplayLabel", () => {
  it("labels known Qwen and Phi tags", () => {
    expect(formatChatModelDisplayLabel("qwen2.5:14b-instruct-q4_K_M")).toBe(
      "Qwen 2.5 14B"
    );
    expect(formatChatModelDisplayLabel("phi4:14b-q4_K_M")).toBe("Phi 4 14B");
    expect(formatChatModelDisplayLabel("phi4:14b")).toBe("Phi 4 14B");
  });

  it("falls back to the raw tag for unknown models", () => {
    expect(formatChatModelDisplayLabel("mistral:7b-instruct")).toBe(
      "mistral:7b-instruct"
    );
  });
});

describe("generalChatBadgeText", () => {
  it("builds the composer badge string", () => {
    expect(generalChatBadgeText("phi4:14b-q4_K_M")).toBe("General · Phi 4 14B");
  });
});

describe("CHAT_MODEL_OPTIONS", () => {
  it("offers Qwen and Phi for inference", () => {
    expect(CHAT_MODEL_OPTIONS.map((option) => option.id)).toEqual([
      QWEN_14B_MODEL,
      PHI4_14B_MODEL
    ]);
  });
});
