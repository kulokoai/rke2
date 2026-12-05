import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, cp, holdPageOn401 } from "@/lib/api/controlPlane";

// A wrong TOTP code (or wrong current password) on Profile & Security is a
// typo, not a lost session — kuloko-api answers both with 401, and the global
// 401 handler used to sign the user out for it. A REAL expiry on the same
// endpoints must still take the global sign-in path.

function respond(status: number, detail: string) {
  return vi.fn(async () =>
    new Response(JSON.stringify({ detail }), {
      status,
      headers: { "Content-Type": "application/json" }
    })
  );
}

describe("cp(): credential re-check 401s are not session expiry", () => {
  let hrefSet: string | null;

  beforeEach(() => {
    hrefSet = null;
    vi.stubGlobal("location", {
      pathname: "/profile",
      search: "",
      get href() {
        return "http://localhost/profile";
      },
      set href(v: string) {
        hrefSet = v;
      }
    });
  });

  afterEach(() => {
    holdPageOn401(false);
    vi.unstubAllGlobals();
  });

  it("wrong TOTP enrolment code: throws for the screen, stays signed in", async () => {
    vi.stubGlobal("fetch", respond(401, "invalid code"));
    const err = await cp("/api/auth/totp/enroll/verify", {
      method: "POST",
      body: JSON.stringify({ code: "000000" })
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).detail).toBe("invalid code");
    expect(hrefSet).toBeNull();
  });

  it("wrong current password: throws for the screen, stays signed in", async () => {
    vi.stubGlobal("fetch", respond(401, "current password incorrect"));
    const err = await cp("/api/auth/password", { method: "POST", body: "{}" }).catch((e) => e);
    expect((err as ApiError).detail).toBe("current password incorrect");
    expect(hrefSet).toBeNull();
  });

  it("a real expiry on the same endpoint still goes to sign-in", async () => {
    vi.stubGlobal("fetch", respond(401, "not authenticated"));
    await cp("/api/auth/totp/enroll/verify", { method: "POST", body: "{}" }).catch(() => {});
    expect(hrefSet).toContain("/login?callbackUrl=");
    expect(hrefSet).toContain("reason=session");
  });

  it("the same refusal text on any other endpoint still goes to sign-in", async () => {
    vi.stubGlobal("fetch", respond(401, "invalid code"));
    await cp("/api/documents").catch(() => {});
    expect(hrefSet).toContain("reason=session");
  });

  it("a face-import hold keeps an expired session on this page", async () => {
    holdPageOn401(true);
    vi.stubGlobal("fetch", respond(401, "not authenticated"));
    const err = await cp("/api/faces/ingest", { method: "POST" }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(hrefSet).toBeNull();
  });
});
