"use client";

/**
 * WP-UX2.1a (UX2.1a-β) — THE unsaved-changes mechanism. One implementation,
 * applied at all six sites `docs/WP-UX2_DesignAudit_Findings.md` names as
 * discarding a user's work silently. Not six bespoke fixes: six variants is
 * how the seventh site gets forgotten.
 *
 * `WP-UX2.1a_Assumptions_Confirmed.md` §8.3 established that no dirty-state
 * pattern existed anywhere in `ui/src` — grepping isDirty / dirty / unsaved /
 * beforeunload / hasChanges / pendingChanges returned zero hits outside tests.
 * The workflow builder has save/reopen semantics but tracks no baseline to
 * diff against, so there was nothing to reuse. This introduces it.
 *
 * SHAPE, and the reasons for it:
 *
 *  - `dirty` is a DIFF against a captured baseline, not a "user touched
 *    something" flag. Typing a character and deleting it again leaves the form
 *    clean, which is the only version of this that people don't learn to
 *    ignore.
 *  - `confirmDiscard()` guards DESTRUCTIVE NAVIGATION ONLY — cancel, close,
 *    navigate away, overwrite. Never every interaction. It returns `true` when
 *    it is safe to proceed (nothing to lose, or the user said discard), so
 *    call sites read `if (confirmDiscard()) { ...destroy... }`.
 *  - NO `beforeunload` handler, per β. It cannot be styled, it fires on
 *    legitimate navigation, and users learn to dismiss it — which makes it
 *    worse than nothing.
 *  - The message lives HERE, once. A per-site wording is how six variants
 *    creep back in.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigationGuard } from "@/lib/navigationGuard";

export const DISCARD_MESSAGE =
  "You have unsaved changes. Leave without saving and discard them?";

/**
 * Order-independent, Set-aware serialisation. The screens using this hold
 * `Set`s of ids (GroupsScreen) and object graphs whose key order is not
 * stable (the workflow definition), and a naive JSON.stringify would report
 * those as changed when they are not — a dirty flag that cries wolf is worse
 * than no dirty flag.
 */
export function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (v: unknown): unknown => {
    if (v instanceof Set) return { __set: Array.from(v).map(walk).sort(cmp) };
    if (v instanceof Map) {
      return { __map: Array.from(v.entries()).map(([k, x]) => [walk(k), walk(x)]).sort(cmp) };
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      if (seen.has(v as object)) return "[circular]";
      seen.add(v as object);
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        out[k] = walk((v as Record<string, unknown>)[k]);
      }
      return out;
    }
    return v;
  };
  const cmp = (a: unknown, b: unknown) =>
    JSON.stringify(a) < JSON.stringify(b) ? -1 : 1;
  return JSON.stringify(walk(value)) ?? "";
}

export interface DirtyState {
  /** The current value differs from the captured baseline. */
  dirty: boolean;
  /** Re-capture the baseline from the CURRENT value — call after a save. */
  markSaved: () => void;
  /**
   * Re-capture the baseline from an explicit value — call when a screen
   * deliberately replaces its contents (a fresh load, a different record).
   */
  resetBaseline: (next: unknown) => void;
  /**
   * `true` when it is safe to destroy the current edits: either nothing is
   * dirty, or the user confirmed. `false` means the caller must not proceed.
   * Optionally takes a site-specific message for overwrite-in-place cases
   * where "leave" is the wrong verb.
   */
  confirmDiscard: (message?: string) => boolean;
  /**
   * Live `dirty` readable from inside an effect without adding it to the
   * dependency array — needed where an effect must not clobber unsaved edits
   * but must not re-run when dirtiness changes either.
   */
  dirtyRef: React.MutableRefObject<boolean>;
}

export function useDirtyState(current: unknown): DirtyState {
  const snapshot = stableStringify(current);
  const [baseline, setBaseline] = useState<string>(snapshot);

  // The freshest snapshot, readable from callbacks and effects.
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const dirty = snapshot !== baseline;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const markSaved = useCallback(() => setBaseline(snapshotRef.current), []);
  const resetBaseline = useCallback(
    (next: unknown) => setBaseline(stableStringify(next)),
    []
  );

  const confirmDiscard = useCallback((message?: string) => {
    if (!dirtyRef.current) return true;
    // window.confirm is this codebase's existing idiom for a destructive
    // confirm (GroupsScreen's deleteGroup). Deliberately NOT beforeunload.
    if (typeof window === "undefined") return true;
    return window.confirm(message ?? DISCARD_MESSAGE);
  }, []);

  // WP-UX2.1a-1 (β′) — THE fix for hand-check F2. Registering here, in the
  // hook, is what makes route-change protection automatic: every screen that
  // tracks dirty state gets it without touching the screen. Wiring it per-site
  // is how the seventh site gets forgotten, which is the same argument that
  // made this hook shared in the first place.
  //
  // Registered ONLY while dirty, so a clean form never reaches the confirm and
  // the listener short-circuits on an empty registry.
  const { register } = useNavigationGuard();
  useEffect(() => {
    if (!dirty) return;
    return register(() => confirmDiscard());
  }, [dirty, register, confirmDiscard]);

  return { dirty, markSaved, resetBaseline, confirmDiscard, dirtyRef };
}
