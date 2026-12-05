import { describe, expect, it } from "vitest";
import {
  formatDateDividerLabel,
  formatMessageTime,
  localDayKey
} from "@/lib/chat/timestamps";

const REFERENCE = new Date("2026-05-15T15:42:00");

describe("formatMessageTime", () => {
  it("returns hour:minute for messages from today", () => {
    const result = formatMessageTime(new Date("2026-05-15T09:07:00"), REFERENCE);
    expect(result).toBe("9:07 AM");
  });

  it("returns abbreviated month/day for older messages in the same year", () => {
    const result = formatMessageTime(new Date("2026-03-12T18:30:00"), REFERENCE);
    expect(result).toBe("Mar 12, 6:30 PM");
  });

  it("returns full date including year for messages from prior years", () => {
    const result = formatMessageTime(new Date("2024-12-31T22:05:00"), REFERENCE);
    expect(result).toBe("Dec 31, 2024, 10:05 PM");
  });

  it("returns empty string for invalid input", () => {
    expect(formatMessageTime("not-a-date", REFERENCE)).toBe("");
  });

  it("accepts ISO strings as input", () => {
    expect(formatMessageTime("2026-05-15T11:00:00", REFERENCE)).toBe("11:00 AM");
  });
});

describe("formatDateDividerLabel", () => {
  it("returns Today for the same local day", () => {
    expect(formatDateDividerLabel(new Date("2026-05-15T01:15:00"), REFERENCE)).toBe("Today");
  });

  it("returns Yesterday for the day before", () => {
    expect(formatDateDividerLabel(new Date("2026-05-14T23:59:00"), REFERENCE)).toBe("Yesterday");
  });

  it("returns weekday + long month + day for earlier days in the same year", () => {
    expect(formatDateDividerLabel(new Date("2026-03-12T09:00:00"), REFERENCE)).toBe(
      "Thursday, March 12"
    );
  });

  it("includes the year for dates in prior years", () => {
    expect(formatDateDividerLabel(new Date("2024-12-25T09:00:00"), REFERENCE)).toBe(
      "Wednesday, December 25, 2024"
    );
  });

  it("returns empty string for invalid input", () => {
    expect(formatDateDividerLabel("garbage", REFERENCE)).toBe("");
  });
});

describe("localDayKey", () => {
  it("produces a stable YYYY-MM-DD key in local time", () => {
    expect(localDayKey(new Date("2026-05-15T15:42:00"))).toBe("2026-05-15");
  });

  it("differs across midnight rollover", () => {
    const before = localDayKey(new Date("2026-05-15T23:59:00"));
    const after = localDayKey(new Date("2026-05-16T00:01:00"));
    expect(before).not.toBe(after);
  });

  it("returns empty string for invalid input", () => {
    expect(localDayKey("nope")).toBe("");
  });
});
