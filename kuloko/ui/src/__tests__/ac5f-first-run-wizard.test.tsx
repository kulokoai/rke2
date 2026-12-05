/**
 * WP-AC5F-1 — the first-run wizard reads as a wizard (Tery's click test,
 * 2026-11-05): numbered steps with "Step N of 6", the re-run starts at
 * Organisation (the name is editable), choosing a kind of organisation only
 * selects it — Next moves on — and a finished step can be clicked to go back.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return {
    ...actual,
    cp: vi.fn(async (path: string) => {
      if (path === "/api/appliance/starter-packs")
        return { packs: [{ id: "police", name: "Police service", description: "d", restricted_cases: true }] };
      if (path === "/api/appliance/starter-packs/police")
        return {
          id: "police", name: "Police service", description: "d", restricted_cases: true,
          levels: [{ code: "UNCLASSIFIED", display_label: "Unclassified", hidden: false }],
          labels: [], roles: [], case_types: [], custodian_role: null
        };
      if (path === "/api/appliance/profile") return { organisation_name: "Northfield Police Service" };
      if (path === "/api/users") return { users: [] };
      return {};
    })
  };
});

import { FirstRunWizard } from "@/components/setup/FirstRunWizard";

afterEach(() => cleanup());

describe("first-run wizard", () => {
  it("re-run starts at Organisation with the saved name editable, and says Step 1 of 6", async () => {
    render(<FirstRunWizard rerun />);
    const name = (await screen.findByLabelText(/Organisation name/)) as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe("Northfield Police Service"));
    expect(screen.getByText(/Step 1 of 6/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(push).toHaveBeenCalledWith("/admin/organisation");
  });

  it("choosing a kind only selects it; Next moves on; a finished step takes you back", async () => {
    render(<FirstRunWizard rerun />);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    expect(screen.getByText(/Step 2 of 6/)).toBeTruthy();
    const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click((await screen.findByText("Police service")).closest("button") as HTMLElement);
    await waitFor(() => expect(next.disabled).toBe(false));
    expect(screen.getByText(/Step 2 of 6/)).toBeTruthy(); // selecting did not advance
    fireEvent.click(next);
    expect(screen.getByText(/Step 3 of 6/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Organisation/ }));
    expect(screen.getByText(/Step 1 of 6/)).toBeTruthy();
  });
});
