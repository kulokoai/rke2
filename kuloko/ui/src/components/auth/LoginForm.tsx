"use client";

/**
 * WP6 — wireframe login: password step → TOTP step (when enrolled) →
 * forced password change (when must_change_password). Sessions are HttpOnly
 * control-plane cookies; nothing auth-related touches localStorage.
 */

import { FormEvent, useState } from "react";
import { PASSWORD_RULES } from "@/lib/auth/passwordRules";

type Step = "credentials" | "totp" | "change-password";

// USR-04: one wording for every lock, whatever is locked and whether or not
// the name exists — so it stays no-enumeration.
const LOCKED_MESSAGE =
  "Too many failed attempts. Sign-in is paused for up to an hour — try again later, or contact your Kuloko administrator.";

// USR-14: mirrors auth.py _CHALLENGE_MAX_ATTEMPTS — the challenge is deleted
// on the fifth wrong code.
const CHALLENGE_MAX_ATTEMPTS = 5;

// USR-14: an air-gapped appliance has no email recovery; the administrator is
// the only way back, and nothing said so. Static, the same for every name.
function RecoveryHint() {
  return (
    <p className="k-login-sub k-usr-login-hint">
      Forgot your password or lost your authenticator? Your Kuloko administrator can reset it.
    </p>
  );
}

/** The request never got an answer. Say why — the browser's or desktop
 *  proxy's own reason — so a TLS, DNS or refused connection can be told apart. */
function unreachable(err: unknown): string {
  const reason = err instanceof Error ? err.message.trim() : "";
  return reason
    ? `Cannot reach the appliance. Check your connection. (${reason})`
    : "Cannot reach the appliance. Check your connection.";
}

async function post(path: string, body: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Kuloko-CSRF": "1" },
    body: JSON.stringify(body)
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = await response.json();
  } catch {
    /* empty body */
  }
  return { status: response.status, payload };
}

