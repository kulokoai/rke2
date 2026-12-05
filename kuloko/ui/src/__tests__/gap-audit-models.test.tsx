/**
 * UI gap audit SYS-02 — the reranker row is the appliance-wide re-ranking
 * switch, shown on its own line without Default / Visibility / Remove, and
 * turning it off asks first.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({ cp: vi.fn() }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp
}));

import { ModelsScreen } from "@/components/admin/ModelsScreen";

const MODELS = [
  { id: "m1", tag: "qwen", name: "Qwen", purpose: "chat", vram_mb: 9000, num_ctx: 8192, ctx_char_budget: null,
    provenance: null, license: null, enabled: true, is_default: true, group_ids: [] },
  { id: "r1", tag: "Xenova/ms-marco-MiniLM-L-6-v2", name: "Reranker", purpose: "reranker", vram_mb: null,
    num_ctx: 512, ctx_char_budget: null, provenance: null, license: null, enabled: true, is_default: false, group_ids: [] }
];

beforeEach(() => {
  vi.restoreAllMocks();
  api.cp.mockReset();
  api.cp.mockImplementation(async (path: string) => {
    if (path === "/api/admin/models") return { models: MODELS };
    if (path === "/api/groups") return { groups: [] };
    if (path === "/api/admin/policies") throw new Error("no slug");
    return {};
  });
});

describe("SYS-01 — edit a model after creation", () => {
  it("PATCHes only changed fields, blank = null, tag not editable", async () => {
    render(<ModelsScreen />);
    const table = await screen.findByRole("table");
    fireEvent.click(await within(table).findByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit Qwen" });
    fireEvent.change(within(form).getByLabelText("Measured VRAM (MB)"), { target: { value: "9400" } });
    fireEvent.change(within(form).getByLabelText("License"), { target: { value: "Apache-2.0" } });
    expect(within(form).queryByDisplayValue("qwen")).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.cp).toHaveBeenCalledWith("/api/admin/models/m1", {
        method: "PATCH",
        body: JSON.stringify({ vram_mb: 9400, license: "Apache-2.0" })
      })
    );
  });

  it("SYS-09: a validation refusal reads as words and keeps the form open", async () => {
    const { ApiError } = await vi.importActual<typeof import("@/lib/api/controlPlane")>("@/lib/api/controlPlane");
    api.cp.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === "PATCH") {
        throw new ApiError(422, [{ type: "greater_than_equal", loc: ["body", "num_ctx"], msg: "x" }]);
      }
      if (path === "/api/admin/models") return { models: MODELS };
      if (path === "/api/groups") return { groups: [] };
      throw new Error("no slug");
    });
    render(<ModelsScreen />);
    const table = await screen.findByRole("table");
    fireEvent.click(await within(table).findByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit Qwen" });
    // SYS-10 renamed the label; SYS-09 now names the field in words with its message.
    fireEvent.change(within(form).getByLabelText("Context window (tokens) it was measured at"), { target: { value: "100" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Check these values: Context window: x.")).toBeTruthy();
    expect(screen.getByRole("form", { name: "Edit Qwen" })).toBeTruthy();
  });
});

describe("SYS-02 — reranker", () => {
  it("is a switch of its own, not a catalog row", async () => {
    render(<ModelsScreen />);
    const box = await screen.findByTestId("reranker-switch");
    expect(box.textContent).toContain("Answer re-ranking: ON");
    const table = screen.getByRole("table");
    expect(within(table).queryByText("Reranker")).toBeNull();
    // positive control: the chat model is still a table row with its controls
    expect(within(table).getByText("Qwen")).toBeTruthy();
    expect(within(table).getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(screen.getByText("1 models · 1 enabled")).toBeTruthy();
  });

  it("turning it off confirms; declining sends nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<ModelsScreen />);
    fireEvent.click(await screen.findByLabelText("Answer re-ranking enabled"));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(api.cp.mock.calls.some(([, init]) => (init as { method?: string } | undefined)?.method)).toBe(false)
    );
  });
});
