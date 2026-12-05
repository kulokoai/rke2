/**
 * UI gap audit (PRM) — the chat's prompt picker.
 *
 * PRM-07 open on a chosen prompt · PRM-20 say "Replace", warn on unfilled
 * fields when unlocked, confirm before dropping unlocked edits · PRM-21
 * Library scope labels, scope filter, a next step when empty.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const PROMPT_A = {
  id: "a", name: "Briefing template", description: "A briefing",
  body: "Generate a briefing for {division}.", scope: "org",
  classification: { code: "PA", rank: 1, display_label: "Protected A" },
  tags: [], createdByLabel: "Cassie",
  variables: [{ name: "division", type: "text", required: true }]
};
const PROMPT_B = {
  ...PROMPT_A, id: "b", name: "Personal checklist", body: "Checklist for {case}.",
  scope: "personal", variables: [{ name: "case", type: "text", required: true }]
};

const api = vi.hoisted(() => ({
  prompts: [] as unknown[],
  can: { create_personal: true } as Record<string, boolean>,
  listPrompts: vi.fn(),
  recordPromptUse: vi.fn()
}));
vi.mock("@/lib/api/promptClient", () => ({
  listPrompts: api.listPrompts,
  recordPromptUse: api.recordPromptUse
}));

import { PromptPickerModal } from "@/components/prompts/PromptPickerModal";

beforeEach(() => {
  vi.restoreAllMocks();
  api.prompts = [PROMPT_A, PROMPT_B];
  api.can = { create_personal: true };
  api.listPrompts.mockReset().mockImplementation(async () => ({ prompts: api.prompts, can: api.can }));
  api.recordPromptUse.mockReset().mockImplementation(async () => ({}));
});

describe("PRM-21 — scopes and the empty state", () => {
  it("labels scopes like the Library and filters by scope", async () => {
    render(<PromptPickerModal open onClose={vi.fn()} onApply={vi.fn()} />);
    expect(await screen.findByText("Choose a prompt")).toBeTruthy();
    await screen.findAllByText("Briefing template");
    expect(screen.getAllByText(/🏢 Organisation · Protected A/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^org ·/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "👤 Personal" }));
    expect(screen.queryAllByText("Briefing template").length).toBe(0);
    expect(screen.getAllByText("Personal checklist").length).toBeGreaterThan(0);
  });

  it("an empty library points to where prompts are made — only for someone who can make one", async () => {
    api.prompts = [];
    const { unmount } = render(<PromptPickerModal open onClose={vi.fn()} onApply={vi.fn()} />);
    expect(await screen.findByRole("link", { name: /create one in Prompt Library/ })).toBeTruthy();
    unmount();
    api.can = { create_personal: false };
    render(<PromptPickerModal open onClose={vi.fn()} onApply={vi.fn()} />);
    expect(await screen.findByText("No prompts available.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /create one/ })).toBeNull();
  });
});

describe("PRM-07 — open on a chosen prompt", () => {
  it("selects initialPromptId instead of the first prompt", async () => {
    render(<PromptPickerModal open initialPromptId="b" onClose={vi.fn()} onApply={vi.fn()} />);
    expect(await screen.findByPlaceholderText(/Enter case/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Enter division/)).toBeNull();
  });
});

describe("PRM-20 — replacing, unfilled fields, dropping edits", () => {
  it("says Replace when the composer has text; Apply when it is empty", async () => {
    const { unmount } = render(
      <PromptPickerModal open composerText="my detailed question" onClose={vi.fn()} onApply={vi.fn()} />
    );
    expect(await screen.findByRole("button", { name: "Replace message with prompt" })).toBeTruthy();
    unmount();
    render(<PromptPickerModal open composerText="" onClose={vi.fn()} onApply={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Apply to Chat" })).toBeTruthy();
  });

  it("names unfilled fields when text is unlocked", async () => {
    render(<PromptPickerModal open onClose={vi.fn()} onApply={vi.fn()} />);
    await screen.findByPlaceholderText(/Enter division/);
    expect(screen.queryByTestId("picker-unfilled")).toBeNull();
    fireEvent.click(screen.getByLabelText("Unlock template text editing"));
    expect(screen.getByTestId("picker-unfilled").textContent).toBe("Unfilled: {division}");
  });

  it("unticking unlock with edits asks first; declining keeps the edits", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<PromptPickerModal open onClose={vi.fn()} onApply={vi.fn()} />);
    await screen.findByPlaceholderText(/Enter division/);
    const toggle = screen.getByLabelText("Unlock template text editing") as HTMLInputElement;
    fireEvent.click(toggle);
    // unticking with no edits does not ask (positive control)
    fireEvent.click(toggle);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    const area = document.querySelector("textarea.promptBodyArea") as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: "My own words for K Division." } });
    fireEvent.click(toggle);
    expect(confirm).toHaveBeenCalled();
    expect(toggle.checked).toBe(true);
    await waitFor(() =>
      expect((document.querySelector("textarea.promptBodyArea") as HTMLTextAreaElement).value)
        .toBe("My own words for K Division.")
    );
  });
});
