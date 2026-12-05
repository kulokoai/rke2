import { describe, expect, it } from "vitest";
import {
  middlewareMatchesPath,
  MIDDLEWARE_MATCHER
} from "@/lib/auth/middlewareMatcher";

describe("upload deploy safety", () => {
  it("middleware matcher never includes upload", () => {
    expect(MIDDLEWARE_MATCHER.some((p) => p.includes("upload"))).toBe(false);
    expect(middlewareMatchesPath("/api/upload")).toBe(false);
    expect(middlewareMatchesPath("/api/upload/")).toBe(false);
  });

  it("does not use legacy negative-regex upload exclusion", () => {
    // Production bug: Next.js may still run middleware for /api/upload with
    // matcher: ["/((?!...|api/upload).*)"] — positive list is required.
    const legacyPattern = "/((?!_next/static|_next/image|api/upload).*)";
    expect(MIDDLEWARE_MATCHER).not.toContain(legacyPattern);
  });
});
