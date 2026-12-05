/**
 * WP-UX2.1a (β) — sites 5 and 6 at the real component, not just the hook.
 *
 * `dirty-state.test.tsx` proves the mechanism and proves all six sites route
 * through it. This file exists because the picker is where β is easiest to get
 * subtly wrong in the direction that kills the feature: **a false positive.**
 * `editedText` is derived state while the text is locked — an effect keeps it
 * mirroring the rendered template — so a naive dirty tuple marks the modal
 * dirty the instant a prompt is selected, and then every close prompts with
 * nothing to lose. A warning that fires when there is nothing at stake is one
 * users learn to click through, which is worse than no warning.
 *
 * So: the CLEAN cases are asserted first and they are the point.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PromptPickerModal } from "@/components/prompts/PromptPickerModal";

const PROMPT_A = {
  id: "aaaaaaaa-0000-0000-0000-000000000001",
  name: "Briefing template",
  description: "A briefing",
  body: "Generate a briefing for {division}.",
  scope: "org",
  classification: { code: "PROTECTED_A", rank: 1, display_label: "Protected A" },
  tags: ["briefing"],
  createdByLabel: "Cassie",
  variables: [{ name: "division", type: "text", required: true }]
};
const PROMPT_B = {
  ...PROMPT_A,
  id: "aaaaaaaa-0000-0000-0000-000000000002",
  name: "Review template",
  body: "Review {case}.",
  tags: ["review"],
  variables: [{ name: "case", type: "text", required: true }]
};

const calls = vi.hoisted(() => ({ list: 0 }));

vi.mock("@/lib/api/promptClient", () => ({
  listPrompts: vi.fn(async () => {
    calls.list += 1;
    return { prompts: [PROMPT_A, PROMPT_B] };
  }),
  recordPromptUse: vi.fn(async () => ({}))
}));

const badge = () => screen.queryByTestId("unsaved-badge");
const fillDivision = (text: string) =>
  fireEvent.change(screen.getByPlaceholderText(/Enter .*division/i), { target: { value: text } });

async function openPicker(onClose = vi.fn()) {
  render(<PromptPickerModal open onClose={onClose} onApply={vi.fn()} />);
  await waitFor(() => expect(screen.getAllByText("Briefing template").length).toBeGreaterThan(0));
  await waitFor(() => expect(screen.getByPlaceholderText(/Enter .*division/i)).toBeTruthy());
  return onClose;
}

describe("WP-UX2.1a β — the prompt picker does not cry wolf", () => {
  beforeEach(() => {
    calls.list = 0;
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  it("CLEAN: selecting a prompt alone is NOT unsaved work", async () => {
    await openPicker();
    expect(badge()).toBeNull();
  });

  it("CLEAN: closing without typing does not prompt", async () => {
    const onClose = await openPicker();
    fireEvent.click(screen.getByRole("button", { name: "✕" }));
    expect(window.confirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("DIRTY: filling a variable raises the badge", async () => {
    await openPicker();
    fillDivision("K Division");
    await waitFor(() => expect(badge()).toBeTruthy());
  });

  it("DIRTY: closing with filled values prompts, and declining keeps the modal open", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const onClose = await openPicker();
    fillDivision("K Division");
    await waitFor(() => expect(badge()).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(window.confirm).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // and the typed value survived
    expect((screen.getByPlaceholderText(/Enter .*division/i) as HTMLInputElement).value)
      .toBe("K Division");
  });

  it("site 6: switching prompts with filled values prompts first", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await openPicker();
    fillDivision("K Division");
    await waitFor(() => expect(badge()).toBeTruthy());

    fireEvent.click(screen.getAllByText("Review template")[0]);
    expect(window.confirm).toHaveBeenCalled();
    // declined => still on the original prompt, value intact
    expect((screen.getByPlaceholderText(/Enter .*division/i) as HTMLInputElement).value)
      .toBe("K Division");
  });

  it("site 5: typing in the search box does NOT refetch and does NOT clear filled values", async () => {
    await openPicker();
    fillDivision("K Division");
    const before = calls.list;

    fireEvent.change(screen.getByPlaceholderText("Search prompts"), {
      target: { value: "Review" }
    });
    fireEvent.change(screen.getByPlaceholderText("Search prompts"), {
      target: { value: "Review te" }
    });

    // THE defect: `search` in the load effect's deps refetched per keystroke
    // and reset the selection to prompts[0], which wiped the values.
    expect(calls.list).toBe(before);
    expect((screen.getByPlaceholderText(/Enter .*division/i) as HTMLInputElement).value)
      .toBe("K Division");
    expect(badge()).toBeTruthy();
  });
});