export function LoginForm({
  callbackUrl,
  sessionExpired = false
}: {
  callbackUrl: string;
  // WP-UX1 (UX1-ε): set when the global 401 interceptor redirected here
  // (reason=session) — the expired session is SAID, not silently dropped.
  sessionExpired?: boolean;
}) {
  const [step, setStep] = useState<Step>("credentials");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [newPassword2, setNewPassword2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // USR-14: wrong codes against the CURRENT challenge.
  const [wrongCodes, setWrongCodes] = useState(0);

  function restartSignIn() {
    setStep("credentials");
    setChallenge(null);
    setCode("");
    setWrongCodes(0);
  }

  // Never bounce into an API path or external URL after login.
  const safeTarget =
    callbackUrl.startsWith("/") && !callbackUrl.startsWith("/api") ? callbackUrl : "/";

  function finish(mustChange: boolean) {
    if (mustChange) {
      setStep("change-password");
      setError(null);
      return;
    }
    // Full navigation re-hydrates the auth provider with the new cookie.
    window.location.assign(safeTarget);
  }

  async function submitCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { status, payload } = await post("/api/auth/login", { username, password });
      if (status === 200 && payload.status === "totp_required") {
        setChallenge(String(payload.challenge));
        setStep("totp");
      } else if (status === 200) {
        finish(Boolean(payload.must_change_password));
      } else if (status === 429) {
        // USR-04: the 429 is the same whether the USERNAME or this ADDRESS is
        // locked, and whether or not the account exists (the lock applies to
        // any name), so the wording names neither. "This account is locked"
        // was wrong when the address was the thing locked, and gave no
        // duration; locks last 15 minutes, doubling to at most an hour.
        setError(LOCKED_MESSAGE);
      } else {
        setError("Invalid username or password.");
      }
    } catch (err) {
      setError(unreachable(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { status, payload } = await post("/api/auth/totp", { challenge, code });
      // USR-14: the dead 429 branch is gone — /api/auth/totp never returns
      // 429; repeated wrong codes delete the challenge instead (below).
      if (status === 200) {
        finish(Boolean(payload.must_change_password));
      } else if (status === 401 && String(payload.detail ?? "").includes("challenge")) {
        setError(
          wrongCodes >= CHALLENGE_MAX_ATTEMPTS
            ? "Too many incorrect codes. Start again."
            : "The sign-in challenge expired. Start again."
        );
        restartSignIn();
      } else {
        const wrong = wrongCodes + 1;
        setWrongCodes(wrong);
        if (wrong >= CHALLENGE_MAX_ATTEMPTS) {
          // USR-14: the server has just deleted the challenge (auth.py
          // _CHALLENGE_MAX_ATTEMPTS); another try could only say "expired",
          // which is not what happened.
          setError("Too many incorrect codes. Start again.");
          restartSignIn();
        } else {
          setError("Invalid authenticator code.");
        }
      }
    } catch (err) {
      setError(unreachable(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitPasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newPassword !== newPassword2) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { status, payload } = await post("/api/auth/password", {
        current_password: password,
        new_password: newPassword
      });
      if (status === 200) {
        window.location.assign(safeTarget);
      } else if (status === 422) {
        setError(String(payload.detail ?? "Password does not meet the policy (12+ characters)."));
      } else {
        setError("Password change failed. Check your current password.");
      }
    } catch (err) {
      setError(unreachable(err));
    } finally {
      setBusy(false);
    }
  }

  if (step === "totp") {
    return (
      <form onSubmit={submitTotp}>
        <p className="k-login-sub" style={{ textAlign: "left" }}>
          Enter the 6-digit code from your authenticator app.
        </p>
        <div className="k-login-field">
          <label htmlFor="totp-code" className="k-login-label">
            Authenticator code
          </label>
          <input
            className="k-login-input"
            id="totp-code"
            autoFocus
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="123 456"
          />
        </div>
        {error ? <p className="k-login-error">{error}</p> : null}
        <button className="k-login-btn" type="submit" disabled={busy || code.trim().length < 6}>
          {busy ? "Verifying..." : "Verify"}
        </button>
        <button
          className="k-login-btn"
          style={{ background: "transparent", border: "1px solid rgba(255,255,255,0.25)", marginTop: 10 }}
          type="button"
          onClick={() => {
            restartSignIn();
            setError(null);
          }}
        >
          Back to sign in
        </button>
        <RecoveryHint />
      </form>
    );
  }

  if (step === "change-password") {
    return (
      <form onSubmit={submitPasswordChange}>
        <p className="k-login-sub" style={{ textAlign: "left" }}>
          Your password must be changed before continuing.
        </p>
        {/* USR-05: the full rule set, including "not your current password". */}
        <p className="k-login-sub k-usr-login-hint" id="login-pw-rules">{PASSWORD_RULES}</p>
        <div className="k-login-field">
          <label htmlFor="new-password" className="k-login-label">
            New password
          </label>
          <input
            className="k-login-input"
            id="new-password"
            type="password"
            autoFocus
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
        </div>
        <div className="k-login-field">
          <label htmlFor="new-password-2" className="k-login-label">
            Confirm new password
          </label>
          <input
            className="k-login-input"
            id="new-password-2"
            type="password"
            autoComplete="new-password"
            value={newPassword2}
            onChange={(event) => setNewPassword2(event.target.value)}
          />
        </div>
        {error ? <p className="k-login-error">{error}</p> : null}
        <button className="k-login-btn" type="submit" disabled={busy || newPassword.length === 0}>
          {busy ? "Saving..." : "Change password and continue"}
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={submitCredentials}>
      {sessionExpired && !error ? (
        <p className="k-login-error" role="status">
          Your session expired — please sign in again.
        </p>
      ) : null}
      <div className="k-login-field">
        <label htmlFor="username" className="k-login-label">
          Username
        </label>
        <input
          className="k-login-input"
          id="username"
          autoFocus
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          autoComplete="username"
        />
      </div>
      <div className="k-login-field">
        <label htmlFor="password" className="k-login-label">
          Password
        </label>
        <input
          className="k-login-input"
          id="password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
        />
      </div>
      {error ? <p className="k-login-error">{error}</p> : null}
      <button className="k-login-btn" type="submit" disabled={busy || !username.trim() || !password}>
        {busy ? "Signing in..." : "Sign in"}
      </button>
      <RecoveryHint />
    </form>
  );
}
