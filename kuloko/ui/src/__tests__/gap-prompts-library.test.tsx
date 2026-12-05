/**
 * UI gap audit (PRM) — Prompt Library.
 *
 * PRM-05 audience line + "for everyone" on shared archive · PRM-06 archive
 * and restore (no hard delete in the UI) · PRM-07 Use → · PRM-19 imported
 * categories, counts, "Created by me" · PRM-24 a useful Preview.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PromptListResponse, PromptTemplateRecord } from "@/lib/api/promptClient";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const authMe = vi.hoisted(() => ({ value: { id: "me" } as { id: string } | null }));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useOptionalAuth: () => (authMe.value ? { me: authMe.value, hasPerm: () => true } : null)
}));

const api = vi.hoisted(() => ({
  listPrompts: vi.fn(),
  deletePromptTemplate: vi.fn(),
  restorePromptTemplate: vi.fn()
}));
vi.mock("@/lib/api/promptClient", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listPrompts: api.listPrompts,
  deletePromptTemplate: api.deletePromptTemplate,
  restorePromptTemplate: api.restorePromptTemplate
}));

import { PromptLibraryScreen } from "@/components/prompts/PromptLibraryScreen";

function rec(over: Partial<PromptTemplateRecord>): PromptTemplateRecord {
  return {
    id: "p", name: "P", description: null, body: "Summarise {incident}.", scope: "org",
    classification: { code: "PA", rank: 1, display_label: "Protected A" },
    category: null, tags: [], packLabel: null,
    variables: [{ name: "incident", type: "text", required: true }],
    tokenKeys: ["incident"], createdById: "other", createdByLabel: "Admin",
    createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-02T00:00:00Z",
    usedCount: 3, lastUsedAt: null, versionCount: 4, isEditable: true,
    ...over
  };
}

const ORG = rec({ id: "o1", name: "Use-of-Force Review", category: "Investigations" });
const SYS = rec({ id: "s1", name: "System Brief", scope: "system", isEditable: false });
const MINE = rec({ id: "m1", name: "My note", scope: "personal", createdById: "me", category: "Drafting" });
const MY_ORG = rec({ id: "m2", name: "My org template", scope: "org", createdById: "me" });

function response(prompts: PromptTemplateRecord[]): PromptListResponse {
  return {
    prompts,
    ceiling: { code: "PB", rank: 2, display_label: "Protected B" },
    can: { use: true, create_personal: true, create_org: true, create_system: false }
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  push.mockReset();
  authMe.value = { id: "me" };
  api.listPrompts.mockReset().mockImplementation(async (input?: { archived?: boolean }) =>
    input?.archived ? response([rec({ id: "x1", name: "Archived one", archivedAt: "2026-10-05T00:00:00Z" })])
      : response([ORG, SYS, MINE, MY_ORG])
  );
  api.deletePromptTemplate.mockReset().mockImplementation(async () => ({ ok: true, archived: true }));
  api.restorePromptTemplate.mockReset().mockImplementation(async () => ORG);
});

describe("PRM-05 — audience", () => {
  it("each card says who sees it", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("Use-of-Force Review");
    const lines = screen.getAllByTestId("prompt-audience").map((n) => n.textContent);
    expect(lines).toContain("Visible to: everyone cleared for Protected A");
    expect(lines).toContain("Visible to: only you");
  });
});

describe("PRM-06 — archive, not delete", () => {
  it("archiving a shared prompt says 'for everyone' and that it can be restored", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("Use-of-Force Review");
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Archive" })[0]);
    const text = screen.getByTestId("archive-confirm-text").textContent ?? "";
    expect(text).toContain("for everyone");
    expect(text).toContain("can be restored");
    expect(text).not.toContain("cannot be undone");
    fireEvent.click(within(screen.getByTestId("archive-confirm-text").parentElement!).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(api.deletePromptTemplate).toHaveBeenCalledWith("o1"));
  });

  it("a personal prompt's confirm does not claim to affect everyone", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("My note");
    const card = screen.getByText("My note").closest(".k-os-app-item") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Archive" }));
    expect(screen.getByTestId("archive-confirm-text").textContent).not.toContain("for everyone");
  });

  it("the Archived view lists restorable prompts and restores them", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("Use-of-Force Review");
    fireEvent.click(screen.getByRole("button", { name: /Archived/ }));
    await screen.findByText("Archived one");
    expect(api.listPrompts).toHaveBeenLastCalledWith(expect.objectContaining({ archived: true }));
    expect(screen.queryByRole("button", { name: "Use →" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(api.restorePromptTemplate).toHaveBeenCalledWith("x1"));
  });

  it("no Archived button for someone who cannot create prompts", async () => {
    api.listPrompts.mockImplementation(async () => ({
      ...response([SYS]),
      can: { use: true, create_personal: false, create_org: false, create_system: false }
    }));
    render(<PromptLibraryScreen />);
    await screen.findByText("System Brief");
    expect(screen.queryByRole("button", { name: /Archived/ })).toBeNull();
  });
});

describe("PRM-07 — Use →", () => {
  it("opens chat with the prompt selected", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("System Brief");
    const card = screen.getByText("System Brief").closest(".k-os-app-item") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Use →" }));
    expect(push).toHaveBeenCalledWith("/chat?prompt=s1");
  });
});

describe("PRM-19 — categories and counts", () => {
  it("offers an imported category and filters on it", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("Use-of-Force Review");
    const select = screen.getByLabelText("Category") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toContain("Investigations");
    fireEvent.change(select, { target: { value: "Investigations" } });
    expect(screen.getByText("Use-of-Force Review")).toBeTruthy();
    expect(screen.queryByText("System Brief")).toBeNull();
  });

  it("puts counts on the scope buttons and 'Created by me' includes org prompts I wrote", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("Use-of-Force Review");
    expect(screen.getByRole("button", { name: "All (4)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "🔵 System (1)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "🏢 Organisation (2)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "👤 Created by me (2)" }));
    expect(screen.getByText("My note")).toBeTruthy();
    expect(screen.getByText("My org template")).toBeTruthy();
    expect(screen.queryByText("Use-of-Force Review")).toBeNull();
    expect(screen.queryByText(/My Prompts/)).toBeNull();
  });
});

describe("PRM-24 — Preview", () => {
  it("shows variables, description, version and audience, with Use and Copy", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("Use-of-Force Review");
    expect(screen.getAllByText(/Used 3 times by all users/).length).toBeGreaterThan(0);
    const card = screen.getByText("Use-of-Force Review").closest(".k-os-app-item") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Preview" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByTestId("preview-variables").textContent).toContain("{incident}");
    expect(dialog.textContent).toContain("Version 4");
    expect(dialog.textContent).toContain("Visible to: everyone cleared for Protected A");
    expect(within(dialog).getByRole("link", { name: "Edit" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Use →" }));
    expect(push).toHaveBeenCalledWith("/chat?prompt=o1");
  });

  it("no Edit inside the preview of a prompt you cannot edit", async () => {
    render(<PromptLibraryScreen />);
    await screen.findByText("System Brief");
    const card = screen.getByText("System Brief").closest(".k-os-app-item") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Preview" }));
    expect(within(screen.getByRole("dialog")).queryByRole("link", { name: "Edit" })).toBeNull();
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Copy as new" })).toBeTruthy();
  });
});
