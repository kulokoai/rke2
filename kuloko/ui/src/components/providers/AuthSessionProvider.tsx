"use client";

/**
 * WP6 — control-plane auth provider (replaces next-auth's SessionProvider).
 *
 * Fetches /api/auth/me once per mount and exposes:
 *   useAuth()    — { me, permissions, hasPerm, refresh, status }
 *   useSession() — a next-auth-SHAPED shim so legacy components
 *                  ({ data: session, status }) keep working. The pseudo-role
 *                  is derived from permission slugs, not stored anywhere.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from "react";
import { getMe, type MeResponse } from "@/lib/api/controlPlane";
import { revokeAllApplianceMedia } from "@/lib/media/applianceImage";
import { ThemeColorProvider } from "@/components/providers/ThemeColorProvider";

type AuthStatus = "loading" | "authenticated" | "unauthenticated";

type AuthContextValue = {
  me: MeResponse | null;
  status: AuthStatus;
  permissions: Set<string>;
  hasPerm: (slug: string) => boolean;
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthSessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [status, setStatus] = useState<AuthStatus>("loading");

  const refresh = useCallback(async () => {
    try {
      const data = await getMe();
      setMe(data);
      setStatus("authenticated");
    } catch {
      setMe(null);
      setStatus("unauthenticated");
    }
  }, []);

  useEffect(() => {
    // Nothing to fetch on the login page itself.
    if (typeof window !== "undefined" && window.location.pathname.startsWith("/login")) {
      setStatus("unauthenticated");
      return;
    }
    refresh();
  }, [refresh]);

  // WP-F0D: no session, no evidence. The desktop app can reach sign-in
  // without a page load (shell/main.tsx's gate), so blob: URLs of photos
  // the last user opened would otherwise outlive their session.
  useEffect(() => {
    if (status === "unauthenticated") revokeAllApplianceMedia();
  }, [status]);

  const value = useMemo<AuthContextValue>(() => {
    const permissions = new Set(me?.permissions ?? []);
    return {
      me,
      status,
      permissions,
      hasPerm: (slug: string) => permissions.has(slug),
      refresh
    };
  }, [me, status, refresh]);

  return (
    <AuthContext.Provider value={value}>
      <ThemeColorProvider>{children}</ThemeColorProvider>
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthSessionProvider");
  return ctx;
}

/**
 * WP-UX5 — the same context, but `null` outside a provider instead of a throw.
 *
 * For components that legitimately render in isolation. `GroupsScreen` needs
 * `me` only to recognise that YOU are among the members being removed (UX5-β's
 * strictest threshold); it must not become unmountable in a unit test that
 * renders it bare, which is what switching it to `useAuth()` did to four
 * existing spec files at once.
 *
 * Degrading is SAFE here and deliberately one-directional: without `me` the
 * screen cannot single out self-removal, so it falls back to the ordinary
 * confirmation. It never SKIPS a confirmation it would otherwise have shown.
 * In the running app the provider wraps every route, so this returns the real
 * context in production.
 */
export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}

/** next-auth-shaped shim so legacy components keep destructuring. */
export function useSession() {
  const { me, status } = useAuth();
  const data = me
    ? {
        user: {
          id: me.id,
          username: me.username,
          // Legacy pseudo-role: "admin" iff the user holds users.manage.
          role: me.permissions.includes("users.manage") ? ("admin" as const) : ("user" as const)
        }
      }
    : null;
  return { data, status };
}
