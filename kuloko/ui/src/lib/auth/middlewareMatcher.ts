/**
 * Paths where Next.js middleware runs (auth gate).
 *
 * /api/upload is intentionally omitted: any matched route buffers POST bodies
 * for middleware even when middleware never reads the body, which truncates
 * multipart uploads and breaks req.formData() (Next.js #39262, #83453).
 * Upload auth is enforced in app/api/upload/route.ts.
 */
export const MIDDLEWARE_MATCHER = [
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
  "/dev/:path*",
  "/api/query/:path*",
  "/api/conversations/:path*",
  "/api/admin/:path*",
  "/api/dashboard/:path*",
  "/api/prompts/:path*",
  "/api/ingestion/:path*",
  "/api/documents/:path*",
  "/api/user/:path*"
] as const;

/** Test helper: true when middleware would run for this pathname. */
export function middlewareMatchesPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";

  for (const pattern of MIDDLEWARE_MATCHER) {
    if (pattern === "/" && path === "/") return true;
    if (pattern === "/") continue;

    const prefix = pattern.replace(/:path\*$/, "");
    if (path === prefix.replace(/\/$/, "") || path.startsWith(prefix)) {
      return true;
    }
  }

  return false;
}

export function isUploadApiPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return path === "/api/upload" || path.startsWith("/api/upload/");
}
