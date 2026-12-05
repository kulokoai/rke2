/**
 * WPA-3 regression pin — the citation chip RENDER path (SourceDrawer).
 *
 * The source object below is copied VERBATIM from a saved conversation
 * message (Cassie, 2026-07-18 21:08 UTC) — the exact data the drawer
 * received in the hand-testing session that reported the chip missing.
 */

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { SourceDrawer } from "@/components/chat/KulokoChatShell";
import type { QuerySource } from "@/lib/types/query";

const SAVED_SOURCE: QuerySource = {
  source: "Expired Procedures Notice.txt",
  freshness: { colour: "red", reason: "Red: expired 2025-01-01" },
  classification: { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" }
};

describe("SourceDrawer citation chips (WPA-3)", () => {
  it("renders the Red freshness chip with the verbatim reason for a stamped source", () => {
    render(
      <SourceDrawer title="Sources" sources={[SAVED_SOURCE]} onClose={() => {}} />
    );
    // classification badge (WP1a-3) and freshness chip (WPA-3) together
    expect(screen.getByText("Unclassified")).toBeInTheDocument();
    const chip = screen.getByText("expired/stale");
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveAttribute("title", "Red: expired 2025-01-01");
    // untracked metadata must not suppress the chips
    expect(screen.getByText("Source not tracked")).toBeInTheDocument();
  });

  it("renders the Amber chip for review-due sources and none for Green", () => {
    render(
      <SourceDrawer
        title="Sources"
        sources={[
          {
            source: "a.txt",
            freshness: { colour: "amber", reason: "Amber: review overdue since 2026-06-17 (interval 30d, last reviewed 2026-05-18)" }
          },
          {
            source: "b.txt",
            freshness: { colour: "green", reason: "Green: reviewed 2026-07-01, next review due 2026-09-29" }
          }
        ]}
        onClose={() => {}}
      />
    );
    expect(screen.getByText("review due")).toBeInTheDocument();
    expect(screen.queryByText(/green/i)).not.toBeInTheDocument();
  });
});
