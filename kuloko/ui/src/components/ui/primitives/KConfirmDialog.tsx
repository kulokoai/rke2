"use client";

/**
 * WP-UX6-γ — THE confirm dialog. There were 16 `window.confirm` call sites
 * across 8 screens, plus three bespoke `workspaceModal` variants.
 *
 * `window.confirm` is not a styling problem, it is three real defects:
 *   1. it cannot show STRUCTURE — UX2.1a's confirmMemberRemovals needs to
 *      list WHO is being removed, and a native confirm can only concatenate
 *      names into one string;
 *   2. it blocks the event loop, so it cannot be driven by a test without
 *      stubbing a global; and
 *   3. it is unstyleable and unfocusable, so it fails the focus rule by
 *      construction.
 *
 * DESTRUCTIVE IS NOT THE DEFAULT. `tone="danger"` colours the confirm button
 * and nothing else; the focused-on-open control is always CANCEL. On an
 * appliance where the destructive actions are purge, legal-hold release and
 * removing an administrator, the safe button is the one under the return key.
 *
 * Escape cancels. The backdrop cancels. There is no third way out, because a
 * dialog you can dismiss by accident into the "yes" branch is worse than no
 * dialog at all.
 */

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

export function KConfirmDialog({
  open,
  title,
  body,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "neutral",
  busy = false,
  onConfirm,
  onCancel
}: {
  open: boolean;
  title: ReactNode;
  /** Free-form: a sentence, or a list of what is about to change. */
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "neutral" | "danger";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Focus CANCEL on open — see the header. Also gives the dialog focus so
  // Escape is heard without a document-level listener.
  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCancel();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      className="k-ui-dialog__backdrop"
      data-testid="confirm-backdrop"
      onClick={onCancel}
    >
      <div
        className="k-ui-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="k-ui-dialog-title"
        data-testid="confirm-dialog"
        // The backdrop cancels; a click INSIDE the dialog must not.
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="k-ui-dialog__title" id="k-ui-dialog-title">
          {title}
        </h2>
        {body ? <div className="k-ui-dialog__body">{body}</div> : null}
        <div className="k-ui-dialog__actions">
          <button
            type="button"
            ref={cancelRef}
            className="k-ui-btn k-ui-btn--secondary"
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={
              tone === "danger"
                ? "k-ui-btn k-ui-btn--danger"
                : "k-ui-btn k-ui-btn--primary"
            }
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
