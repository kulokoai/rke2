"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

export type RowAction = {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Tooltip — keep each action's own explanation of what it does. */
  title?: string;
  danger?: boolean;
  /** Draw a divider above this item (e.g. to set a destructive action apart). */
  separated?: boolean;
};

/**
 * A row's secondary actions behind one "Manage ▾" button, so a table with
 * several per-row actions keeps them on screen instead of spilling sideways.
 *
 * Positioned `fixed` from the button's rect: tables live in horizontally
 * scrolling wrappers, and an absolutely positioned popover would be clipped
 * by that overflow. Closes on selection, outside click, Escape, scroll and
 * resize. Items keep their own disabled state and tooltip — the menu changes
 * where an action is, never whether it is permitted (the caller only passes
 * actions the user's permissions allow, and the server re-checks anyway).
 */
export function RowActionsMenu({
  label = "Manage",
  items,
  ariaLabel
}: {
  label?: string;
  items: RowAction[];
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const r = buttonRef.current.getBoundingClientRect();
    setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    // First enabled item takes focus, so the menu is keyboard-usable.
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  if (items.length === 0) return null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="k-btn k-btn-secondary k-btn-sm k-rowmenu-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
      >
        {label} ▾
      </button>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          className="k-rowmenu"
          style={pos ? { top: pos.top, right: pos.right } : { visibility: "hidden" }}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={[
                "k-rowmenu-item",
                item.danger ? "is-danger" : "",
                item.separated ? "is-separated" : ""
              ].filter(Boolean).join(" ")}
              disabled={item.disabled}
              title={item.title}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
