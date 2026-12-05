import { describe, expect, it } from "vitest";
import { isInternalHmacPath, isPublicPath } from "@/lib/auth/guards";
import {
  isUploadApiPath,
  middlewareMatchesPath,
  MIDDLEWARE_MATCHER
} from "@/lib/auth/middlewareMatcher";
describe("middleware matcher", () => {
  it("never matches upload API (multipart body must bypass middleware)", () => {
    expect(MIDDLEWARE_MATCHER.some((entry) => entry.includes("upload"))).toBe(false);
    expect(middlewareMatchesPath("/api/upload")).toBe(false);
    expect(middlewareMatchesPath("/api/upload/")).toBe(false);
    expect(isUploadApiPath("/api/upload")).toBe(true);
  });

  it("matches protected pages and API routes", () => {
    expect(middlewareMatchesPath("/")).toBe(true);
    expect(middlewareMatchesPath("/chat")).toBe(true);
    expect(middlewareMatchesPath("/appliance")).toBe(true);
    expect(middlewareMatchesPath("/agents")).toBe(true);
    expect(middlewareMatchesPath("/workflows")).toBe(true);
    expect(middlewareMatchesPath("/documents")).toBe(true);
    expect(middlewareMatchesPath("/faces")).toBe(true);
    expect(middlewareMatchesPath("/api/query")).toBe(true);
    expect(middlewareMatchesPath("/api/query/stream")).toBe(true);
    expect(middlewareMatchesPath("/api/conversations/abc/messages")).toBe(true);
  });

  it("skips public auth and static paths", () => {
    expect(middlewareMatchesPath("/login")).toBe(false);
    expect(middlewareMatchesPath("/api/auth/signin")).toBe(false);
    expect(middlewareMatchesPath("/api/health")).toBe(false);
    expect(middlewareMatchesPath("/_next/static/chunks/main.js")).toBe(false);
  });

  it("treats HMAC /internal API routes as public at middleware (auth in route handler)", () => {
    expect(isInternalHmacPath("/api/admin/reconcile-documents/internal")).toBe(true);
    expect(isInternalHmacPath("/api/ingestion/events/internal")).toBe(true);
    expect(isPublicPath("/api/admin/reconcile-documents/internal")).toBe(true);
    expect(isPublicPath("/api/admin/system/metrics")).toBe(false);
  });});
