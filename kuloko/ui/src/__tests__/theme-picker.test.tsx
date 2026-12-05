import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

// The theme picker used to disable every swatch until the save round-trip
// finished — 10-15 s on a slow appliance. The colour applies instantly; the
// save runs behind it, serialised, and the LATEST pick is what is stored.

const saved: string[] = [];
let release: (() => void) | null = null;

vi.mock("@/lib/api/userPreferenceClient", () => ({
  getUserPreferenceClient: vi.fn(async () => ({ themeColor: "slate" })),
  patchUserPreferenceClient: vi.fn(
    (input: { themeColor: string }) =>
      new Promise<void>((resolve) => {
        saved.push(input.themeColor);
        release = resolve;
      })
  )
}));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useSession: () => ({ status: "authenticated", data: null })
}));

import { ThemeColorProvider } from "@/components/providers/ThemeColorProvider";
import { ProfileThemePanel } from "@/components/profile/ProfileThemePanel";

function button(label: string) {
  return screen.getByText(label).closest("button") as HTMLButtonElement;
}

describe("theme picker", () => {
  it("stays enabled while saving, applies instantly, and stores the last pick", async () => {
    render(
      <ThemeColorProvider>
        <ProfileThemePanel />
      </ThemeColorProvider>
    );
    // Initial preference load.
    await act(async () => {});

    fireEvent.click(button("Emerald"));
    expect(document.documentElement.dataset.themeColor).toBe("emerald");
    // A save is in flight — the picker must not be locked.
    expect(button("Violet").disabled).toBe(false);

    // Two more picks while the first save is still running.
    fireEvent.click(button("Violet"));
    fireEvent.click(button("Rose"));
    expect(document.documentElement.dataset.themeColor).toBe("rose");
    expect(saved).toEqual(["emerald"]); // serialised: one in flight

    // Finish the first save: the NEXT save is the latest pick, Violet skipped.
    await act(async () => {
      release?.();
    });
    expect(saved).toEqual(["emerald", "rose"]);
    await act(async () => {
      release?.();
    });
    expect(saved).toEqual(["emerald", "rose"]);
  });
});
