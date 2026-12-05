"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { formatIdentity } from "@/lib/identity";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import { postLogout } from "@/lib/api/controlPlane";
import { AboutModal } from "@/components/about/AboutModal";
import { formatVersion } from "@/lib/version";
import { roleLabel as roleLabelFor } from "@/lib/auth/roles";

type OsAccountMenuProps = {
  username?: string;
  /** WP-UX8: the sidebar chrome's top bar shows name + role beside the
   *  avatar, as the wireframe does. The OS chrome keeps the bare avatar. */
  showIdentity?: boolean;
};

export function OsAccountMenu({ username, showIdentity = false }: OsAccountMenuProps) {
  const { hasPerm, me } = useAuth();
  const [open, setOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const closeAbout = useCallback(() => setAboutOpen(false), []);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  // UI-02: a click outside or Escape closes the menu — the same idiom as the
  // notification panel beside it. Escape hands focus back to the button.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const identity = formatIdentity(me?.display_name, username);
  const label = identity === "—" ? "Account" : identity;
  // USR-12: the admin floor's definition (groups.manage), not users.manage.
  const roleLabel = roleLabelFor(hasPerm);
  const source = (me?.display_name || username || "?").trim();
  // WP-UX8: the sidebar top bar shows the wireframe's two-letter avatar
  // ("Mike Rogers" → "MR"); the OS chrome keeps its single initial.
  const words = source.split(/\s+/).filter(Boolean);
  const initial = (
    showIdentity && words.length > 1
      ? words[0].charAt(0) + words[words.length - 1].charAt(0)
      : source.charAt(0)
  ).toUpperCase();

  async function signOutViaControlPlane() {
    try {
      await postLogout();
    } catch {
      // Session may already be gone; the redirect below is what matters.
    }
    window.location.assign("/login");
  }

  return (
    <div className="k-os-account" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="k-os-account-btn"
        aria-label={`${label} · ${roleLabel}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="k-os-account-initial">{initial}</span>
        {showIdentity ? (
          <span className="k-side-identity" aria-hidden="true">
            <span className="k-side-identity-name">{label}</span>
            <span className="k-side-identity-role">{roleLabel}</span>
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="k-os-account-menu" role="menu">
          <p className="k-os-account-meta">
            {label}
            <span>{roleLabel}</span>
          </p>
          <Link href="/profile" role="menuitem" onClick={() => setOpen(false)}>
            Profile & Security
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setAboutOpen(true);
            }}
          >
            About <span className="k-os-account-version">{formatVersion()}</span>
          </button>
          <button type="button" role="menuitem" onClick={() => signOutViaControlPlane()}>
            Sign out
          </button>
        </div>
      ) : null}
      <AboutModal open={aboutOpen} onClose={closeAbout} />
    </div>
  );
}
