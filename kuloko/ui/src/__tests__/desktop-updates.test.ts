/**
 * The desktop app tells its user about updates while it runs
 * (windows-client/app/src/shell/updates.ts, updateDecision.ts,
 * UpdateBanner.tsx). Tested here because the client has no JS test runner of
 * its own (desktop-shell.test.ts has the same arrangement).
 *
 * The decision only: the banner cannot render under this runner (the app's
 * modules resolve the app's React 19, this renderer is ui's React 18). It
 * was checked by eye in the running app.
 */

import { describe, expect, it } from "vitest";

import { newerInstaller, sameBuild } from "../../../windows-client/app/src/shell/updateDecision";

const own = { id: "2463bed", date: "2026-11-08T16:00:00Z" };
const offered = (build: string | null, uploaded_at = "2026-11-09T09:00:00Z") => ({
  available: true,
  filename: `Kuloko QA_0.1.0_x64-setup_b${build}.exe`,
  size: 6_000_000,
  build,
  uploaded_at,
});

describe("is the appliance's installer newer than this app?", () => {
  it("a different build uploaded after this one was built: yes (positive control)", () => {
    expect(newerInstaller(offered("9f0e588"), own)).toBe(true);
  });

  it("the same build, even with a longer short id: no", () => {
    expect(newerInstaller(offered("2463bed"), own)).toBe(false);
    expect(newerInstaller(offered("2463bedf1"), own)).toBe(false);
    expect(sameBuild("2463bed", "2463BEDF1")).toBe(true);
  });

  it("a dirty build is not the clean one", () => {
    expect(sameBuild("2463bed-dirty", "2463bed")).toBe(false);
    expect(newerInstaller(offered("2463bed"), { ...own, id: "2463bed-dirty" })).toBe(true);
  });

  it("uploaded before this app was built: no (older, or a developer's own build)", () => {
    expect(newerInstaller(offered("9f0e588", "2026-11-08T15:00:00Z"), own)).toBe(false);
  });

  it("nothing to compare: no prompt", () => {
    expect(newerInstaller(offered(null), own)).toBe(false);                       // name without a build
    expect(newerInstaller(offered("9f0e588"), { id: null, date: null })).toBe(false); // unstamped build
    expect(newerInstaller(offered("9f0e588"), { id: "src-0123abcdef", date: null })).toBe(false);
    expect(newerInstaller({ available: false }, own)).toBe(false);
    expect(newerInstaller(null, own)).toBe(false);
  });

  it("no upload date: a different build still counts", () => {
    expect(newerInstaller({ ...offered("9f0e588"), uploaded_at: null }, own)).toBe(true);
  });
});

