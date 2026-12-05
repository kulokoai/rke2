"use client";

import { useEffect, useRef } from "react";

/**
 * Narrow-window tables: copies each column's header text onto its body cells
 * as `data-label`, so kuloko-responsive.css can show a table as stacked,
 * labelled rows when its container is too narrow for the columns.
 *
 * Runs after every render (rows change with data) and only touches rows whose
 * cell count matches the header — full-width rows (an edit form or expanded
 * detail with colSpan) are left alone. Labels are presentation only; the
 * table's semantics and the screen-reader reading order are unchanged.
 */
export function useStackedTable<T extends HTMLTableElement = HTMLTableElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const table = ref.current;
    if (!table) return;
    const heads = Array.from(table.querySelectorAll("thead th")).map((th) =>
      (th.textContent ?? "").replace(/[▲▼↑↓]/g, "").trim()
    );
    table.querySelectorAll("tbody tr").forEach((tr) => {
      const cells = Array.from(tr.children) as HTMLElement[];
      if (cells.length !== heads.length) return;
      cells.forEach((cell, i) => {
        if (heads[i]) cell.dataset.label = heads[i];
        else delete cell.dataset.label;
      });
    });
  });
  return ref;
}
