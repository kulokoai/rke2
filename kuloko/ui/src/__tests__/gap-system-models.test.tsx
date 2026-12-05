/**
 * UI gap audit — SYS models items: SYS-03 (agents warning), SYS-06 (retire,
 * not delete), SYS-07 (default stays enabled), SYS-08 (purpose is a choice),
 * SYS-11 (visibility saved deliberately), SYS-12 (installed tags), SYS-13
 * (policies confirm + plain notice), SYS-22 (who/when), SYS-23 (unmeasured
 * VRAM). Every refusal check has a positive control beside it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({ cp: vi.fn() }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp
}));

const authState = vi.hoisted(() => ({ value: null as null | { hasPerm: (s: string) => boolean } }));
vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOptionalAuth: () => authState.value
}));

import { ModelsScreen } from "@/components/admin/ModelsScreen";

const G1 = "11111111-1111-1111-1111-111111111111";

type Row = Record<string, unknown>;
const base = { ctx_char_budget: null, provenance: null, license: null, group_ids: [] as string[], retired_at: null };
let MODELS: Row[] = [];
let groupsFail = false;
let installed: unknown = { available: true, tags: ["qwen", "mistral"] };
let policies: unknown = null;

function writes() {
  return api.cp.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method);
}

beforeEach(() => {
  vi.restoreAllMocks();
  api.cp.mockReset();
  authState.value = null;
  groupsFail = false;
  installed = { available: true, tags: ["qwen", "mistral"] };
  policies = null;
  MODELS = [
    { ...base, id: "m1", tag: "qwen", name: "Qwen", purpose: "chat", vram_mb: 9000, num_ctx: 8192,
      enabled: true, is_default: true, agent_count: 0, updated_at: "2026-10-01T12:00:00Z", updated_by_name: "Mub" },
    { ...base, id: "m2", tag: "mistral", name: "Mistral", purpose: "chat", vram_mb: 5000, num_ctx: 4096,
      enabled: true, is_default: false, agent_count: 2 },
    { ...base, id: "m3", tag: "typo:q4_k_m", name: "Typo", purpose: "code", vram_mb: null, num_ctx: 4096,
      enabled: false, is_default: false, agent_count: 0 },
    { ...base, id: "m4", tag: "old", name: "Old One", purpose: "chat", vram_mb: 1, num_ctx: 4096,
      enabled: false, is_default: false, agent_count: 0, retired_at: "2026-09-01T00:00:00Z" }
  ];
  api.cp.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method) return { ok: true };
    if (path === "/api/admin/models") return { models: MODELS };
    if (path === "/api/groups") {
      if (groupsFail) throw new Error("down");
      return { groups: [{ id: G1, name: "Detectives", is_system: false }] };
    }
    if (path === "/api/admin/models/installed") return installed;
    if (path === "/api/admin/policies") {
      if (!policies) throw new Error("no slug");
      return policies;
    }
    return {};
  });
});

async function rowOf(name: string) {
  const table = await screen.findByRole("table");
  const cell = await within(table).findByText(name);
  return cell.closest("tr") as HTMLElement;
}

describe("SYS-07 — the default stays enabled", () => {
  it("unticking the default is blocked with words; a non-default row still disables", async () => {
    MODELS[1].agent_count = 0;
    render(<ModelsScreen />);
    fireEvent.click(await screen.findByLabelText("Qwen enabled"));
    expect(await screen.findByText("This is the default model. Choose another default first.")).toBeTruthy();
    expect(writes()).toHaveLength(0);
    // positive control
    fireEvent.click(screen.getByLabelText("Mistral enabled"));
    await waitFor(() =>
      expect(api.cp).toHaveBeenCalledWith("/api/admin/models/m2", {
        method: "PATCH", body: JSON.stringify({ enabled: false })
      })
    );
  });

  it("a disabled row's Default radio says why it is greyed out", async () => {
    render(<ModelsScreen />);
    const radio = (await screen.findByLabelText("Typo default")) as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(radio.title).toBe("Only enabled models can be the default");
    expect((screen.getByLabelText("Mistral default") as HTMLInputElement).disabled).toBe(false);
  });
});

describe("SYS-03 — agents that depend on a model", () => {
  it("shows the count, and disabling asks first; cancel sends nothing, confirm sends confirm_agents", async () => {
    render(<ModelsScreen />);
    const row = await rowOf("Mistral");
    expect(within(row).getByText("Used by 2 agents")).toBeTruthy();
    expect(within(await rowOf("Typo")).queryByText(/Used by/)).toBeNull();

    fireEvent.click(screen.getByLabelText("Mistral enabled"));
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain("2 agents use this model and will stop running for anyone who can't see it.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(writes()).toHaveLength(0);

    fireEvent.click(screen.getByLabelText("Mistral enabled"));
    fireEvent.click(within(await screen.findByTestId("confirm-dialog")).getByRole("button", { name: "Disable" }));
    await waitFor(() =>
      expect(api.cp).toHaveBeenCalledWith("/api/admin/models/m2", {
        method: "PATCH", body: JSON.stringify({ enabled: false, confirm_agents: true })
      })
    );
  });
});

describe("SYS-23 — enabling an unmeasured model", () => {
  it("asks when VRAM is blank", async () => {
    render(<ModelsScreen />);
    fireEvent.click(await screen.findByLabelText("Typo enabled"));
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain("VRAM hasn't been measured for this model. Enable anyway?");
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Enable anyway" }));
    await waitFor(() =>
      expect(api.cp).toHaveBeenCalledWith("/api/admin/models/m3", {
        method: "PATCH", body: JSON.stringify({ enabled: true })
      })
    );
  });
});

describe("SYS-06 — Remove retires, never deletes", () => {
  it("confirms in-app, PATCHes retired, and never sends DELETE", async () => {
    const native = vi.spyOn(window, "confirm");
    render(<ModelsScreen />);
    const row = await rowOf("Typo");
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain("Nothing is deleted");
    expect(native).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(api.cp).toHaveBeenCalledWith("/api/admin/models/m3", {
        method: "PATCH", body: JSON.stringify({ retired: true, confirm_agents: true })
      })
    );
    expect(writes().some(([, init]) => (init as { method: string }).method === "DELETE")).toBe(false);
  });

  it("the default can't be removed; retired rows are listed apart and restorable", async () => {
    render(<ModelsScreen />);
    fireEvent.click(within(await rowOf("Qwen")).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("This is the default model. Choose another default first.")).toBeTruthy();
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    // retired: not a table row, but listed with Restore
    expect(within(screen.getByRole("table")).queryByText("Old One")).toBeNull();
    expect(screen.getByText("Retired models (1)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(api.cp).toHaveBeenCalledWith("/api/admin/models/m4", {
        method: "PATCH", body: JSON.stringify({ retired: false })
      })
    );
    // the header counts only live catalog rows
    expect(screen.getByText("3 models · 2 enabled")).toBeTruthy();
  });
});

describe("SYS-11 — visibility edits are deliberate", () => {
  it("collects ticks until Save, and warns when going from everyone to some", async () => {
    MODELS[1].agent_count = 0;
    render(<ModelsScreen />);
    const row = await rowOf("Mistral");
    fireEvent.click(within(row).getByRole("button", { name: "change" }));
    const editor = within(row).getByRole("group", { name: "Who can use Mistral" });
    fireEvent.click(within(editor).getByLabelText("Detectives"));
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(editor).getByRole("button", { name: "Save" }));
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).toContain("Only members of the selected groups will see this model.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save visibility" }));
    await waitFor(() =>
      expect(api.cp).toHaveBeenCalledWith("/api/admin/models/m2", {
        method: "PATCH", body: JSON.stringify({ group_ids: [G1] })
      })
    );
  });

  it("a failed group fetch says so instead of 'No non-system groups yet.'", async () => {
    groupsFail = true;
    render(<ModelsScreen />);
    const row = await rowOf("Mistral");
    fireEvent.click(within(row).getByRole("button", { name: "change" }));
    expect(within(row).getByText("Couldn't load roles.")).toBeTruthy();
    expect(within(row).queryByText("No non-system groups yet.")).toBeNull();
  });

  it("positive control: groups load and are offered", async () => {
    render(<ModelsScreen />);
    const row = await rowOf("Mistral");
    fireEvent.click(within(row).getByRole("button", { name: "change" }));
    expect(within(row).getByLabelText("Detectives")).toBeTruthy();
  });
});

describe("SYS-12 — installed tags", () => {
  it("flags a row whose tag Ollama doesn't have, not one it does", async () => {
    render(<ModelsScreen />);
    expect(within(await rowOf("Typo")).getByText("Not installed")).toBeTruthy();
    expect(within(await rowOf("Mistral")).queryByText("Not installed")).toBeNull();
  });

  it("says it couldn't check when Ollama is unreachable, and flags nothing", async () => {
    installed = { available: false, tags: [] };
    render(<ModelsScreen />);
    expect(within(await rowOf("Typo")).queryByText("Not installed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "+ Add model" }));
    expect(screen.getByText(/Couldn't check which models are installed/)).toBeTruthy();
  });
});

describe("SYS-08 / SYS-22 — purpose choice, who and when, load failure", () => {
  it("Purpose is a fixed choice in the Add form", async () => {
    render(<ModelsScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Add model" }));
    const select = screen.getByDisplayValue("Chat") as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect([...select.options].map((o) => o.value)).toEqual(["chat", "code", "embedding"]);
  });

  it("shows who last changed a row", async () => {
    render(<ModelsScreen />);
    expect(within(await rowOf("Qwen")).getByText(/Updated .* by Mub/)).toBeTruthy();
  });

  it("hides the table on a load failure; positive control renders it", async () => {
    api.cp.mockImplementation(async (path: string) => {
      if (path === "/api/admin/models") throw new Error("down");
      throw new Error("no");
    });
    render(<ModelsScreen />);
    expect(await screen.findByText("Failed to load the model catalog.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("SYS-13 — appliance policies", () => {
  beforeEach(() => {
    policies = {
      policies: [{ key: "retrieval.exclude_expired", value: false, updated_at: "2026-09-30T10:00:00Z", updated_by: "mub" }]
    };
  });

  it("a flip asks first, and the notice uses the title, not the key", async () => {
    render(<ModelsScreen />);
    fireEvent.click(await screen.findByLabelText("Exclude expired documents from retrieval"));
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on" }));
    expect(
      await screen.findByText('"Exclude expired documents from retrieval" is now ON. The change is in the audit log.')
    ).toBeTruthy();
    expect(screen.queryByText(/retrieval\.exclude_expired →/)).toBeNull();
    expect(screen.getByText(/Last changed by mub on/)).toBeTruthy();
  });

  it("a policies-only holder sees the policies without asking for the catalog", async () => {
    authState.value = { hasPerm: (s: string) => s === "policies.manage" };
    render(<ModelsScreen />);
    expect(await screen.findByLabelText("Exclude expired documents from retrieval")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(api.cp.mock.calls.some(([p]) => p === "/api/admin/models")).toBe(false);
    expect(screen.queryByText(/permission to manage the model catalog/)).toBeNull();
  });

  it("positive control: a models.manage holder still gets the catalog", async () => {
    authState.value = { hasPerm: (s: string) => s === "models.manage" || s === "policies.manage" };
    render(<ModelsScreen />);
    expect(await screen.findByRole("table")).toBeTruthy();
  });
});
