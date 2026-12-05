import { NextRequest, NextResponse } from "next/server";
import { isParkedPath } from "@/lib/auth/parkedRoutes";

// WP6 — auth lives in kuloko-api now. This middleware only gates PAGES:
// no kuloko_session cookie → redirect to /login. Real enforcement happens
// on every /api/* call server-side (Caddy → kuloko-api sessions + RBAC);
// pages are shells that cannot render data without those calls succeeding.
//
// PARKED paths are Phase 1 screens whose old BFF backends are retired
// (usage/system dashboards, developer keys, settings stub); they bounce
// home instead of rendering a broken page.
//
// /prompts un-parked in WP2a. /dashboard/[id] un-parked for generated
// chat dashboards (sessionStorage). /dashboard, /dashboard/usage and
// /dashboard/system stay parked.

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isParkedPath(pathname)) {
    return NextResponse.redirect(new URL("/", request.url));
  }
  // Old per-user drilldown (parked) — the flat /admin/users screen is live.
  if (/^\/admin\/users\/.+/.test(pathname)) {
    return NextResponse.redirect(new URL("/admin/users", request.url));
  }

  const hasSession = Boolean(request.cookies.get("kuloko_session")?.value);
  if (!hasSession) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(loginUrl);
  }
  return NextResponse.next();
}

// Pages only — /api/* never reaches this app through Caddy.
export const config = {
  matcher: [
    "/",
    "/chat/:path*",
    "/documents/:path*",
    "/faces/:path*",
    "/dashboard/:path*",
    "/admin/:path*",
    "/settings/:path*",
    "/profile/:path*",
    "/prompts/:path*",
    "/agents/:path*",
    "/workflows/:path*",
    "/appliance/:path*",
  "/cases/:path*",
  "/custodian/:path*",
  "/setup/:path*",
    "/dev/:path*"
  ]
};
