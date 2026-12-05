/**
 * RELEASING.md §2 — the desktop's minimum-API-level check, and the levels
 * declared across the repo staying consistent.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { REQUIRED_API_LEVEL, judgeApplianceVersion } from "@/lib/apiCompat";

const REPO = resolve(__dirname, "../../..");

function levelIn(file: string, pattern: RegExp): number {
  const m = pattern.exec(readFileSync(resolve(REPO, file), "utf8"));
  if (!m) throw new Error(`no API level found in ${file}`);
  return Number(m[1]);
}

describe("judgeApplianceVersion", () => {
  it("accepts an appliance at or above the level the UI needs", () => {
    expect(judgeApplianceVersion(200, { version: "0.2.0", api_level: 3 }, 3)).toEqual({
      kind: "ok",
      version: "0.2.0",
      apiLevel: 3
    });
    expect(judgeApplianceVersion(200, { version: "0.3.0", api_level: 4 }, 3).kind).toBe("ok");
  });

  it("refuses an appliance offering a lower level, and says what it offers", () => {
    expect(judgeApplianceVersion(200, { version: "0.2.0", api_level: 2 }, 3)).toEqual({
      kind: "too-old",
      version: "0.2.0",
      apiLevel: 2
    });
  });

  it("an appliance without /api/version predates the contract: too old", () => {
    expect(judgeApplianceVersion(404, null)).toEqual({
      kind: "too-old",
      version: null,
      apiLevel: null
    });
  });

  it("does not block on anything it can't read with certainty", () => {
    expect(judgeApplianceVersion(502, null).kind).toBe("unknown");
    expect(judgeApplianceVersion(401, null).kind).toBe("unknown");
    expect(judgeApplianceVersion(200, null).kind).toBe("unknown");
    expect(judgeApplianceVersion(200, { version: "0.2.0" }).kind).toBe("unknown");
    expect(judgeApplianceVersion(200, { version: "0.2.0", api_level: "3" }).kind).toBe("unknown");
    expect(judgeApplianceVersion(200, { version: "0.2.0", api_level: 2.5 }).kind).toBe("unknown");
  });
});

describe("API levels agree across the repo", () => {
  const api = levelIn("backend/kuloko_api/build_info.py", /^API_LEVEL = (\d+)$/m);

  it("this UI never needs more than the kuloko-api beside it offers", () => {
    expect(REQUIRED_API_LEVEL).toBeLessThanOrEqual(api);
  });

  it("the desktop's mock appliance offers the same level as kuloko-api", () => {
    expect(levelIn("windows-client/mock-appliance/main.py", /^MOCK_API_LEVEL = (\d+)$/m)).toBe(api);
  });

  it("/api/version is public and carries only the version and level", () => {
    const main = readFileSync(resolve(REPO, "backend/kuloko_api/main.py"), "utf8");
    const route = main.slice(main.indexOf('@app.get("/api/version")'));
    expect(route).toMatch(/return \{"version": __version__, "api_level": API_LEVEL\}/);
    expect(route.slice(0, route.indexOf("return"))).not.toMatch(/Depends/);
  });
});
