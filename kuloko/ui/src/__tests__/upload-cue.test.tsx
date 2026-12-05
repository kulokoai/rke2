/**
 * WP-C5.1 regression pin — the post-upload compartment cue (C5.1-α),
 * beside the WP-C5 chip pin it mirrors.
 *
 * Three invariants:
 * 1. member=true — the cue names the compartment (locked chip grammar) and
 *    says it WILL appear in the uploader's register; it must NOT claim the
 *    doc is hidden from them (§6.1).
 * 2. member=false — the manager-not-member wording: visible only to members,
 *    "will not appear in your own register" (§6.2, the WP-C3 finding fix).
 * 3. No cue data — renders NOTHING: an uncompartmented upload's row is
 *    exactly the pre-C5.1 row (D8, §6.3).
 */

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { UploadCue } from "@/components/upload/UploadCue";

// WP-AC4a: changed on purpose — the cue carries a LIST of labels.
const KESTREL = { labels: [{ key: "ia-case-kestrel", label: "IA Case — Kestrel" }] };

describe("UploadCue (WP-C5.1)", () => {
  it("member=true: names the compartment, says it appears in their register", () => {
    render(<UploadCue cue={{ ...KESTREL, member: true }} />);
    const chip = screen.getByText("IA Case — Kestrel");
    expect(chip).toBeInTheDocument();
    expect(chip.className).toContain("k-chip"); // locked C5-β grammar
    expect(
      screen.getByText(/it will appear in your document register/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/will not appear in your own register/i)
    ).not.toBeInTheDocument();
  });

  it("member=false: manager-not-member wording (the C3-finding fix)", () => {
    render(<UploadCue cue={{ ...KESTREL, member: false }} />);
    expect(screen.getByText("IA Case — Kestrel")).toBeInTheDocument();
    expect(
      screen.getByText(/visible only to members of IA Case — Kestrel/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/you are not a member, so it will not appear in your own register/i)
    ).toBeInTheDocument();
  });

  it("WP-AC4a: two labels — one chip each; member=false says they do not hold all", () => {
    render(
      <UploadCue
        cue={{
          labels: [
            { key: "hr", label: "Human Resources" },
            { key: "payroll", label: "Payroll" }
          ],
          member: false
        }}
      />
    );
    expect(screen.getByText("Human Resources").className).toContain("k-chip");
    expect(screen.getByText("Payroll").className).toContain("k-chip");
    expect(
      screen.getByText(/visible only to people who hold all of Human Resources and Payroll/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/you do not hold all of them, so it will not appear in your own register/i)
    ).toBeInTheDocument();
  });

  it("no cue: renders nothing at all (D8 — uncompartmented row unchanged)", () => {
    const { container } = render(<UploadCue cue={undefined} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/compartment|tagged|member/i)).not.toBeInTheDocument();
  });
});
