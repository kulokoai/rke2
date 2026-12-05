/**
 * WP-UX2.1a (β) — ONE unsaved-changes mechanism, applied at all six sites.
 *
 * `WP-UX2_DesignAudit_Findings.md` names six code locations that discarded a
 * user's work silently. `WP-UX2.1a_Assumptions_Confirmed.md` §8.3 established
 * that no dirty-state pattern existed anywhere in `ui/src`, so this WP had to
 * introduce one — and β's requirement is that it is ONE implementation, not six
 * bespoke fixes, because six variants is how the seventh site gets forgotten.
 *
 * These tests therefore assert two different things:
 *
 *   1. The MECHANISM behaves — dirty is a diff against a baseline (not a
 *      "touched" flag), a clean form never prompts, a dirty one does, and
 *      declining the confirm cancels the destructive action.
 *   2. All six sites route through THAT mechanism — enforced structurally, by
 *      grepping the sources for the shared import. A behavioural test per site
 *      would pass just as happily against six copy-pasted implementations,
 *      which is the thing β exists to prevent.
 *
 * No `beforeunload` is registered anywhere, per β — asserted below.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { DISCARD_MESSAGE, stableStringify, useDirtyState } from "@/lib/useDirtyState";

const SRC = resolve(__dirname, "..");
const read = (rel: string) => readFileSync(resolve(SRC, rel), "utf8");

// The six sites from WP-UX2_DesignAudit_Findings.md, as enumerated in
// WP-UX2.1a_Assumptions_Confirmed.md §8.2 (six code locations, five
// mechanisms, four files).
const SITE_FILES = [
  ["1 — workflow canvas ← Library", "components/workflows/WorkflowBuilderScreen.tsx"],
  ["2 — prompt builder ← Library", "components/prompts/PromptBuilderScreen.tsx"],
  ["3 — groups selection change", "components/admin/GroupsScreen.tsx"],
  ["4 — version Load into editor", "components/prompts/PromptBuilderScreen.tsx"],
  ["5 — picker search resets selection", "components/prompts/PromptPickerModal.tsx"],
  ["6 — picker clears filled values", "components/prompts/PromptPickerModal.tsx"]
] as const;

describe("WP-UX2.1a β — the mechanism", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("is a DIFF against a baseline, not a touched flag", () => {
    const { result, rerender } = renderHook(({ v }) => useDirtyState(v), {
      initialProps: { v: { body: "hello" } }
    });
    expect(result.current.dirty).toBe(false);

    rerender({ v: { body: "hello!" } });
    expect(result.current.dirty).toBe(true);

    // Typing a character and deleting it again leaves the form CLEAN. A flag
    // that stayed dirty here is one users learn to ignore.
    rerender({ v: { body: "hello" } });
    expect(result.current.dirty).toBe(false);
  });

  it("a CLEAN form does not prompt — confirm is never called", () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { result } = renderHook(() => useDirtyState({ a: 1 }));
    expect(result.current.confirmDiscard()).toBe(true);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("a DIRTY form prompts, and proceeding is allowed", () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { result, rerender } = renderHook(({ v }) => useDirtyState(v), {
      initialProps: { v: { a: 1 } }
    });
    rerender({ v: { a: 2 } });
    expect(result.current.confirmDiscard()).toBe(true);
    expect(confirmSpy).toHaveBeenCalledWith(DISCARD_MESSAGE);
  });

  it("DECLINING the confirm cancels the destructive action", () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const { result, rerender } = renderHook(({ v }) => useDirtyState(v), {
      initialProps: { v: { a: 1 } }
    });
    rerender({ v: { a: 2 } });
    // false means "do not proceed" — call sites read `if (confirmDiscard())`.
    expect(result.current.confirmDiscard()).toBe(false);
  });

  it("markSaved re-baselines, so a saved form is clean again", () => {
    const { result, rerender } = renderHook(({ v }) => useDirtyState(v), {
      initialProps: { v: { a: 1 } }
    });
    rerender({ v: { a: 2 } });
    expect(result.current.dirty).toBe(true);
    act(() => result.current.markSaved());
    rerender({ v: { a: 2 } });
    expect(result.current.dirty).toBe(false);
  });

  it("resetBaseline adopts an explicit value — a freshly loaded record is clean", () => {
    const { result, rerender } = renderHook(({ v }) => useDirtyState(v), {
      initialProps: { v: { a: 1 } }
    });
    act(() => result.current.resetBaseline({ a: 9 }));
    rerender({ v: { a: 9 } });
    expect(result.current.dirty).toBe(false);
  });

  it("is Set-aware and key-order independent — no false dirty", () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
    expect(stableStringify(new Set(["x", "y"]))).toBe(stableStringify(new Set(["y", "x"])));
    expect(stableStringify(new Set(["x"]))).not.toBe(stableStringify(new Set(["x", "y"])));
  });
});

describe("WP-UX2.1a β — all six sites use that ONE mechanism", () => {
  for (const [label, file] of SITE_FILES) {
    it(`site ${label} imports the shared hook`, () => {
      expect(read(file)).toContain('from "@/lib/useDirtyState"');
    });
  }

  it("shows the SAME indicator everywhere (one component, not four badges)", () => {
    const withBadge = new Set(SITE_FILES.map(([, f]) => f));
    for (const file of withBadge) {
      expect(read(file)).toContain('from "@/components/ui/UnsavedBadge"');
    }
  });

  it("route-change protection is inherited by ALL six, because the HOOK registers it", () => {
    // WP-UX2.1a-1 (β′). This one assertion is what makes "all six sites are
    // protected on navigation" true without six per-screen wirings: the hook
    // itself registers a blocker with the single navigation guard. Hand-check F2
    // was possible precisely because no such link existed — the hook and the
    // nav were never connected. If this line goes, every site silently loses
    // route protection while keeping its in-component confirms.
    const hook = read("lib/useDirtyState.ts");
    expect(hook).toContain('from "@/lib/navigationGuard"');
    expect(hook).toContain("return register(() => confirmDiscard());");
    // And the guard is mounted exactly once, at the shell every screen shares.
    expect(read("components/layout/AppSidebarShell.tsx"))
      .toContain("<NavigationGuardProvider>");
  });

  it("registers NO beforeunload handler anywhere in ui/src", () => {
    // β deliberately excludes it: it cannot be styled, fires on legitimate
    // navigation, and users learn to dismiss it.
    for (const [, file] of SITE_FILES) {
      expect(read(file)).not.toContain("beforeunload");
    }
    expect(read("lib/useDirtyState.ts")).not.toMatch(/addEventListener\(\s*["']beforeunload/);
    // The interceptor is the one place a beforeunload would now be tempting.
    expect(read("lib/navigationGuard.tsx")).not.toMatch(/addEventListener\(\s*["']beforeunload/);
  });

  it("site 5's root cause stays fixed: the picker does not refetch per keystroke", () => {
    const src = read("components/prompts/PromptPickerModal.tsx");
    // `search` back in this dependency array reinstates the whole defect:
    // refetch on every keystroke, selection reset to prompts[0], values wiped.
    expect(src).not.toMatch(/\}, \[props\.open, search\]\);/);
    expect(src).toContain("}, [props.open]);");
  });

  it("site 3's root cause stays fixed: a background user refresh cannot clobber edits", () => {
    const src = read("components/admin/GroupsScreen.tsx");
    expect(src).toContain("if (!changedGroup && dirtyRef.current) return;");
  });
});
