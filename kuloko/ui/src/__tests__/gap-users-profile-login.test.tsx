/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — Profile, sign-in,
 * account menu, and the audit log's arrival from a Users row.
 *
 * USR-04: one neutral lock message on the login page, with a duration.
 * USR-05: the full password rules on both change forms.
 * USR-10: /admin/audit?actor=…&who=… filters by that actor on arrival.
 * USR-11: name, own clearance and role on Profile; no bare permission count.
 * USR-12: "Administrator" means groups.manage, in the menu and on Profile.
 * USR-14: recovery hint, and "too many incorrect codes" after the fifth.
 * USR-16: TOTP steps, grouped key, copy button, link behind a disclosure.
 * USR-21: the theme hint no longer names a parked dashboard.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  perms: new Set<string>(),
  calls: [] as string[]
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>{children}</a>
  )
}));

vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => {
  const auth = () => ({
    me: {
      id: "u1", username: "cassie", display_name: "Cassie Ng", email: "c@example.test",
      totp_enabled: false, must_change_password: false, permissions: Array.from(state.perms),
      clearance: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" }
    },
    status: "authenticated" as const,
    permissions: state.perms,
    hasPerm: (s: string) => state.perms.has(s),
    refresh: async () => {}
  });
  return { ...(await importOriginal<object>()), useAuth: auth, useOptionalAuth: auth };
});

vi.mock("@/components/providers/ThemeColorProvider", () => ({
  useThemeColor: () => ({ themeColor: "slate", setThemeColor: async () => {}, loading: false })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async (path: string) => {
    state.calls.push(path);
    if (path === "/api/auth/totp/enroll") {
      return { secret: "JBSWY3DPEHPK3PXP", otpauth_uri: "otpauth://totp/Kuloko:cassie?secret=JBSWY3DPEHPK3PXP" };
    }
    if (path.startsWith("/api/audit")) return { total: 0, items: [] };
    if (path === "/api/users") return { users: [] };
    return {};
  })
}));

import { ProfileSecurityPanel } from "@/components/profile/ProfileSecurityPanel";
import { OsAccountMenu } from "@/components/chrome/OsAccountMenu";
import { LoginForm } from "@/components/auth/LoginForm";
import { AuditScreen } from "@/components/admin/AuditScreen";

