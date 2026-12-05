/**
 * WP-F1P — the composer's deterministic rules: which search type the words
 * pick, and which capture-time window a phrase means. Both are shown before
 * Send; these tests pin what they show.
 */

import { describe, expect, it } from "vitest";

import { suggestLens } from "@/lib/search/lens";
import { parseTimePhrase } from "@/lib/search/timePhrase";

// Monday 26 Oct 2026, noon, local.
const NOW = new Date(2026, 9, 26, 12, 0);

describe("suggestLens", () => {
  it.each([
    ["show me pictures of skiing", "photos"],
    ["any photos of a yellow van?", "photos"],
    ["CCTV from the Elm St gas station", "photos"],
    ["bodycam footage of the arrest", "photos"],
    ["body-cam clips", "photos"],
    ["Images of the north entrance", "photos"]
  ])("%s -> Photos & video", (text, lens) => {
    expect(suggestLens(text)).toBe(lens);
  });

  // WP-S4: a description of a person, as a detective gives one.
  it.each([
    ["black man with glasses and a beard"],
    ["white female, blonde ponytail, neck tattoo"],
    ["Asian male in his 30s wearing sunglasses"],
    ["photos of a bald man with a scar"] // a description beats the media words
  ])("%s -> Faces", (text) => {
    expect(suggestLens(text)).toBe("faces");
  });

  it.each([
    ["Where was the old man last seen?"], // a question about someone
    ["What did the woman with red hair tell officers"],
    ["summarise the man's statement"], // a person, but not described
    ["the black van on Elm St"] // described, but not a person
  ])("%s -> not Faces", (text) => {
    expect(suggestLens(text)).not.toBe("faces");
  });

  it.each([
    ["Where was the silver van last seen?"],
    ["What did the Oct 18 report say?"], // a date alone is an ordinary question
    ["summarise the photography policy"], // a longer word, not the media word
    ["who took the picturesque route"],
    [""]
  ])("%s -> Ask", (text) => {
    expect(suggestLens(text)).toBe("ask");
  });
});

describe("parseTimePhrase", () => {
  it.each([
    ["photos from Oct 18 evening", "2026-10-18T17:00", "2026-10-18T20:59", "Taken 18 Oct 2026 · 17:00–20:59 · camera clock"],
    ["pictures 18 October between 5 and 9 pm", "2026-10-18T17:00", "2026-10-18T21:00", "Taken 18 Oct 2026 · 17:00–21:00 · camera clock"],
    ["footage 2026-10-18 17:00-21:00", "2026-10-18T17:00", "2026-10-18T21:00", "Taken 18 Oct 2026 · 17:00–21:00 · camera clock"],
    ["photos on Oct 18th, 2025", "2025-10-18T00:00", "2025-10-18T23:59", "Taken 18 Oct 2025 · all day · camera clock"],
    ["cctv yesterday morning", "2026-10-25T06:00", "2026-10-25T11:59", "Taken 25 Oct 2026 · 06:00–11:59 · camera clock"],
    ["video from last night", "2026-10-25T21:00", "2026-10-25T23:59", "Taken 25 Oct 2026 · 21:00–23:59 · camera clock"],
    ["photos taken today after 6pm", "2026-10-26T18:00", "2026-10-26T23:59", "Taken 26 Oct 2026 · 18:00–23:59 · camera clock"],
    ["photos on Oct 18 before 9am", "2026-10-18T00:00", "2026-10-18T08:59", "Taken 18 Oct 2026 · 00:00–08:59 · camera clock"],
    ["pictures Oct 18 around 7pm", "2026-10-18T18:00", "2026-10-18T20:00", "Taken 18 Oct 2026 · 18:00–20:00 · camera clock"],
    ["photos from 9am to 5pm on 3 Oct", "2026-10-03T09:00", "2026-10-03T17:00", "Taken 3 Oct 2026 · 09:00–17:00 · camera clock"]
  ])("%s", (text, from, to, label) => {
    expect(parseTimePhrase(text, NOW)).toEqual({ from, to, label });
  });

  it("a day with no year that would be in the future means last year", () => {
    expect(parseTimePhrase("photos Dec 30", NOW)?.from).toBe("2025-12-30T00:00");
    expect(parseTimePhrase("photos Oct 27", NOW)?.from).toBe("2026-10-27T00:00"); // tomorrow: this year
  });

  it("no day, no window: a time alone is not guessed onto a day", () => {
    expect(parseTimePhrase("photos after 6pm", NOW)).toBeNull();
    expect(parseTimePhrase("pictures of skiing", NOW)).toBeNull();
  });

  it("numbers that are not times are left alone", () => {
    // "5 to 10" with no am/pm, colon or between/from is not an hour range.
    expect(parseTimePhrase("top 5 to 10 photos on Oct 18", NOW)?.label).toBe(
      "Taken 18 Oct 2026 · all day · camera clock"
    );
    // The date itself is never read as a range.
    expect(parseTimePhrase("photos 2026-10-18", NOW)?.to).toBe("2026-10-18T23:59");
  });

  it("an impossible date gives no window", () => {
    expect(parseTimePhrase("photos Feb 30", NOW)).toBeNull();
    expect(parseTimePhrase("photos 2026-13-01", NOW)).toBeNull();
  });
});
