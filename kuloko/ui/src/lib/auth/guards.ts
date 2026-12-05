export const PUBLIC_PATH_PREFIXES = [
  "/login",
  "/api/auth",
  "/api/health",
  "/_next",
  "/favicon.ico",
  "/favicon.png",
  "/kuloko-logo.png",
  "/os/",
  "/prompt-library.sample.json",
  "/.well-known"
];

export const PROTECTED_API_PREFIXES = [
  "/api/query",
  "/api/upload",
  "/api/conversations",
  "/api/admin",
  "/api/dashboard",
  "/api/prompts",
  "/api/ingestion"
];

/** Service-to-service routes authenticated with INGESTION_CALLBACK_SECRET HMAC, not sessions. */
export function isInternalHmacPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  // Match both trailing (/api/ingestion/events/internal) and mid-path
  // (/api/documents/internal/lookup, /api/documents/internal/child) internal
  // segments; every such route verifies X-Signature (HMAC) before doing work.
  return (
    path.startsWith("/api/") &&
    (path.endsWith("/internal") || path.includes("/internal/"))
  );
}

export function isPublicPath(pathname: string): boolean {
  if (isInternalHmacPath(pathname)) return true;
  return PUBLIC_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function isProtectedApiPath(pathname: string): boolean {
  return PROTECTED_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function requiresAdmin(pathname: string): boolean {
  return (
    pathname === "/dashboard" ||
    pathname.startsWith("/dashboard/usage") ||
    pathname.startsWith("/dashboard/insights") ||
    pathname.startsWith("/admin")
  );
}
