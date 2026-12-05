import { describe, expect, it } from "vitest";
import {
  isInternalHmacPath,
  isProtectedApiPath,
  isPublicPath,
  requiresAdmin
} from "@/lib/auth/guards";

describe("auth guards", () => {
  it("identifies public paths", () => {
    expect(isPublicPath("/login")).toBe(true);
    expect(isPublicPath("/api/auth/signin")).toBe(true);
    expect(isPublicPath("/favicon.png")).toBe(true);
    expect(isPublicPath("/kuloko-logo.png")).toBe(true);
    expect(isPublicPath("/os/landing-sky.jpg")).toBe(true);
    expect(isPublicPath("/prompt-library.sample.json")).toBe(true);
    expect(isPublicPath("/.well-known/appspecific/com.chrome.devtools.json")).toBe(true);
    expect(isPublicPath("/")).toBe(false);
  });

  it("identifies protected API paths", () => {
    expect(isProtectedApiPath("/api/query")).toBe(true);
    expect(isProtectedApiPath("/api/upload")).toBe(true);
    expect(isProtectedApiPath("/api/conversations")).toBe(true);
    expect(isProtectedApiPath("/api/conversations/abc/messages")).toBe(true);
    expect(isProtectedApiPath("/api/admin/users")).toBe(true);
    expect(isProtectedApiPath("/api/admin/usage/summary")).toBe(true);
    expect(isProtectedApiPath("/api/dashboard/dash-123/pdf")).toBe(true);
    expect(isProtectedApiPath("/api/prompts")).toBe(true);
    expect(isProtectedApiPath("/api/prompts/import")).toBe(true);
    expect(isProtectedApiPath("/api/ingestion/sources")).toBe(true);
    expect(isProtectedApiPath("/api/health")).toBe(false);
  });

  it("identifies internal HMAC-authenticated service paths (bypass session gate)", () => {
    // These authenticate via X-Signature in the route, not a user session, so
    // the session middleware must let them through to the route's HMAC check.
    // Trailing-segment internal routes:
    expect(isInternalHmacPath("/api/ingestion/events/internal")).toBe(true);
    expect(isInternalHmacPath("/api/admin/reconcile-documents/internal")).toBe(true);
    // Mid-path internal routes (previously missed by the endsWith-only check):
    expect(isInternalHmacPath("/api/documents/internal/lookup")).toBe(true);
    expect(isInternalHmacPath("/api/documents/internal/child")).toBe(true);
    // Non-internal API paths must NOT be treated as internal:
    expect(isInternalHmacPath("/api/ingestion/sources")).toBe(false);
    expect(isInternalHmacPath("/api/documents/abc123")).toBe(false);
    expect(isInternalHmacPath("/api/query")).toBe(false);
    // Only /api/* paths qualify:
    expect(isInternalHmacPath("/internal/x")).toBe(false);
    // Wiring: internal paths are treated as public so the gate lets them pass.
    expect(isPublicPath("/api/documents/internal/lookup")).toBe(true);
  });

  it("enforces admin-only dashboard path", () => {
    expect(requiresAdmin("/dashboard")).toBe(true);
    expect(requiresAdmin("/dashboard/insights")).toBe(true);
    expect(requiresAdmin("/dashboard/usage")).toBe(true);
    expect(requiresAdmin("/dashboard/dash-123")).toBe(false);
    expect(requiresAdmin("/")).toBe(false);
    expect(requiresAdmin("/appliance")).toBe(false);
  });
});
