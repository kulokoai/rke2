/**
 * WP-UX6 — the design baseline's own acceptance.
 *
 * Three things are asserted here, and they are the three that a later WP is
 * most likely to break by accident:
 *
 *   η  the nav banks MIRROR THE PERMISSION MODEL. A segment tab must not
 *      render for a user holding nothing inside it. Alba sees Chat;
 *      Cassie sees Chat + Agents; admin sees all three.
 *
 *   δ  every dashboard tile is BACKED BY A QUERY, and a tile the caller is
 *      not entitled to is ABSENT — never rendered as a zero. `undefined`
 *      means "not entitled to know"; 0 means "none". Conflating them is how
 *      a dashboard starts lying.
 *
 *   γ  the primitives are SINGULAR. One card, one form row, one banner, one
 *      confirm dialog — no bespoke variant was added for this screen.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");

// ── mock plumbing ───────────────────────────────────────────────────────────
const authState = vi.hoisted(() => ({ perms: new Set<string>() }));
const apiState = vi.hoisted(() => ({
  totals: null as unknown,
  summary: null as unknown,
  totalsError: false
}));

vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({
    me: { id: "u1", username: "tester", display_name: null, permissions: [...authState.perms] },
    status: "authenticated" as const,
    permissions: authState.perms,
    hasPerm: (slug: string) => authState.perms.has(slug),
    refresh: async () => {}
  })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRegisterTotals: async () => {
    if (apiState.totalsError) throw new Error("register unavailable");
    return apiState.totals;
  },
  getDashboardSummary: async () => apiState.summary
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));

import { OsAppChrome } from "@/components/chrome/OsAppChrome";
import { ApplianceDashboard } from "@/components/dashboard/ApplianceDashboard";

function chrome(perms: string[], pathname = "/") {
  authState.perms = new Set(perms);
  return render(
    <OsAppChrome pathname={pathname} hasPerm={(slug) => authState.perms.has(slug)}>
      <p>stage</p>
    </OsAppChrome>
  );
}

afterEach(() => {
  cleanup();
  apiState.totalsError = false;
});

// ── η — the navigation mirrors the permission model ─────────────────────────
describe("WP-UX6-η — nav banks render only where the user holds a slug", () => {
  it("Alba (query + upload) sees CHAT and no other segment tab", () => {
    chrome(["query.run", "source.view", "source.upload", "prompt.use"]);
    expect(screen.getByRole("tab", { name: "Chat" })).toBeTruthy();
    // She holds nothing in either — and must not be told they exist.
    expect(screen.queryByRole("tab", { name: "Agents" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Admin" })).toBeNull();
  });

  it("Cassie (adds agent.create) gains AGENTS and still no ADMIN", () => {
    chrome(["query.run", "source.view", "agent.run", "agent.create"]);
    expect(screen.getByRole("tab", { name: "Chat" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Agents" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Admin" })).toBeNull();
  });

  it("an administrator sees all three, in order", () => {
    chrome([
      "query.run", "source.view", "users.manage", "groups.manage",
      "compartments.manage", "models.manage", "audit.view", "agent.create"
    ]);
    // Order matters: daily work first, administration last. Read the
    // segment tabs out of the DOM in document order and compare.
    const rendered = screen.getAllByRole("tab").map((el) => el.textContent);
    expect(rendered).toEqual(["Chat", "Agents", "Admin"]);
  });

  it("a records officer sees a PARTIAL Admin bank, not the whole of it", () => {
    // C6's delegation, made grantable by WP-UX4: documents.govern without
    // any *.manage slug. The bank appears only because audit.view does.
    chrome(["query.run", "source.view", "documents.govern", "audit.view"]);
    expect(screen.getByRole("tab", { name: "Admin" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Admin" }));
    expect(screen.getByRole("link", { name: "Audit" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Users" })).toBeNull();
    expect(screen.queryByText("Roles & permissions")).toBeNull();
  });

  it("renames route to the same screens as before", () => {
    chrome(["query.run", "source.view", "prompt.use", "models.manage", "users.manage"]);
    const href = (label: string) =>
      (screen.getByRole("link", { name: label }) as HTMLAnchorElement).getAttribute("href");
    expect(href("Documents")).toBe("/documents");   // was "Data Ingestion"
    expect(href("Prompts")).toBe("/prompts");       // was "Prompt Library"
    fireEvent.click(screen.getByRole("tab", { name: "Admin" }));
    expect(href("Models")).toBe("/admin/models");   // was "Model Catalog"
    expect(href("Users")).toBe("/admin/users");     // was "User Management"
  });

  it("no nav item exists without a route behind it — policies.manage is ABSENT", () => {
    // `policies.manage` is a seeded slug with no screen. A nav item for an
    // unbuilt screen is its own kind of lie; it lands in WP-UX7.
    chrome(["policies.manage", "query.run"]);
    expect(screen.queryByRole("link", { name: "Policies" })).toBeNull();
    expect(screen.getByRole("link", { name: "Appliance" })).toBeTruthy();
  });
});

// ── δ — every tile is backed by a query, and absence is not zero ────────────
describe("WP-UX6-δ — dashboard tiles are query-backed and entitlement-gated", () => {
  const TOTALS = {
    total: 429,
    vector_total: 1211,
    freshness_counts: { red: 3, amber: 40, green: 386 },
    clearance: { code: "PROTECTED_C", rank: 3 }
  };

  it("renders the corpus from the REGISTER's guarded totals", async () => {
    authState.perms = new Set(["source.view"]);
    apiState.totals = TOTALS;
    apiState.summary = { window_days: 7 };
    render(<ApplianceDashboard />);
    await waitFor(() => expect(screen.getByText("429")).toBeTruthy());
    expect(screen.getByText("1,211")).toBeTruthy();
    expect(screen.getByText("documents")).toBeTruthy();
  });

  it("OMITS every tile the caller holds no slug for — no zeros stand in", async () => {
    authState.perms = new Set(["source.view"]);
    apiState.totals = TOTALS;
    apiState.summary = { window_days: 7 }; // API sent no queries/agents/access
    render(<ApplianceDashboard />);
    await waitFor(() => expect(screen.getByText("Corpus")).toBeTruthy());
    expect(screen.queryByText("Query performance")).toBeNull();
    expect(screen.queryByText("Access model")).toBeNull();
    expect(screen.queryByText("Agents")).toBeNull();
    expect(screen.queryByText("Refused attempts")).toBeNull();
  });

  it("distinguishes a TRUE ZERO from an absent field", async () => {
    // 0 denials is a fact and renders. An absent `authz_denied` renders
    // nothing at all. This is the distinction the whole screen turns on.
    authState.perms = new Set(["audit.view"]);
    apiState.totals = null;
    apiState.summary = { window_days: 7, authz_denied: 0 };
    render(<ApplianceDashboard />);
    await waitFor(() => expect(screen.getByText("Refused attempts")).toBeTruthy());
    expect(screen.getByText("0")).toBeTruthy();
  });

  it("says a query FAILED rather than falling back to a zero", async () => {
    authState.perms = new Set(["source.view"]);
    apiState.totalsError = true;
    apiState.summary = { window_days: 7 };
    render(<ApplianceDashboard />);
    await waitFor(() =>
      expect(screen.getByText(/omitted rather than estimated/i)).toBeTruthy()
    );
    expect(screen.queryByText("Corpus")).toBeNull();
  });

  it("states a real zero-runs agent state in words", async () => {
    authState.perms = new Set(["agent.run"]);
    apiState.totals = null;
    apiState.summary = {
      window_days: 7,
      agents: { active: 6, runs: 0, by_status: {} }
    };
    render(<ApplianceDashboard />);
    await waitFor(() => expect(screen.getByText("Agents")).toBeTruthy());
    expect(screen.getByText(/No agent has run in the last 7 days/)).toBeTruthy();
  });
});

// ── γ — the primitives are singular ─────────────────────────────────────────
describe("WP-UX6-γ — one of each primitive, no bespoke variant", () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      const full = resolve(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry === "node_modules") continue;
        walk(full, out);
      } else if (/\.tsx?$/.test(entry)) out.push(full);
    }
    return out;
  }

  it("exactly one component defines each primitive", () => {
    const files = walk(resolve(SRC, "components"));
    const defs = (needle: RegExp) =>
      files.filter((f) => needle.test(readFileSync(f, "utf8")));
    expect(defs(/export function KCard\b/)).toHaveLength(1);
    expect(defs(/export function KFormRow\b/)).toHaveLength(1);
    expect(defs(/export function KConfirmDialog\b/)).toHaveLength(1);
    expect(defs(/export function StandingBanner\b/)).toHaveLength(1);
  });

  it("the dashboard added no bespoke card, row, banner or dialog", () => {
    const src = readFileSync(
      resolve(SRC, "components/dashboard/ApplianceDashboard.tsx"), "utf8"
    );
    expect(src).toMatch(/from "@\/components\/ui\/primitives"/);
    // No hand-rolled overlay/modal/banner markup on the reference screen.
    for (const bespoke of ["overlayBackdrop", "workspaceModal", "window.confirm"]) {
      expect(src).not.toContain(bespoke);
    }
  });

  it("the focus ring is DEFINED and APPLIED, not merely declared", () => {
    const tokens = readFileSync(resolve(SRC, "styles/kuloko-tokens.css"), "utf8");
    // defined...
    expect(tokens).toMatch(/--k-focus-ring:/);
    // ...and actually bound to a selector that matches real controls.
    expect(tokens).toMatch(/:focus-visible\s*\{[^}]*box-shadow:\s*var\(--k-focus-ring\)/);
    expect(tokens).toMatch(/forced-colors: active/);
  });

  it("the primitives stylesheet contains no hand-typed colours", () => {
    // Every value is a token. A hex here is how the ninth card style starts.
    const css = readFileSync(resolve(SRC, "styles/kuloko-primitives.css"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    // rgba()/hsl() count too — a hand-mixed scrim is still a hand-typed colour.
    expect(css).not.toMatch(/\b(rgba?|hsla?)\(/);
  });

  it("no external stylesheet, font or script reference exists in the baseline", () => {
    // The appliance is air-gap-capable: anything external is a build-time
    // egress and a non-starter.
    for (const f of ["styles/kuloko-tokens.css", "styles/kuloko-primitives.css"]) {
      const css = readFileSync(resolve(SRC, f), "utf8");
      expect(css).not.toMatch(/@import\s+url\(/);
      expect(css).not.toMatch(/https?:\/\//);
    }
  });
});
