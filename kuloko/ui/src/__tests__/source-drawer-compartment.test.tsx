/**
 * WP-C5 regression pin — the compartment chip RENDER path (SourceDrawer),
 * beside the WPA-3 freshness pin it mirrors.
 *
 * Two invariants:
 * 1. A source carrying a server-attached `compartment` field (the viewer
 *    covers it — the covered_compartment_labels chip gate decided that)
 *    renders ONE chip with the compartment's current label.
 * 2. A source WITHOUT the field renders no chip and no placeholder of any
 *    kind — absence is the only shape a non-coverer (or an untagged doc,
 *    indistinguishable by design) ever sees (D4/D3). The UI must not
 *    invent a marker the server withheld.
 */

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { SourceDrawer } from "@/components/chat/KulokoChatShell";
import type { QuerySource } from "@/lib/types/query";

const COVERED_SOURCE: QuerySource = {
  source: "IA_Case_Kestrel_Brief.txt",
  classification: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" },
  freshness: { colour: "green", reason: "Green: reviewed 2026-07-01" },
  // WP-AC4a: changed on purpose — `labels`, a list.
  labels: [{ key: "ia-case-kestrel", label: "IA Case — Kestrel" }]
};

const PLAIN_SOURCE: QuerySource = {
  source: "NVPRS_Morning_Briefing_Day_5_Saturday.pdf",
  classification: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" }
};

describe("SourceDrawer compartment chip (WP-C5)", () => {
  it("renders the chip with the current label for a covered source", () => {
    render(
      <SourceDrawer title="Sources" sources={[COVERED_SOURCE]} onClose={() => {}} />
    );
    const chip = screen.getByText("IA Case — Kestrel");
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveAttribute("title", "Label: IA Case — Kestrel"); // WP-AC4a: changed on purpose
    // locked grammar: same k-chip family as the clearance badge beside it
    expect(chip.className).toContain("k-chip");
    expect(screen.getByText("Protected B")).toBeInTheDocument();
  });

  it("WP-AC4a: renders one chip per label for a two-label source", () => {
    const twoLabels: QuerySource = {
      ...PLAIN_SOURCE,
      labels: [
        { key: "hr", label: "Human Resources" },
        { key: "payroll", label: "Payroll" }
      ]
    };
    render(<SourceDrawer title="Sources" sources={[twoLabels]} onClose={() => {}} />);
    expect(screen.getByLabelText("Label: Human Resources").className).toContain("k-chip");
    expect(screen.getByLabelText("Label: Payroll").className).toContain("k-chip");
  });

  it("renders NO chip and NO placeholder when the field is absent (D4/D3)", () => {
    render(
      <SourceDrawer title="Sources" sources={[PLAIN_SOURCE]} onClose={() => {}} />
    );
    expect(screen.queryByText(/kestrel/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/compartment/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/compartment/i)).not.toBeInTheDocument();
  });
});
