import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  consumePromptCopyDraft,
  promptCopyDraftFromRecord,
  savePromptCopyDraft
} from "@/lib/prompts/copyDraft";
import type { PromptTemplateRecord } from "@/lib/api/promptClient";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push })
}));

vi.mock("@/lib/api/promptClient", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/promptClient")>(
    "@/lib/api/promptClient"
  );
  return {
    ...actual,
    listPrompts: vi.fn(),
    deletePromptTemplate: vi.fn()
  };
});

import { listPrompts } from "@/lib/api/promptClient";
import { PromptLibraryScreen } from "@/components/prompts/PromptLibraryScreen";

const sample: PromptTemplateRecord = {
  id: "p1",
  name: "Incident summary",
  description: "Summarise the incident",
  body: "Summarise {incident} for {unit}.",
  scope: "org",
  classification: { code: "protected-a", rank: 1, display_label: "Protected A" },
  category: "Summarisation",
  tags: ["ops"],
  packLabel: null,
  variables: [{ name: "incident", type: "text", required: true }],
  tokenKeys: ["incident", "unit"],
  createdById: "u1",
  createdByLabel: "Admin",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  usedCount: 3,
  lastUsedAt: null,
  versionCount: 1,
  isEditable: false
};

describe("promptCopyDraftFromRecord", () => {
  it("prefills a personal copy name and keeps the body/variables", () => {
    const draft = promptCopyDraftFromRecord(sample);
    expect(draft.name).toBe("Incident summary (copy)");
    expect(draft.body).toContain("{incident}");
    expect(draft.variables).toEqual([{ name: "incident", type: "text", required: true }]);
  });
});

describe("copy draft storage", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("round-trips and consume removes it", () => {
    savePromptCopyDraft(promptCopyDraftFromRecord(sample));
    const loaded = consumePromptCopyDraft();
    expect(loaded?.name).toBe("Incident summary (copy)");
    expect(consumePromptCopyDraft()).toBeNull();
  });
});

describe("PromptLibraryScreen Copy", () => {
  beforeEach(() => {
    push.mockReset();
    sessionStorage.clear();
    vi.mocked(listPrompts).mockResolvedValue({
      prompts: [sample],
      ceiling: { code: "protected-a", rank: 1, display_label: "Protected A" },
      can: {
        use: true,
        create_personal: true,
        create_org: false,
        create_system: false
      }
    });
  });

  it("Copy stores a personal draft and opens the builder", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("Incident summary");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => {
      expect(push).toHaveBeenCalledWith("/prompts/builder?copy=1");
    });
    const stored = JSON.parse(sessionStorage.getItem("kuloko.prompt.copyDraft") || "null");
    expect(stored.name).toBe("Incident summary (copy)");
    expect(stored.body).toBe(sample.body);
  });
});
