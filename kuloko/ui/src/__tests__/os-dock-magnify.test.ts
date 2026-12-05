import { describe, expect, it } from "vitest";
import {
  DOCK_GAP_PX,
  DOCK_PAD_PX,
  DOCK_SLOT_PX,
  dockHoverIndexFromY,
  dockMagnify,
  dockNamedIndex
} from "@/lib/chrome/dockMagnify";

describe("dock magnification", () => {
  it("is 1 when the pointer is away, and peaks on the hovered icon", () => {
    expect(dockMagnify(0, null)).toBe(1);
    expect(dockMagnify(4, 0)).toBe(1);
    expect(dockMagnify(2, 2)).toBeGreaterThan(1.5);
  });

  it("interpolates neighbors so rolling across icons is continuous", () => {
    const left = dockMagnify(1, 1.0);
    const mid = dockMagnify(1, 1.4);
    const right = dockMagnify(2, 1.4);
    expect(mid).toBeLessThan(left);
    expect(mid).toBeGreaterThan(1);
    expect(right).toBeGreaterThan(1);
    expect(dockNamedIndex(1.4)).toBe(1);
    expect(dockNamedIndex(1.6)).toBe(2);
  });

  it("maps pointer Y onto a slot index without using live tray height", () => {
    const chatY =
      DOCK_PAD_PX + 2 * (DOCK_SLOT_PX + DOCK_GAP_PX) + DOCK_SLOT_PX / 2;
    expect(dockHoverIndexFromY(chatY, 0, 4)).toBe(2);
    expect(dockHoverIndexFromY(30, 0, 1)).toBe(0);
  });
});
