/**
 * Plain-language help on the set-up and admin screens (Tery, 2026-11-05).
 *
 * 1. The labels explainer states the rule the appliance enforces: a labelled
 *    document reaches ONLY the roles given the label, whichever its kind —
 *    "open" makes the NAME public (anyone may file under it), never the
 *    document (compartments.py assignable_compartments, WP-AC4a decision 2).
 * 2. The panel is open the first time and stays closed once closed.
 * 3. Examples follow the organisation's kind.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return { ...actual, cp: vi.fn(async () => ({})) };
});

import { PageHelp, HelpBody } from "@/components/help/PageHelp";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("page help", () => {
  it("labels: either kind reaches only the label's roles; open only makes the name public", () => {
    const { container } = render(<HelpBody topic="labels" industry="general" />);
    const text = container.textContent ?? "";
    expect(text).toMatch(/reaches only the roles given that topic/);
    expect(text).toMatch(/only HR then sees it/);
    expect(text).not.toMatch(/Anyone who holds the level sees the document/);
  });

  it("is open the first time, and stays closed once closed", () => {
    const { container, unmount } = render(<PageHelp topic="levels" industry="police" />);
    const details = container.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(true);
    details.open = false;
    fireEvent(details, new Event("toggle"));
    unmount();
    const again = render(<PageHelp topic="levels" industry="police" />);
    expect((again.container.querySelector("details") as HTMLDetailsElement).open).toBe(false);
  });

  it("examples follow the organisation's kind", () => {
    render(<HelpBody topic="levels" industry="police" />);
    expect(screen.getByText("In a police service")).toBeTruthy();
    expect(screen.getAllByText(/Protected C/).length).toBeGreaterThan(0);
    cleanup();
    render(<HelpBody topic="levels" industry="general" />);
    expect(screen.getByText("For example")).toBeTruthy();
    expect(screen.queryByText(/Protected C/)).toBeNull();
  });
});
