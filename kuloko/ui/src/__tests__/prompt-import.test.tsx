import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PromptLibraryScreen } from "@/components/prompts/PromptLibraryScreen";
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
    deletePromptTemplate: vi.fn(),
    importPromptTemplates: vi.fn()
  };
});

import { importPromptTemplates, listPrompts } from "@/lib/api/promptClient";

const sample: PromptTemplateRecord = {
  id: "p1",
  name: "Incident summary",
  description: "Summarise the incident",
  body: "Summarise {incident}.",
  scope: "org",
  classification: { code: "protected-a", rank: 1, display_label: "Protected A" },
  category: "Summarisation",
  tags: ["ops"],
  packLabel: null,
  variables: [],
  tokenKeys: ["incident"],
  createdById: "u1",
  createdByLabel: "Admin",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  usedCount: 0,
  lastUsedAt: null,
  versionCount: 1,
  isEditable: true
};

describe("PromptLibraryScreen Upload", () => {
  beforeEach(() => {
    push.mockReset();
    vi.mocked(importPromptTemplates).mockReset();
    vi.mocked(listPrompts).mockResolvedValue({
      prompts: [sample],
      ceiling: { code: "protected-a", rank: 1, display_label: "Protected A" },
      can: {
        use: true,
        create_personal: true,
        create_org: true,
        create_system: false
      }
    });
  });

  it("shows Upload when the caller can create prompts", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("Incident summary");
    expect(screen.getByRole("button", { name: "Upload" })).toBeTruthy();
  });

  it("hides Upload when the caller has no create slugs", async () => {
    vi.mocked(listPrompts).mockResolvedValue({
      prompts: [sample],
      ceiling: { code: "protected-a", rank: 1, display_label: "Protected A" },
      can: {
        use: true,
        create_personal: false,
        create_org: false,
        create_system: false
      }
    });
    render(<PromptLibraryScreen />);
    await screen.findByText("Incident summary");
    expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
  });

  it("posts the JSON pack through importPromptTemplates", async () => {
    vi.mocked(importPromptTemplates).mockResolvedValue({
      created: 1,
      updated: 0,
      skipped: 0,
      errors: []
    });
    render(<PromptLibraryScreen />);
    await screen.findByText("Incident summary");
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    const contents = JSON.stringify({ prompts: [{ name: "Pack", body: "Hello [unit]" }] });
    const file = new File([contents], "pack.json", { type: "application/json" });
    Object.defineProperty(file, "text", {
      value: () => Promise.resolve(contents)
    });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(importPromptTemplates).toHaveBeenCalledWith({
        prompts: [{ name: "Pack", body: "Hello [unit]" }],
        overwrite: false
      });
    });
    expect(await screen.findByText(/1 created/)).toBeTruthy();
  });

  it("PRM-03: replacing is opt-in via the checkbox, and each item's outcome is listed", async () => {
    vi.mocked(importPromptTemplates).mockResolvedValue({
      created: 0,
      updated: 1,
      skipped: 0,
      errors: [],
      items: [{ index: 0, name: "Pack", result: "replaced" }]
    });
    render(<PromptLibraryScreen />);
    await screen.findByText("Incident summary");
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    // the file's own overwrite key no longer decides
    const contents = JSON.stringify({ overwrite: false, prompts: [{ name: "Pack", body: "Hi" }] });
    const file = new File([contents], "pack.json", { type: "application/json" });
    Object.defineProperty(file, "text", { value: () => Promise.resolve(contents) });
    fireEvent.click(screen.getByLabelText(/Replace prompts with the same name/));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(importPromptTemplates).toHaveBeenCalledWith({
        prompts: [{ name: "Pack", body: "Hi" }],
        overwrite: true
      });
    });
    expect((await screen.findByTestId("import-items")).textContent).toContain("Pack: replaced");
  });
});
