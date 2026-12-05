"use client";

/**
 * WP6 — Profile & Security: account info from /api/auth/me, self-service
 * password change, and TOTP enrolment (secret + otpauth URI shown ONCE;
 * activation requires a verified code).
 */

import { useState } from "react";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import { ApiError, cp } from "@/lib/api/controlPlane";
import { ProfileThemePanel } from "@/components/profile/ProfileThemePanel";
import { roleLabel } from "@/lib/auth/roles";
import { PASSWORD_RULES } from "@/lib/auth/passwordRules";

/** USR-16: "JBSWY3DPEHPK3PXP" → "JBSW Y3DP EHPK 3PXP" — easier to type. */
export function groupSecret(secret: string): string {
  return secret.replace(/\s+/g, "").match(/.{1,4}/g)?.join(" ") ?? secret;
}

export function ProfileSecurityPanel() {
  const { me, refresh, hasPerm } = useAuth();
  const [copyNote, setCopyNote] = useState<string | null>(null);

  // USR-16: copies the bare key (no spaces). The clipboard API needs a secure
  // context; where it is missing the key is still on screen to copy by hand.
  async function copySecret(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopyNote("Key copied.");
    } catch {
      setCopyNote("Couldn't copy automatically — select the key and copy it.");
    }
  }
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPassword2, setNewPassword2] = useState("");
  const [pwMessage, setPwMessage] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);
  const [enrolment, setEnrolment] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [enrolCode, setEnrolCode] = useState("");
  const [totpMessage, setTotpMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function changePassword(event: React.FormEvent) {
    event.preventDefault();
    setPwError(null);
    setPwMessage(null);
    if (newPassword !== newPassword2) {
      setPwError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      await cp("/api/auth/password", {
        method: "POST",
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword })
      });
      setPwMessage("Password changed. Other sessions were signed out.");
      setCurrentPassword("");
      setNewPassword("");
      setNewPassword2("");
      await refresh();
    } catch (err) {
      setPwError(err instanceof ApiError ? String(err.detail ?? err.message) : "Change failed.");
    } finally {
      setBusy(false);
    }
  }

  async function startEnrolment() {
    setTotpMessage(null);
    try {
      const data = await cp<{ secret: string; otpauth_uri: string }>("/api/auth/totp/enroll", {
        method: "POST",
        body: "{}"
      });
      setEnrolment(data);
    } catch (err) {
      setTotpMessage(err instanceof ApiError ? String(err.detail ?? err.message) : "Enrolment failed.");
    }
  }

  async function verifyEnrolment(event: React.FormEvent) {
    event.preventDefault();
    try {
      await cp("/api/auth/totp/enroll/verify", {
        method: "POST",
        body: JSON.stringify({ code: enrolCode })
      });
      setEnrolment(null);
      setEnrolCode("");
      setTotpMessage("TOTP enabled. You will be asked for a code at every sign-in.");
      await refresh();
    } catch {
      setTotpMessage("Invalid code — try again with the current code from your app.");
    }
  }

  return (
    <div className="container">
      <div className="card">
        <h1 className="k-page-title">Profile &amp; Security</h1>
        {me ? (
          <>
            {/* USR-11: name, own clearance and role instead of a bare
                "23 permissions". Your own clearance is yours to know; nothing
                here counts documents, compartments or anything hidden. */}
            <p className="mutedText" data-testid="profile-identity">
              Signed in as <strong>{me.display_name || me.username}</strong>
              {me.display_name ? ` (${me.username})` : ""}
              {me.email ? ` · ${me.email}` : ""}
              {" · "}Clearance: <strong>{me.clearance?.display_label ?? "Unclassified"}</strong>
              {" · "}{roleLabel(hasPerm)}
            </p>
            <p className="k-usr-note">
              Your access is set by your administrator through the groups you belong to.
            </p>
          </>
        ) : null}

        <h2 className="k-heading k-profile-h2">Change password</h2>
        {/* USR-05: every rule the server applies, stated before it refuses. */}
        <p className="k-usr-note" id="pw-rules">{PASSWORD_RULES}</p>
        <form onSubmit={changePassword} className="k-profile-form" aria-describedby="pw-rules">
          <input
            type="password"
            className="k-input"
            placeholder="Current password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
          <input
            type="password"
            className="k-input"
            placeholder="New password (12+ characters)"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          <input
            type="password"
            className="k-input"
            placeholder="Confirm new password"
            autoComplete="new-password"
            value={newPassword2}
            onChange={(e) => setNewPassword2(e.target.value)}
          />
          {pwError ? <p className="errorText">{pwError}</p> : null}
          {pwMessage ? <p>{pwMessage}</p> : null}
          <button type="submit" className="k-btn k-btn-primary" disabled={busy || !currentPassword || !newPassword}>
            Change password
          </button>
        </form>

        <h2 className="k-heading k-profile-h2">Two-factor authentication (TOTP)</h2>
        {me?.totp_enabled ? (
          <p>
            ✓ Enabled. An administrator can reset it if you lose access to your
            authenticator.
          </p>
        ) : enrolment ? (
          <div style={{ maxWidth: 520 }}>
            {/* USR-16: numbered steps, the key in readable blocks with a copy
                button, and the otpauth:// link tucked away — a raw 32-character
                string and "otpauth" jargon is where people gave up. No QR code:
                rejected as a dependency in UX2 §8.1. */}
            <ol className="k-usr-steps">
              <li>Open your authenticator app and choose <strong>Add account</strong> → <strong>Enter a setup key</strong> (or &ldquo;Enter key manually&rdquo;).</li>
              <li>Type this key. It is shown only once.</li>
              <li>Enter the 6-digit code the app then shows, below.</li>
            </ol>
            <div className="k-usr-secret">
              <code data-testid="totp-secret">{groupSecret(enrolment.secret)}</code>
              <button type="button" className="k-btn k-btn-sm" onClick={() => copySecret(enrolment.secret)}>Copy key</button>
            </div>
            {copyNote ? <p className="k-usr-note" role="status">{copyNote}</p> : null}
            <details className="k-usr-details">
              <summary>Show setup link</summary>
              <p style={{ fontSize: 12, wordBreak: "break-all" }} className="mutedText">
                {enrolment.otpauth_uri}
              </p>
            </details>
            <form onSubmit={verifyEnrolment} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                className="k-input"
                placeholder="6-digit code"
                inputMode="numeric"
                maxLength={8}
                value={enrolCode}
                onChange={(e) => setEnrolCode(e.target.value)}
                style={{ width: 140 }}
              />
              <button type="submit" className="k-btn k-btn-primary" disabled={enrolCode.trim().length < 6}>
                Verify &amp; enable
              </button>
            </form>
          </div>
        ) : (
          <>
            {/* USR-16: say what it is, that it is optional, and what the
                account is without it. */}
            <p className="k-usr-note">
              Optional. Adds a 6-digit code from an authenticator app on your phone to every
              sign-in. Standard offline authenticator apps work; nothing leaves this appliance.
              Until you set it up, your account is protected by your password only.
            </p>
            <button type="button" className="k-btn" onClick={startEnrolment}>Enrol in TOTP</button>
          </>
        )}
        {totpMessage ? <p>{totpMessage}</p> : null}

        <h2 className="k-heading k-profile-h2">Appearance</h2>
        <ProfileThemePanel />
      </div>
    </div>
  );
}
