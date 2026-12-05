/**
 * Kuloko — the main window: the appliance's web UI, running in the app.
 *
 * This file is the Next.js root layout (ui/src/app/layout.tsx) plus the page
 * gate its middleware (ui/src/middleware.ts) used to provide:
 *
 *   * parked paths bounce home; the old per-user drill-down bounces to the
 *     flat users screen;
 *   * no session → /login?callbackUrl=<where you were going>.
 *
 * The middleware decided "no session" from the presence of the session
 * cookie. Here the cookie lives in the Rust jar and the page cannot see it —
 * by design — so the gate asks the appliance instead (`/api/auth/me`, via
 * AuthSessionProvider), which is the stronger test anyway: a present-but-
 * revoked cookie passed the middleware and failed on the first API call.
 *
 * As in the web UI, the gate only decides which SCREEN to show. Every datum
 * on every screen is still fetched from, and permission-checked by, the
 * appliance.
 */

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";

import "@/app/globals.css";
import "@/styles/kuloko-theme.css";
import "@/styles/kuloko-tokens.css";
import "@/styles/kuloko-primitives.css";
import "@/styles/kuloko-os-chrome.css";
import "@/styles/kuloko-sidebar-chrome.css";
import "@/styles/kuloko-admin-panes.css";
import "@/styles/kuloko-chat.css";
// UI gap audit per-area stylesheets — keep in step with ui/src/app/layout.tsx.
import "@/styles/gap-users.css";
import "@/styles/gap-groups.css";
import "@/styles/gap-compartments-audit.css";
import "@/styles/kuloko-cases.css";
import "@/styles/gap-documents.css";
import "@/styles/gap-chat.css";
import "@/styles/gap-prompts.css";
import "@/styles/gap-workflows.css";
import "@/styles/gap-system.css";
import "@/styles/kuloko-responsive.css";
import "./shell.css";

import { AuthSessionProvider, useAuth } from "@/components/providers/AuthSessionProvider";
import { judgeApplianceVersion, type ApplianceCompat } from "@/lib/apiCompat";
import { isParkedPath } from "@/lib/auth/parkedRoutes";
import { revokeAllApplianceMedia } from "@/lib/media/applianceImage";

import { applianceRequest, installApiFetch } from "./apiFetch";
import { ApplianceTooOld } from "./ApplianceTooOld";
import { installContextMenuPolicy } from "./contextMenu";
import { installDownloadInterceptor } from "./downloads";
import { attachPrep, installPrepBridge } from "../prep/bridge";
import { usePrep } from "../prep/store";
import { navigate, useLocation } from "./router";
import { CaseRoute, DashboardRoute, LoginRoute, match } from "./routes";
import { UpdateBanner } from "./UpdateBanner";
import { installUpdateWatcher } from "./updates";

installApiFetch();
installPrepBridge();
installUpdateWatcher();

// Module scope, not an effect: StrictMode runs effects twice in development,
// which would install two listeners and download twice per click.
type Notice = { text: string; kind: "error" | "info" };
let report: (notice: Notice) => void = () => {};
installDownloadInterceptor(
  (text) => report({ text, kind: "info" }),
  (text) => report({ text, kind: "error" }),
);
installContextMenuPolicy();

function Gate() {
  const location = useLocation();
  const [pathname, search = ""] = location.split("?");
  const { status, hasPerm } = useAuth();
  const route = match(pathname);
  const mayUpload = status === "authenticated" && hasPerm("source.upload");

  // Start Prep's workstation check (sidecar probe + version handshake) as soon
  // as an uploader is signed in, not when they first open Documents: the
  // probe loads Docling, which takes most of a minute on a cold start.
  useEffect(() => {
    if (mayUpload) void attachPrep();
  }, [mayUpload]);

  const redirect = isParkedPath(pathname)
    ? "/"
    : /^\/admin\/users\/.+/.test(pathname)
      ? "/admin/users"
      : route.kind === "notFound"
        ? "/"
        : route.kind !== "login" && status === "unauthenticated"
          ? `/login?callbackUrl=${encodeURIComponent(pathname)}`
          : null;

  useEffect(() => {
    if (redirect) navigate(redirect, { replace: true });
  }, [redirect]);

  useEffect(() => {
    // Signed out (or never signed in): Prep must not keep a session the main
    // window no longer has.
    if (route.kind === "login") {
      revokeAllApplianceMedia();
      usePrep.getState().clear();
      void invoke("prep_detach").catch(() => {});
    }
  }, [route.kind]);

  if (redirect) return null;
  if (route.kind === "login") return <LoginRoute search={search ? `?${search}` : ""} />;
  // Nothing renders until the appliance has said who you are — the
  // middleware never rendered a page for a visitor without a session either.
  if (status === "loading") return null;
  return (
    <>
      {route.kind === "dashboard" ? <DashboardRoute id={route.id} /> : null}
      {route.kind === "case" ? <CaseRoute handle={route.handle} /> : null}
      {route.kind === "page" ? <route.Page /> : null}
    </>
  );
}

function ErrorToast() {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    report = setNotice;
  }, []);
  // A confirmation clears itself; an error stays until clicked.
  useEffect(() => {
    if (notice?.kind !== "info") return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);
  if (!notice) return null;
  return (
    <div
      className="kp-toast"
      role={notice.kind === "error" ? "alert" : "status"}
      onClick={() => setNotice(null)}
    >
      {notice.text}
    </div>
  );
}

/**
 * The middleware's first-visit redirect. Without it the first screen would
 * mount, its `/api/auth/me` would 401, and the UI's global 401 handler would
 * send the user to sign-in with "Your session expired" — on a fresh launch,
 * where nothing expired. The web gate redirected BEFORE any page rendered;
 * this does the same, once, before React mounts.
 */
async function firstVisitGate() {
  const { pathname } = window.location;
  if (pathname.startsWith("/login")) return;
  try {
    const me = await applianceRequest("/api/auth/me");
    if (me.status === 401) {
      window.history.replaceState(null, "", `/login?callbackUrl=${encodeURIComponent(pathname)}`);
    }
  } catch {
    // Appliance unreachable: let the page render and report it as it would.
  }
}

/**
 * RELEASING.md §2: is the appliance new enough for this built-in UI? Asked
 * once, before anything renders and before sign-in (the route needs no
 * session). Only a definite "too old" blocks; an unreachable appliance is
 * left to the screens to report, as before.
 */
async function applianceCompat(): Promise<ApplianceCompat> {
  try {
    const res = await applianceRequest("/api/version");
    const body = res.status === 200 ? await res.json().catch(() => null) : null;
    return judgeApplianceVersion(res.status, body);
  } catch {
    return { kind: "unknown" };
  }
}

void applianceCompat().then(async (compat) => {
  const root = createRoot(document.getElementById("root")!);
  if (compat.kind === "too-old") {
    root.render(
      <StrictMode>
        <ApplianceTooOld version={compat.version} apiLevel={compat.apiLevel} />
      </StrictMode>,
    );
    return;
  }
  await firstVisitGate();
  root.render(
    <StrictMode>
      <AuthSessionProvider>
        <Gate />
        <ErrorToast />
        <UpdateBanner />
      </AuthSessionProvider>
    </StrictMode>,
  );
});
