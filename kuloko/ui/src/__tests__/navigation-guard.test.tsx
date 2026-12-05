/**
 * WP-UX2.1a-1 (β′) — the unsaved-changes confirm must fire on a ROUTE CHANGE.
 *
 * THIS FILE IS THE GAP THAT LET F2 SHIP. WP-UX2.1a added 38 vitest specs and
 * every one passed while an administrator lost ticked permissions by clicking
 * the left nav. The specs asserted the hook (`useDirtyState`) and the badge
 * (`UnsavedBadge`); **nothing asserted navigation**, so nothing noticed that no
 * code path connected the two.
 *
 * So these tests deliberately go through a real anchor click on a real
 * `<Link>`-shaped element inside the real provider — not through the hook's API.
 * Asserting `confirmDiscard()` returns false would reproduce exactly the blind
 * spot being fixed.
 *
 * Acceptance lines 5–9 of docs/WP-UX2.1a-1_Remediation_Kickoff.md.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { NavigationGuardProvider } from "@/lib/navigationGuard";
import { useDirtyState } from "@/lib/useDirtyState";
import { UnsavedBadge } from "@/components/ui/UnsavedBadge";

/**
 * A minimal stand-in for any screen that tracks dirty state, mounted inside the
 * provider next to a nav anchor — the exact arrangement of AppSidebarShell.
 * `<a href>` is what `next/link` renders, and the guard intercepts on the
 * anchor, so this is faithful without pulling the Next router into jsdom.
 */
function Harness({
  onNavigate = () => {},
  initial = "saved"
}: {
  onNavigate?: () => void;
  initial?: string;
}) {
  // The provider must be an ANCESTOR of the component calling useDirtyState —
  // exactly as AppSidebarShell wraps {children}. Calling the hook in the same
  // component that renders the provider gets the permissive default context
  // and silently guards nothing.
  return (
    <NavigationGuardProvider>
      <HarnessInner onNavigate={onNavigate} initial={initial} />
    </NavigationGuardProvider>
  );
}

function HarnessInner({
  onNavigate,
  initial
}: {
  onNavigate: () => void;
  initial: string;
}) {
  const [value, setValue] = useState(initial);
  const { dirty, markSaved } = useDirtyState({ value });
  return (
    <>
      <a
        href="/admin/groups"
        onClick={(e) => {
          // Stands in for next/link's own handler: if the guard cancelled the
          // click, this must never run. `defaultPrevented` is how a real Link
          // behaves too.
          if (e.defaultPrevented) return;
          e.preventDefault();
          onNavigate();
        }}
      >
        Groups &amp; Permissions
      </a>
      <input aria-label="field" value={value} onChange={(e) => setValue(e.target.value)} />
      <button type="button" onClick={markSaved}>Save</button>
      <UnsavedBadge dirty={dirty} />
    </>
  );
}

const navLink = () => screen.getByText("Groups & Permissions");
const field = () => screen.getByLabelText("field");
const badge = () => screen.queryByTestId("unsaved-badge");
const makeDirty = async () => {
  fireEvent.change(field(), { target: { value: "edited" } });
  await waitFor(() => expect(badge()).toBeTruthy());
};

