/**
 * UI gap audit — wording fixes that change what a user decides.
 *
 * CHT-05: one honest "Added to Kuloko between" range; the old created/edited
 *         ranges filtered the same registration time under false labels.
 * PRM-04: the scope select says who can use the prompt, and that scope is
 *         fixed after the first save.
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  AdvancedQueryPanel,
  EMPTY_ADVANCED_FILTERS,
  advancedFiltersToRequest
} from "@/components/chat/AdvancedQueryPanel";

const params = vi.hoisted(() => ({ value: new URLSearchParams("") }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => params.value
}));
vi.mock("@/lib/chat/useCatalogModels", () => ({
  useCatalogModels: () => ({ models: [], loaded: true, defaultTag: "" })
}));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async (path: string) => {
    if (path === "/api/prompts?scope=mine") {
      return { can: { use: true, create_personal: true, create_org: true, create_system: false } };
    }
    return {};
  }),
  getClassifications: vi.fn(async () => ({
    classifications: [{ rank: 0, code: "U", display_label: "Unclassified", description: null }],
    levels: ["U"], default_code: "U", // WP-AC3a: held set replaces ceiling
    can_downgrade: false
  }))
}));

import { PromptBuilderScreen } from "@/components/prompts/PromptBuilderScreen";

describe("CHT-05 — one date range", () => {
  it("offers only 'Added to Kuloko between', mapped to the ingested fields", () => {
    const onChange = vi.fn();
    render(<AdvancedQueryPanel filters={EMPTY_ADVANCED_FILTERS} onFiltersChange={onChange} />);
    expect(screen.queryByText(/File created|File edited|File ingested/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Added to Kuloko between from"), { target: { value: "2026-03-01" } });
    const next = onChange.mock.calls[0][0];
    expect(advancedFiltersToRequest(next)).toEqual({ ingested_from: "2026-03-01" });
  });
});

describe("PRM-04 — scope explained", () => {
  it("says who can use each scope and that it is fixed after the first save", async () => {
    render(<PromptBuilderScreen />);
    const help = await screen.findByTestId("prompt-scope-help");
    expect(help.textContent).toContain("Only you can see and edit it.");
    expect(help.textContent).toContain("can't be changed after the first save");
    fireEvent.change(screen.getByLabelText("Who can use this prompt"), { target: { value: "org" } });
    expect(screen.getByTestId("prompt-scope-help").textContent).toMatch(/Anyone allowed to create organisation prompts can edit/);
  });
});