beforeEach(() => {
  vi.restoreAllMocks();
  state.perms = new Set(["query.run"]);
  state.calls = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("USR-11 / USR-12 — Profile identity", () => {
  it("shows name, username, own clearance and role, and no permission count", () => {
    render(<ProfileSecurityPanel />);
    const line = screen.getByTestId("profile-identity").textContent ?? "";
    expect(line).toContain("Cassie Ng (cassie)");
    expect(line).toContain("Clearance: Protected B");
    expect(line).toContain("Member");
    expect(line).not.toMatch(/permissions/);
    expect(screen.getByText(/access is set by your administrator through the groups/i)).toBeTruthy();
    // USR-12: the theme card no longer carries its own admin/user Role badge
    expect(screen.queryByText(/^Role$/)).toBeNull();
  });

  it("calls a groups.manage holder Administrator — users.manage alone is not enough", () => {
    state.perms = new Set(["users.manage"]);
    const { unmount } = render(<ProfileSecurityPanel />);
    expect(screen.getByTestId("profile-identity").textContent).toContain("Member");
    unmount();
    state.perms = new Set(["groups.manage"]);
    render(<ProfileSecurityPanel />);
    expect(screen.getByTestId("profile-identity").textContent).toContain("Administrator");
  });
});

describe("USR-12 — account menu", () => {
  it("labels by groups.manage, with users.manage-only as Member", () => {
    state.perms = new Set(["users.manage"]);
    const { unmount } = render(<OsAccountMenu username="cassie" showIdentity />);
    expect(screen.getByRole("button", { name: /· Member$/ })).toBeTruthy();
    unmount();
    state.perms = new Set(["groups.manage"]);
    render(<OsAccountMenu username="cassie" showIdentity />);
    expect(screen.getByRole("button", { name: /· Administrator$/ })).toBeTruthy();
  });
});

describe("USR-05 / USR-16 / USR-21 — Profile forms", () => {
  it("states every password rule", () => {
    render(<ProfileSecurityPanel />);
    expect(screen.getByText(/not your username, and not your current password/)).toBeTruthy();
  });

  it("explains TOTP, groups the key, offers copy, and hides the otpauth link", async () => {
    render(<ProfileSecurityPanel />);
    expect(screen.getByText(/Optional\./)).toBeTruthy();
    expect(screen.getByText(/password only/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enrol in TOTP" }));
    await waitFor(() => expect(screen.getByTestId("totp-secret").textContent).toBe("JBSW Y3DP EHPK 3PXP"));
    expect(screen.getByText(/Enter a setup key/)).toBeTruthy();
    expect(screen.getByText("Show setup link").tagName).toBe("SUMMARY");

    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    fireEvent.click(screen.getByRole("button", { name: "Copy key" }));
    await waitFor(() => expect(screen.getByText("Key copied.")).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith("JBSWY3DPEHPK3PXP"); // no spaces
  });

  it("the theme hint names no dashboard", () => {
    render(<ProfileSecurityPanel />);
    expect(screen.getByText("Changes the accent colour used across the app.")).toBeTruthy();
    expect(screen.queryByText(/usage dashboard/)).toBeNull();
  });
});

function stubFetch(responder: (path: string) => { status: number; body: unknown }) {
  const fetchMock = vi.fn(async (path: string) => {
    const { status, body } = responder(path);
    return { status, json: async () => body } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function signIn() {
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "cassie" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("USR-04 / USR-14 — login page", () => {
  it("a lock says neither 'account' nor which thing is locked, and gives a duration", async () => {
    stubFetch(() => ({ status: 429, body: { detail: "temporarily locked" } }));
    render(<LoginForm callbackUrl="/" />);
    await signIn();
    const msg = await screen.findByText(/Too many failed attempts/);
    expect(msg.textContent).toMatch(/up to an hour/);
    expect(msg.textContent).not.toMatch(/account/i);
  });

  it("positive control: a wrong password still says so", async () => {
    stubFetch(() => ({ status: 401, body: { detail: "invalid credentials" } }));
    render(<LoginForm callbackUrl="/" />);
    await signIn();
    expect(await screen.findByText("Invalid username or password.")).toBeTruthy();
  });

  it("tells the user the administrator can reset a password or authenticator", () => {
    render(<LoginForm callbackUrl="/" />);
    expect(screen.getByText(/Your Kuloko administrator can reset it/)).toBeTruthy();
  });

  it("after five wrong codes says 'too many incorrect codes', not 'expired'", async () => {
    stubFetch((path) =>
      path.endsWith("/login")
        ? { status: 200, body: { status: "totp_required", challenge: "c1" } }
        : { status: 401, body: { detail: "invalid code" } }
    );
    render(<LoginForm callbackUrl="/" />);
    await signIn();
    const codeInput = await screen.findByLabelText("Authenticator code");
    expect(screen.getByText(/Your Kuloko administrator can reset it/)).toBeTruthy();
    for (let i = 0; i < 4; i++) {
      fireEvent.change(codeInput, { target: { value: "123456" } });
      fireEvent.click(screen.getByRole("button", { name: "Verify" }));
      await screen.findByText("Invalid authenticator code.");
    }
    fireEvent.change(codeInput, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText("Too many incorrect codes. Start again.")).toBeTruthy();
    expect(screen.getByLabelText("Username")).toBeTruthy(); // back at the first step
  });

  it("the forced change states the rules", async () => {
    stubFetch(() => ({ status: 200, body: { status: "ok", must_change_password: true } }));
    render(<LoginForm callbackUrl="/" />);
    await signIn();
    expect(await screen.findByText(/not your current password/)).toBeTruthy();
  });
});

describe("USR-10 — audit log arrival", () => {
  it("filters by ?actor= from the first request, and shows who", async () => {
    window.history.replaceState(null, "", "/admin/audit?actor=aaaa-1&who=Alba%20(alba)");
    render(<AuditScreen />);
    await waitFor(() => expect(state.calls.some((p) => p.startsWith("/api/audit"))).toBe(true));
    const auditCalls = state.calls.filter((p) => p.startsWith("/api/audit"));
    expect(auditCalls.every((p) => p.includes("actor=aaaa-1"))).toBe(true);
    expect(screen.getByText(/Who: Alba \(alba\)/)).toBeTruthy();
  });

  it("positive control: without ?actor= nothing is filtered", async () => {
    render(<AuditScreen />);
    await waitFor(() => expect(state.calls.some((p) => p.startsWith("/api/audit"))).toBe(true));
    expect(state.calls.filter((p) => p.startsWith("/api/audit")).some((p) => p.includes("actor="))).toBe(false);
  });
});