describe("WP-UX2.1a-1 β′ — route changes are intercepted", () => {
  beforeEach(() => vi.restoreAllMocks());

  // ── line 7: the clean case, which is what makes the warning worth having ──
  it("CLEAN form: clicking the nav navigates with NO prompt", async () => {
    const onNavigate = vi.fn();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Harness onNavigate={onNavigate} />);

    fireEvent.click(navLink());
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  // ── line 5: dirty + confirm => navigation proceeds ────────────────────────
  it("DIRTY form: clicking the nav prompts, and confirming discards and navigates", async () => {
    const onNavigate = vi.fn();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Harness onNavigate={onNavigate} />);
    await makeDirty();

    fireEvent.click(navLink());
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  // ── line 5: dirty + decline => navigation CANCELLED, edit preserved ───────
  it("DIRTY form: declining CANCELS the navigation and preserves the edit", async () => {
    const onNavigate = vi.fn();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Harness onNavigate={onNavigate} />);
    await makeDirty();

    fireEvent.click(navLink());
    expect(onNavigate).not.toHaveBeenCalled();
    expect((field() as HTMLInputElement).value).toBe("edited");
    expect(badge()).toBeTruthy();
  });

  it("after saving, the nav stops prompting again", async () => {
    const onNavigate = vi.fn();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Harness onNavigate={onNavigate} />);
    await makeDirty();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(badge()).toBeNull());

    fireEvent.click(navLink());
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("does not intercept modified clicks (open in new tab keeps working)", async () => {
    const onNavigate = vi.fn();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Harness onNavigate={onNavigate} />);
    await makeDirty();

    fireEvent.click(navLink(), { metaKey: true });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("unregisters on unmount — a closed screen cannot block later navigation", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { unmount } = render(<Harness />);
    await makeDirty();
    unmount();

    // A fresh, clean tree must navigate freely.
    const onNavigate = vi.fn();
    render(<Harness onNavigate={onNavigate} />);
    fireEvent.click(navLink());
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  // ── β's standing prohibition ──────────────────────────────────────────────
  it("registers NO beforeunload handler", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    render(<Harness />);
    await makeDirty();
    expect(addSpy.mock.calls.map((c) => c[0])).not.toContain("beforeunload");
  });
});

/**
 * Line 6 — the new-group path, which is the exact failure the sheet recorded:
 * `+` creates the group immediately, the permission ticks are a SEPARATE write,
 * so a new group is the case most likely to lose work and the one a new
 * administrator hits first.
 */
describe("WP-UX2.1a-1 β′ — the new-group path (sheet step 10)", () => {
  const NEW_ID = "99999999-9999-9999-9999-999999999999";
  beforeEach(() => vi.restoreAllMocks());

  it("ticking permissions on a freshly created group blocks the nav", async () => {
    // Simulates: group created (clean baseline captured), then ticks applied.
    function NewGroupHarness({ onNavigate }: { onNavigate: () => void }) {
      return (
        <NavigationGuardProvider>
          <NewGroupInner onNavigate={onNavigate} />
        </NavigationGuardProvider>
      );
    }

    function NewGroupInner({ onNavigate }: { onNavigate: () => void }) {
      const [slugs, setSlugs] = useState<Set<string>>(new Set());
      const { dirty, resetBaseline } = useDirtyState({ groupId: NEW_ID, slugs });
      return (
        <>
          <button type="button" onClick={() => resetBaseline({ groupId: NEW_ID, slugs })}>
            created
          </button>
          <button
            type="button"
            onClick={() => setSlugs((prev) => new Set(prev).add("query.run"))}
          >
            tick query.run
          </button>
          <a
            href="/prompts"
            onClick={(e) => {
              if (e.defaultPrevented) return;
              e.preventDefault();
              onNavigate();
            }}
          >
            Prompt Library
          </a>
          <UnsavedBadge dirty={dirty} />
        </>
      );
    }

    const onNavigate = vi.fn();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<NewGroupHarness onNavigate={onNavigate} />);

    // the group exists and nothing is pending yet
    fireEvent.click(screen.getByRole("button", { name: "created" }));
    await waitFor(() => expect(screen.queryByTestId("unsaved-badge")).toBeNull());

    // now tick a permission — an unsaved, separate write
    fireEvent.click(screen.getByRole("button", { name: "tick query.run" }));
    await waitFor(() => expect(screen.getByTestId("unsaved-badge")).toBeTruthy());

    // THE assertion: leaving via the nav must warn, and declining must hold
    fireEvent.click(screen.getByText("Prompt Library"));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId("unsaved-badge")).toBeTruthy();
  });
});
