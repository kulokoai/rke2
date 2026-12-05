/**
 * UI gap audit (PRM) — Prompt Builder.
 *
 * PRM-05 warn when raising a shared prompt's level · PRM-08 read-only and
 * no test panel without prompt.test · PRM-09 new version only when the
 * template changes · PRM-10 view a version before loading it · PRM-22 the
 * system component goes on top, the budget is explained · PRM-23 labels.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PromptTemplateRecord } from "@/lib/api/promptClient";

const params = vi.hoisted(() => ({ value: new URLSearchParams("") }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  useSearchParams: () => params.value
}));
vi.mock("@/lib/chat/useCatalogModels", () => ({
  useCatalogModels: () => ({
    models: [{ tag: "m1", name: "Model 1", purpose: "chat", is_default: true, ctx_char_budget: 12000 }],
    loaded: true,
    defaultTag: "m1"
  })
}));

const auth = vi.hoisted(() => ({ perms: new Set<string>(["prompt.test"]), present: true }));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useOptionalAuth: () =>
    auth.present ? { me: { id: "me" }, hasPerm: (s: string) => auth.perms.has(s) } : null
}));

const RECORD: PromptTemplateRecord = {
  id: "p1", name: "Use-of-Force Review", description: "d", body: "Review {case}.",
  scope: "org", classification: { code: "PA", rank: 1, display_label: "Protected A" },
  category: "Investigations", tags: ["ops"], packLabel: null,
  variables: [{ name: "case", type: "text", required: true }], tokenKeys: ["case"],
  createdById: "u", createdByLabel: "Admin", createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-02T00:00:00Z", usedCount: 0, lastUsedAt: null, versionCount: 2,
  isEditable: true
};

const api = vi.hoisted(() => ({
  record: null as unknown,
  getPromptById: vi.fn(),
  updatePromptTemplate: vi.fn(),
  createPromptTemplate: vi.fn()
}));
vi.mock("@/lib/api/promptClient", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPromptById: api.getPromptById,
  updatePromptTemplate: api.updatePromptTemplate,
  createPromptTemplate: api.createPromptTemplate
}));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async (path: string) => {
    if (path === "/api/prompts?scope=mine") {
      return { can: { use: true, create_personal: true, create_org: true, create_system: false } };
    }
    if (path.endsWith("/versions")) {
      return {
        versions: [
          { versionNo: 2, body: "Review {case}.", variables: [], savedAt: "2026-10-02T00:00:00Z", savedByLabel: "Admin" },
          { versionNo: 1, body: "Old text {case}.", variables: [], savedAt: "2026-10-01T00:00:00Z", savedByLabel: "Admin" }
        ]
      };
    }
    return {};
  }),
  getClassifications: vi.fn(async () => ({
    classifications: [
      { rank: 0, code: "U", display_label: "Unclassified", description: null },
      { rank: 1, code: "PA", display_label: "Protected A", description: null },
      { rank: 2, code: "PB", display_label: "Protected B", description: null }
    ],
    levels: ["U", "PA", "PB"], default_code: "PB", // WP-AC3a: held set replaces ceiling
    can_downgrade: true
  }))
}));

import { PromptBuilderScreen } from "@/components/prompts/PromptBuilderScreen";

beforeEach(() => {
  vi.restoreAllMocks();
  params.value = new URLSearchParams("");
  push.mockReset();
  auth.perms = new Set(["prompt.test"]);
  auth.present = true;
  api.record = RECORD;
  api.getPromptById.mockReset().mockImplementation(async () => api.record);
  api.updatePromptTemplate.mockReset().mockImplementation(async (_id: string, body: Record<string, unknown>) => ({
    ...RECORD,
    versionCount: "body" in body ? 3 : 2
  }));
  api.createPromptTemplate.mockReset();
});

async function openExisting() {
  params.value = new URLSearchParams("id=p1");
  render(<PromptBuilderScreen />);
  await waitFor(() => expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Use-of-Force Review"));
}

describe("PRM-23 — labelled fields", () => {
  it("every field has a visible label", async () => {
    render(<PromptBuilderScreen />);
    for (const label of ["Name", "Description", "Template", "Who can use this prompt", "Classification", "Category", "Tags", "Pack label", "Test with model"]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByText("Who may see this prompt. Only levels you hold can be chosen.")).toBeTruthy();
  });
});

describe("PRM-09 — a version only when the template changes", () => {
  it("a rename saves without body/variables and says no version was added", async () => {
    await openExisting();
    expect(screen.getByRole("button", { name: "💾 Save" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "💾 Save" }));
    await waitFor(() => expect(api.updatePromptTemplate).toHaveBeenCalled());
    const sent = api.updatePromptTemplate.mock.calls[0][1];
    expect(sent.name).toBe("Renamed");
    expect("body" in sent).toBe(false);
    expect("variables" in sent).toBe(false);
    expect(await screen.findByText(/no new version was added/)).toBeTruthy();
  });

  it("a template change is labelled and sent as a new version (positive control)", async () => {
    await openExisting();
    fireEvent.change(screen.getByLabelText("Template"), { target: { value: "Review {case} now." } });
    fireEvent.click(screen.getByRole("button", { name: "💾 Save (new version)" }));
    await waitFor(() => expect(api.updatePromptTemplate).toHaveBeenCalled());
    expect(api.updatePromptTemplate.mock.calls[0][1].body).toBe("Review {case} now.");
    expect(await screen.findByText("Saved — now version 3.")).toBeTruthy();
  });
});

describe("PRM-08 — read-only and test permission", () => {
  it("a prompt you cannot edit opens read-only with Copy as new instead of Save", async () => {
    api.record = { ...RECORD, isEditable: false };
    await openExisting();
    expect(screen.getByTestId("prompt-readonly")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /💾 Save/ })).toBeNull();
    expect((screen.getByLabelText("Name") as HTMLInputElement).closest("fieldset")!.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Copy as new" }));
    expect(push).toHaveBeenCalledWith("/prompts/builder?copy=1");
  });

  it("an editable prompt keeps Save (positive control)", async () => {
    await openExisting();
    expect(screen.queryByTestId("prompt-readonly")).toBeNull();
    expect(screen.getByRole("button", { name: "💾 Save" })).toBeTruthy();
  });

  it("without prompt.test the test panel says so instead of offering Run test", async () => {
    auth.perms = new Set();
    render(<PromptBuilderScreen />);
    expect(await screen.findByTestId("prompt-test-unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run test" })).toBeNull();
  });

  it("with prompt.test the panel is there", async () => {
    render(<PromptBuilderScreen />);
    expect(await screen.findByRole("button", { name: "Run test" })).toBeTruthy();
    expect(screen.queryByTestId("prompt-test-unavailable")).toBeNull();
  });
});

describe("PRM-05 — raising a shared prompt's level", () => {
  it("warns that lower-cleared users lose it; lowering does not warn", async () => {
    await openExisting();
    await waitFor(() => expect(screen.getByRole("option", { name: "Protected B" })).toBeTruthy());
    expect(screen.queryByTestId("prompt-raise-warning")).toBeNull();
    fireEvent.change(screen.getByLabelText("Classification"), { target: { value: "PB" } });
    expect(screen.getByTestId("prompt-raise-warning").textContent).toBe(
      "Users below Protected B will no longer see this prompt."
    );
    fireEvent.change(screen.getByLabelText("Classification"), { target: { value: "U" } });
    expect(screen.queryByTestId("prompt-raise-warning")).toBeNull();
  });
});

describe("PRM-10 — version history", () => {
  it("marks the current version and shows a version's text without loading it", async () => {
    await openExisting();
    fireEvent.click(await screen.findByRole("button", { name: /Version history \(2\)/ }));
    expect(screen.getByText("current")).toBeTruthy();
    const views = screen.getAllByRole("button", { name: "View" });
    fireEvent.click(views[1]);
    expect(screen.getByTestId("version-body-1").textContent).toBe("Old text {case}.");
    // the editor is untouched
    expect((screen.getByLabelText("Template") as HTMLTextAreaElement).value).toBe("Review {case}.");
  });
});

describe("PRM-22 — components and budget", () => {
  it("System prompt goes on top; other components append", async () => {
    render(<PromptBuilderScreen />);
    const body = screen.getByLabelText("Template") as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: "Summarise {x}." } });
    fireEvent.click(screen.getByRole("button", { name: "System prompt" }));
    expect(body.value.startsWith("You are an experienced analyst.")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Formal tone" }));
    expect(body.value.endsWith("Use a formal, professional tone throughout.")).toBe(true);
  });

  it("says the counter is the template only and names the budget unit", async () => {
    render(<PromptBuilderScreen />);
    const counter = screen.getByTestId("prompt-budget");
    expect(counter.textContent).toContain("(template only)");
    await waitFor(() => expect(counter.getAttribute("title")).toContain("Budget = 12000 characters."));
  });
});
