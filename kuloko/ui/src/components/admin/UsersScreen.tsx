"use client";

/**
 * WP6 — User Management (wireframe `users` screen) against the WP4 API:
 * list with groups, create (one-time temp password), edit, deactivate /
 * reactivate, reset password (temp shown once), reset TOTP — plus, from the
 * UI gap audit, unlock (USR-04), sign out everywhere (USR-20), a person-centred
 * group editor (USR-09) and a link to the person's activity (USR-10).
 */

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, cp } from "@/lib/api/controlPlane";
import { formatIdentity } from "@/lib/identity";
import { clearanceChipClass } from "@/lib/chips";
import { visibleLevels } from "@/lib/levels";
import type { ClassificationRung } from "@/lib/api/controlPlane";
import { ADMIN_CAPABILITY } from "@/lib/auth/roles";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { useOptionalAuth } from "@/components/providers/AuthSessionProvider";
import { useStackedTable } from "@/lib/useStackedTable";
import { useTerms } from "@/lib/terms";

type AdminUser = {
  id: string;
  username: string;
  display_name: string | null;
  email: string | null;
  is_active: boolean;
  totp_enabled: boolean;
  must_change_password: boolean;
  created_at: string;
  last_login_at: string | null;
  groups: string[];
  // WP1a-3 read-only display: max clearance rank across the user's groups
  // (floor Unclassified). Assignment is via group ceilings (OAQ-4).
  clearance: { code: string; rank: number; display_label: string };
  // WP-AC3a (ε): the held SET; `clearance` above is its most sensitive level.
  levels?: { code: string; rank: number; display_label: string }[];
  // USR-04: seconds left on the account's sign-in lock; 0 or absent = none.
  lock_seconds?: number;
};

// USR-09: the slice of GET /api/groups the person-centred editor needs.
type GroupRow = {
  id: string;
  name: string;
  is_system: boolean;
  permissions: string[];
  // WP-AC3a (ε): the group's held level SET (rank-ordered; empty = none).
  levels: { code: string; rank: number; display_label: string }[];
};

// The everyone-group: membership is automatic and the server refuses edits
// (reject_everyone_group). Same name test GroupsScreen uses.
const EVERYONE_GROUP = "All Users";

// USR-19: the server's rule (users.py _USERNAME_RE), stated and checked before
// it can answer a bare "invalid username".
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,64}$/;
// USR-19: basic shape only — the server stores email as given.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Level = { code: string; rank: number; display_label: string };

/** WP-AC3b: the levels a group grants beyond the lowest (everyone's), rank
 *  order. A set, not a ladder — every level is named. */
function grantedLevels(g: GroupRow, lowestCode: string | undefined): Level[] {
  return [...g.levels].filter((l) => l.code !== lowestCode).sort((x, y) => x.rank - y.rank);
}

/** USR-09: does this group confer administrative capability? Keyed on the
 *  slug the admin floor counts, as GroupsScreen's grantsAdmin is. */
function grantsAdmin(g: GroupRow): boolean {
  return g.name === "Administrators" || g.permissions.includes(ADMIN_CAPABILITY);
}

/** USR-08: a pending temp password said in words, not a 🔑 with a tooltip. */
function statusOf(user: AdminUser): { label: string; chip: string; title?: string } {
  if (!user.is_active) return { label: "Deactivated", chip: "k-chip-slate" };
  if (user.must_change_password && !user.last_login_at) {
    return {
      label: "Awaiting first sign-in",
      chip: "k-chip-amber",
      title: "Created but never used — still on the temporary password an administrator issued."
    };
  }
  if (user.must_change_password) {
    return {
      label: "Password reset pending",
      chip: "k-chip-amber",
      title: "An administrator reset the password; they must change it at their next sign-in."
    };
  }
  return { label: "Active", chip: "k-chip-green" };
}

function formatDate(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString();
}

export function UsersScreen() {
  const w = useTerms();
  // Narrow windows: rows stack with their column labels (kuloko-responsive.css).
  const tableRef = useStackedTable();
  const [users, setUsers] = useState<AdminUser[]>([]);
  // WP-AC3b (Q-26): the ladder, only to leave hidden levels out of each
  // user's chips and to know the lowest level (everyone's, not repeated).
  const [ladder, setLadder] = useState<ClassificationRung[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tempPassword, setTempPassword] = useState<{ username: string; value: string } | null>(null);
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  // USR-06: deactivated accounts are hidden from the plain list by default.
  const [showDeactivated, setShowDeactivated] = useState(false);
  // USR-03: one row at a time is edited inline (display name + email).
  const [editing, setEditing] = useState<{ id: string; displayName: string; email: string } | null>(null);
  // USR-07 / USR-09: the other inline row panels. One open at a time, and
  // never alongside the edit row.
  const [rowPanel, setRowPanel] = useState<{ id: string; kind: "groups" | "reactivate" } | null>(null);
  const [alsoReset, setAlsoReset] = useState(false);
  const [groupRows, setGroupRows] = useState<GroupRow[] | null>(null);
  const [groupError, setGroupError] = useState<string | null>(null);
  const [checkedGroups, setCheckedGroups] = useState<Set<string>>(new Set());
  // USR-01/USR-18: recognise the admin's own row. Optional so the screen still
  // renders bare in unit tests; without `me` no row is "you", which only means
  // the self-guards below do not apply — never a skipped confirmation.
  const auth = useOptionalAuth();
  const meId = auth?.me?.id ?? null;
  const meUsername = auth?.me?.username ?? "";
  // USR-09 / USR-10: extra row actions are offered only to an admin who holds
  // the slug their target route needs — the server refuses regardless. A bare
  // render (no provider) offers neither.
  const canManageGroups = auth?.hasPerm(ADMIN_CAPABILITY) ?? false;
  const canViewAudit = auth?.hasPerm("audit.view") ?? false;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await cp<{ users: AdminUser[] }>("/api/users");
      setUsers(data.users);
      // Display only; a failure falls back to showing every held level.
      cp<{ classifications: ClassificationRung[] }>("/api/classifications")
        .then((d) => setLadder(Array.isArray(d?.classifications) ? d.classifications : []))
        .catch(() => undefined);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403
        ? "You do not have permission to manage users."
        : "Failed to load users.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // WP-AC3b: the lowest level is everyone's; the hidden ones are not shown.
  const lowestCode = useMemo(
    () => ladder.reduce<ClassificationRung | null>((low, r) => (!low || r.rank < low.rank ? r : low), null)?.code,
    [ladder]
  );
  // The base level's own name (it may be renamed): shown when a person
  // holds nothing beyond it.
  const baseName = ladder.find((r) => r.code === lowestCode)?.display_label ?? "Unclassified";
  // Null until the ladder loads: then nothing is filtered (display only).
  const visibleCodes = useMemo(
    () => (ladder.length ? new Set(visibleLevels(ladder).map((r) => r.code)) : null),
    [ladder]
  );
  /** A user's held levels as chips: every visible level they hold, the
   *  lowest only when it is all they hold. Falls back to `clearance`. */
  const userLevels = useCallback(
    (u: AdminUser): Level[] => {
      const all = (u.levels?.length ? u.levels : u.clearance ? [u.clearance] : []).filter(
        (l) => !visibleCodes || visibleCodes.has(l.code)
      );
      const beyond = all.filter((l) => l.code !== lowestCode);
      return beyond.length ? beyond : all;
    },
    [visibleCodes, lowestCode]
  );

  const usernameInvalid = newUsername.trim().length > 0 && !USERNAME_RE.test(newUsername.trim());
  const emailInvalid = newEmail.trim().length > 0 && !EMAIL_RE.test(newEmail.trim());

  async function createUser(event: React.FormEvent) {
    event.preventDefault();
    if (usernameInvalid || emailInvalid) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await cp<{ id: string; username: string; temp_password: string }>(
        "/api/users",
        {
          method: "POST",
          body: JSON.stringify({
            username: newUsername.trim(),
            display_name: newDisplayName.trim() || null,
            email: newEmail.trim() || null
          })
        }
      );
      setTempPassword({ username: created.username, value: created.temp_password });
      // GRP-02: All Users grants nothing, so a fresh account can do nothing yet.
      setNotice(
        `${created.username} created. This account has no permissions yet — add them to a role in Roles & permissions.`
      );
      setNewUsername("");
      setNewDisplayName("");
      setNewEmail("");
      setCreateOpen(false);
      await load();
    } catch (err) {
      const detail = err instanceof ApiError ? String(err.detail ?? err.message) : "Create failed.";
      // USR-06: the 409 matches case-insensitively and includes deactivated
      // accounts, which the list hides by default — point at the way to find it.
      setError(
        err instanceof ApiError && err.status === 409
          ? `${detail}. A deactivated account may already use this name — tick "Show deactivated" to find it and reactivate it instead.`
          : detail
      );
    } finally {
      setBusy(false);
    }
  }

  async function action(
    user: AdminUser,
    kind: "deactivate" | "reset-password" | "reset-totp" | "unlock" | "sign-out"
  ) {
    setError(null);
    setNotice(null);
    const who = formatIdentity(user.display_name, user.username);
    try {
      if (kind === "deactivate") {
        // USR-07: say what is kept, so nobody hesitates to disable a leaver
        // for fear of deleting evidence.
        if (!window.confirm(
          `Deactivate ${who}? This signs them out now and blocks sign-in. ` +
          "Their roles, uploads and audit history are kept; you can reactivate later."
        )) return;
        await cp(`/api/users/${user.id}/deactivate`, { method: "POST", body: "{}" });
        setNotice(`${user.username} deactivated.`);
      } else if (kind === "reset-password") {
        if (!window.confirm(`Reset ${who}'s password? Their sessions end immediately.`)) return;
        const result = await cp<{ temp_password: string }>(
          `/api/users/${user.id}/reset-password`,
          { method: "POST", body: "{}" }
        );
        setTempPassword({ username: user.username, value: result.temp_password });
      } else if (kind === "reset-totp") {
        // USR-15: a reset LOWERS sign-in to password only and leaves open
        // sessions running — the opposite of the "lock it down" an admin
        // reaching for it after a stolen phone expects.
        if (!window.confirm(
          `Reset ${who}'s two-factor? This removes their authenticator. They can sign in with ` +
          "their password only until they set it up again in Profile & Security. Open sessions " +
          "are not ended; use Reset password or Sign out everywhere to end them as well."
        )) return;
        await cp(`/api/users/${user.id}/reset-totp`, { method: "POST", body: "{}" });
        setNotice(`${user.username}'s two-factor was removed; they can set it up again from Profile & Security.`);
      } else if (kind === "unlock") {
        // USR-04: clears the sign-in lock only; the password is unchanged.
        await cp(`/api/users/${user.id}/unlock`, { method: "POST", body: "{}" });
        setNotice(`${user.username} can sign in again. Their password is unchanged.`);
      } else {
        // USR-20: end sessions without a password change or a deactivation.
        if (!window.confirm(
          `Sign ${who} out of every session now? Their password and account are unchanged; ` +
          "they can sign in again straight away."
        )) return;
        await cp(`/api/users/${user.id}/sign-out`, { method: "POST", body: "{}" });
        setNotice(`${user.username} was signed out everywhere.`);
      }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Action failed.");
    }
  }

  // USR-07: reactivation restores the old password and every old group (and
  // so the old clearance) without forcing a change. Confirmed in a row panel
  // that shows exactly that, with an opt-in password reset.
  async function confirmReactivate(user: AdminUser) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await cp(`/api/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ reactivate: true })
      });
      if (alsoReset) {
        const result = await cp<{ temp_password: string }>(
          `/api/users/${user.id}/reset-password`,
          { method: "POST", body: "{}" }
        );
        setTempPassword({ username: user.username, value: result.temp_password });
      }
      setNotice(`${user.username} reactivated.`);
      setRowPanel(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Action failed.");
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const user = users.find((u) => u.id === editing.id);
    if (!user) return;
    const displayName = editing.displayName.trim();
    const email = editing.email.trim();
    // PATCH treats an absent field as "unchanged"; an empty string clears it.
    const body: { display_name?: string; email?: string } = {};
    if (displayName !== (user.display_name ?? "")) body.display_name = displayName;
    if (email !== (user.email ?? "")) body.email = email;
    if (Object.keys(body).length === 0) {
      setEditing(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await cp(`/api/users/${user.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setNotice(`${user.username} updated.`);
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Save failed.");
    } finally {
      setBusy(false);
    }
  }

  function openEdit(user: AdminUser) {
    setRowPanel(null);
    setEditing({ id: user.id, displayName: user.display_name ?? "", email: user.email ?? "" });
  }

  function openReactivate(user: AdminUser) {
    setEditing(null);
    setAlsoReset(false);
    setRowPanel({ id: user.id, kind: "reactivate" });
  }

  // USR-09: the group list is read on demand (groups.manage-gated), never on
  // page load — an admin with only users.manage never asks for it.
  async function openGroups(user: AdminUser) {
    setEditing(null);
    setGroupError(null);
    setGroupRows(null);
    setRowPanel({ id: user.id, kind: "groups" });
    try {
      const data = await cp<{ groups: GroupRow[] }>("/api/groups");
      const rows = data.groups.filter((g) => g.name !== EVERYONE_GROUP);
      setGroupRows(rows);
      setCheckedGroups(new Set(rows.filter((g) => user.groups.includes(g.name)).map((g) => g.id)));
    } catch {
      setGroupError("Couldn't load roles.");
    }
  }

  /**
   * USR-09 — the person-centred group save. Each changed group is written
   * through the EXISTING whole-set members PUT: that group's current member
   * user_ids, plus or minus this one person.
   *
   * - Membership is re-read immediately before writing, so a stale list
   *   cannot put back someone another admin removed a moment ago.
   * - `agent_ids` is NEVER sent: on that PUT the field REPLACES the group's
   *   agent set (WP-A1), so including it from here could silently strip
   *   agents this screen never showed.
   * - Additions go before removals — the order the administrator floor needs
   *   ("add before remove"). The server's floor guard is still the authority.
   * - GRP-04's spirit: adding to a group that confers administration or a
   *   clearance grant is confirmed first; so is any removal.
   */
  async function saveGroups(user: AdminUser) {
    setBusy(true);
    setError(null);
    setNotice(null);
    let current = "";
    try {
      const [fresh, gdata] = await Promise.all([
        cp<{ users: AdminUser[] }>("/api/users"),
        cp<{ groups: GroupRow[] }>("/api/groups")
      ]);
      const freshUser = fresh.users.find((u) => u.id === user.id);
      if (!freshUser) throw new Error("gone");
      const editable = gdata.groups.filter((g) => g.name !== EVERYONE_GROUP);
      const adds = editable.filter((g) => checkedGroups.has(g.id) && !freshUser.groups.includes(g.name));
      const removes = editable.filter((g) => !checkedGroups.has(g.id) && freshUser.groups.includes(g.name));
      if (!adds.length && !removes.length) {
        setRowPanel(null);
        return;
      }
      if (!confirmGroupChanges(freshUser, adds, removes)) return;
      for (const g of [...adds, ...removes]) {
        current = g.name;
        const members = fresh.users.filter((u) => u.groups.includes(g.name)).map((u) => u.id);
        const user_ids = adds.includes(g)
          ? Array.from(new Set([...members, user.id]))
          : members.filter((id) => id !== user.id);
        await cp(`/api/groups/${g.id}/members`, {
          method: "PUT",
          body: JSON.stringify({ user_ids })
        });
      }
      setNotice(`${user.username}'s roles were updated.`);
      setRowPanel(null);
    } catch (err) {
      const detail = err instanceof ApiError ? String(err.detail ?? err.message) : "Save failed.";
      setError(current ? `Couldn't change ${current}: ${detail}` : detail);
    } finally {
      setBusy(false);
      await load();
    }
  }

  function confirmGroupChanges(user: AdminUser, adds: GroupRow[], removes: GroupRow[]): boolean {
    if (typeof window === "undefined") return true;
    const who = formatIdentity(user.display_name, user.username);
    const lines: string[] = [];
    const weightyAdds = adds.filter((g) => grantsAdmin(g) || grantedLevels(g, lowestCode).length);
    if (weightyAdds.length) {
      lines.push(`Adding ${who} to:`);
      for (const g of weightyAdds) {
        const what: string[] = [];
        if (grantsAdmin(g)) what.push("they will be able to manage users, roles and permissions");
        const granted = grantedLevels(g, lowestCode);
        if (granted.length) {
          what.push(
            `${w.roleSees(granted.map((l) => l.display_label).join(", "))} — they will be able to read material at ${granted.length === 1 ? "that level" : "those levels"}`
          );
        }
        lines.push(`  • ${g.name}: ${what.join("; ")}`);
      }
    }
    if (removes.length) {
      if (lines.length) lines.push("");
      lines.push(`Removing ${who} from:`);
      for (const g of removes) {
        lines.push(
          grantsAdmin(g)
            ? `  • ${g.name}: they will lose the ability to manage roles, users and permissions`
            : `  • ${g.name}`
        );
      }
    }
    if (!lines.length) return true;   // only plain additions: nothing to ask
    // Removing YOURSELF from an administrator group: type the username, as
    // GroupsScreen asks (UX5-β) — a click is too cheap.
    if (user.id === meId && removes.some(grantsAdmin)) {
      lines.push(
        "",
        "THIS IS YOU. You may lose access to this screen immediately.",
        `Type your username (${meUsername}) to confirm:`
      );
      const typed = window.prompt(lines.join("\n"), "");
      return typed !== null && typed.trim() === meUsername;
    }
    return window.confirm(lines.join("\n"));
  }

  // WP-UX8 (γ): display-only filter; never changes what the API returned.
  // USR-06: deactivated accounts are left out of the plain list unless asked
  // for — but a search always includes them, labelled, so re-creating
  // "jsmith" finds the old jsmith to reactivate instead.
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return showDeactivated ? users : users.filter((u) => u.is_active);
    return users.filter((u) =>
      [u.username, u.display_name ?? "", u.email ?? "", u.groups.join(" ")]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }, [users, query, showDeactivated]);
  const activeCount = users.filter((u) => u.is_active).length;
  const deactivatedCount = users.length - activeCount;
  // USR-17 (count part): who to chase while two-factor stays opt-in.
  const twoFactorCount = users.filter((u) => u.is_active && u.totp_enabled).length;

  // WP-UX8 (γ): the wireframe's page header (count + search + "+ New user"),
  // with the create form behind that button instead of always open, and the
  // table in a card. Same API calls, confirmations and copy as before.
  return (
    <div className="container k-os-admin k-admin-page">
      <AdminPageHeader
        title="User Management"
        help="users"
        subtitle={
          loading
            ? "Loading…"
            : `${users.length} users · ${activeCount} active · Local authentication`
        }
        actions={
          <>
            <input
              type="search"
              className="k-input"
              placeholder="Search users…"
              aria-label="Search users"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              className="k-btn k-btn-primary k-btn-sm"
              type="button"
              aria-expanded={createOpen}
              onClick={() => setCreateOpen((open) => !open)}
            >
              {createOpen ? "Close" : "+ New user"}
            </button>
          </>
        }
        error={error}
        notice={notice}
      />

      {!loading && users.length ? (
        <div className="k-usr-summary">
          <span data-testid="two-factor-count">
            {twoFactorCount} of {activeCount} active accounts use two-factor.
          </span>
          <label className="k-usr-toggle">
            <input
              type="checkbox"
              checked={showDeactivated}
              onChange={(e) => setShowDeactivated(e.target.checked)}
            />
            Show deactivated ({deactivatedCount})
          </label>
        </div>
      ) : null}

      {tempPassword ? (
        <div className="k-card-sm" style={{ border: "1px solid var(--gold)", background: "var(--amber-bg)" }}>
          <strong style={{ fontFamily: "var(--font-body)" }}>
            One-time temporary password for {tempPassword.username}:
          </strong>
          <code className="k-mono" style={{ display: "block", margin: "8px 0", fontSize: 15 }}>{tempPassword.value}</code>
          <p className="k-muted" style={{ margin: 0 }}>
            Shown once — hand it to the user securely. They must change it at first login.
          </p>
          <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => setTempPassword(null)} style={{ marginTop: 8 }}>
            Dismiss
          </button>
        </div>
      ) : null}

      {createOpen ? (
        <form onSubmit={createUser} className="k-card-sm k-admin-panel">
          <h2>New user</h2>
          <p className="k-admin-note">
            They get a one-time temporary password, shown once here, and must change it at first login.
          </p>
          {/* USR-19: visible labels, and the username rule before the server
              rejects it. */}
          <div className="k-admin-panel-row k-usr-create">
            <label className="k-usr-field" htmlFor="usr-new-username">
              <span>Username</span>
              <input
                id="usr-new-username"
                className="k-input"
                placeholder="e.g. j.smith"
                aria-describedby="usr-username-rule"
                aria-invalid={usernameInvalid || undefined}
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                style={{ width: 180 }}
                autoFocus
              />
            </label>
            <label className="k-usr-field" htmlFor="usr-new-display">
              <span>Display name</span>
              <input
                id="usr-new-display"
                className="k-input"
                placeholder="optional"
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                style={{ width: 220 }}
              />
            </label>
            <label className="k-usr-field" htmlFor="usr-new-email">
              <span>Email</span>
              <input
                id="usr-new-email"
                className="k-input"
                type="email"
                placeholder="optional"
                aria-invalid={emailInvalid || undefined}
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                style={{ width: 240 }}
              />
            </label>
            <button
              className="k-btn k-btn-primary"
              type="submit"
              disabled={busy || newUsername.trim().length < 3 || usernameInvalid || emailInvalid}
            >
              {busy ? "Creating..." : "+ Create user"}
            </button>
          </div>
          <p id="usr-username-rule" className={usernameInvalid ? "k-usr-rule k-usr-rule-bad" : "k-usr-rule"}>
            Username: 3–64 characters — letters, numbers, and . _ - only. This is their sign-in
            name and can&apos;t be changed later.
          </p>
          {emailInvalid ? (
            <p className="k-usr-rule k-usr-rule-bad">That email address doesn&apos;t look complete (name@example.org).</p>
          ) : null}
        </form>
      ) : null}

      <section className="k-admin-table">
        <div className="k-card">
          {loading ? (
            <p className="k-admin-empty">Loading users...</p>
          ) : (
            <table ref={tableRef} className="k-table k-table-stack k-stack-980 k-stack-actions-last">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Roles</th>
                  <th>{w.canSee}</th>
                  <th>Status</th>
                  <th>Two-factor</th>
                  <th>Last login</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((user) => {
                  const status = statusOf(user);
                  const created = formatDate(user.created_at);
                  const lockMinutes = user.lock_seconds ? Math.ceil(user.lock_seconds / 60) : 0;
                  // USR-09: All Users is on every row and says nothing; the
                  // footnote under the table says it once.
                  const groups = user.groups.filter((g) => g !== EVERYONE_GROUP);
                  const isMe = user.id === meId;
                  return (
                  <Fragment key={user.id}>
                  <tr className={user.is_active ? undefined : "k-usr-inactive"} style={{ opacity: user.is_active ? 1 : 0.55 }}>
                    <td>
                      <div className="k-admin-who">
                        <strong>
                          {user.display_name || user.username}
                          {isMe ? <span className="k-muted"> (you)</span> : null}
                        </strong>
                        {user.display_name ? <span>{user.username}</span> : null}
                        {user.email ? <span>{user.email}</span> : null}
                        {created ? <span>Created {created}</span> : null}
                      </div>
                    </td>
                    <td>{groups.join(", ") || "—"}</td>
                    <td>
                      {/* WP1a-4b: clearance is DERIVED (max ceiling across the
                          user's groups) — it is edited on the Groups screen,
                          so the badge deep-links there instead of pretending
                          to be editable here. */}
                      {/* WP-AC3b: every level the user holds (a set, from all
                          their groups), not only the most sensitive. */}
                      <a
                        href="/admin/groups"
                        title={`Can see (from all their roles): ${
                          userLevels(user).map((l) => l.display_label).join(", ") || baseName
                        } — change what a role can see in Roles & permissions`}
                        style={{ display: "inline-flex", flexWrap: "wrap", gap: 4, textDecoration: "none" }}
                        data-testid="user-levels"
                      >
                        {userLevels(user).length ? (
                          userLevels(user).map((l) => (
                            <span key={l.code} className={clearanceChipClass(l.rank)} style={{ whiteSpace: "nowrap" }}>
                              {l.display_label}
                            </span>
                          ))
                        ) : (
                          <span className={clearanceChipClass(0)}>{baseName}</span>
                        )}
                      </a>
                    </td>
                    <td>
                      <div className="k-usr-status">
                        <span className={`k-chip ${status.chip}`} title={status.title}>{status.label}</span>
                        {lockMinutes ? (
                          <span
                            className="k-chip k-chip-red"
                            title="Too many failed sign-ins. Unlock to let them try again now, or wait for it to lift."
                          >
                            Sign-in locked · {lockMinutes} min left
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {user.totp_enabled
                        ? <span className="k-chip k-chip-green">On</span>
                        : <span className="k-chip k-chip-slate">Off</span>}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {user.last_login_at ? new Date(user.last_login_at).toLocaleString() : "Never"}
                    </td>
                    <td>
                      <div className="k-admin-rowactions k-usr-actions">
                        <button
                          className="k-btn k-btn-secondary k-btn-sm"
                          type="button"
                          disabled={editing?.id === user.id}
                          onClick={() => openEdit(user)}
                        >
                          Edit
                        </button>
                        {canManageGroups ? (
                          <button
                            className="k-btn k-btn-secondary k-btn-sm"
                            type="button"
                            aria-expanded={rowPanel?.id === user.id && rowPanel.kind === "groups"}
                            onClick={() => openGroups(user)}
                          >
                            Roles…
                          </button>
                        ) : null}
                        {lockMinutes ? (
                          <button className="k-btn k-btn-primary k-btn-sm" type="button" onClick={() => action(user, "unlock")}>
                            Unlock
                          </button>
                        ) : null}
                        {/* USR-18: the server refuses self-deactivation (409),
                            so it is not offered on your own row. */}
                        {isMe ? null : user.is_active ? (
                          <button className="k-btn k-btn-danger k-btn-sm" type="button" onClick={() => action(user, "deactivate")}>Deactivate</button>
                        ) : (
                          <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => openReactivate(user)}>Reactivate</button>
                        )}
                        {/* USR-01: a self-reset revokes your own session before
                            the temp password can be shown, locking you out. */}
                        {isMe ? (
                          <a
                            className="k-btn k-btn-secondary k-btn-sm"
                            href="/profile"
                            title="Your own password is changed in Profile & Security — a reset here would sign you out before you saw the new one."
                          >
                            Change password
                          </a>
                        ) : (
                          <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => action(user, "reset-password")}>Reset password</button>
                        )}
                        <details className="k-usr-more">
                          <summary className="k-btn k-btn-secondary k-btn-sm" aria-label={`More actions for ${user.username}`}>More</summary>
                          <div className="k-usr-more-menu">
                            <button type="button" disabled={!user.totp_enabled} onClick={() => action(user, "reset-totp")}>
                              Reset two-factor
                            </button>
                            {/* USR-20: not on your own row — it would end the
                                session making the request (the server refuses
                                it too). Sign out is in the account menu. */}
                            {isMe ? null : (
                              <button type="button" onClick={() => action(user, "sign-out")}>
                                Sign out everywhere
                              </button>
                            )}
                            {/* USR-10: who did what — the audit log filtered
                                to this person as the actor. */}
                            {canViewAudit ? (
                              <a href={`/admin/audit?actor=${encodeURIComponent(user.id)}&who=${encodeURIComponent(formatIdentity(user.display_name, user.username))}`}>
                                View activity
                              </a>
                            ) : null}
                          </div>
                        </details>
                      </div>
                    </td>
                  </tr>
                  {/* USR-03: the edit form gets its own full-width row under
                      the user, laid out like the New user form, rather than
                      being squeezed into the narrow User cell. */}
                  {editing?.id === user.id ? (
                    <tr className="k-admin-editrow">
                      <td colSpan={7}>
                        <form onSubmit={saveEdit} aria-label={`Edit ${user.username}`}>
                          <div className="k-admin-panel-row" style={{ marginTop: 0 }}>
                            <input
                              className="k-input"
                              placeholder="display name"
                              aria-label="Display name"
                              value={editing.displayName}
                              onChange={(e) => setEditing({ ...editing, displayName: e.target.value })}
                              maxLength={128}
                              style={{ width: 220 }}
                              autoFocus
                            />
                            <input
                              className="k-input"
                              type="email"
                              placeholder="email"
                              aria-label="Email"
                              value={editing.email}
                              onChange={(e) => setEditing({ ...editing, email: e.target.value })}
                              maxLength={256}
                              style={{ width: 260 }}
                            />
                            <button className="k-btn k-btn-primary k-btn-sm" type="submit" disabled={busy}>
                              {busy ? "Saving..." : "Save"}
                            </button>
                            <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => setEditing(null)}>
                              Cancel
                            </button>
                          </div>
                          <p className="k-admin-note" style={{ marginTop: 6 }}>
                            The username <span className="k-mono">{user.username}</span> is the sign-in name used
                            throughout the audit log and can&apos;t be changed.
                          </p>
                        </form>
                      </td>
                    </tr>
                  ) : null}
                  {rowPanel?.id === user.id && rowPanel.kind === "reactivate" ? (
                    <tr className="k-admin-editrow">
                      <td colSpan={7}>
                        <div role="group" aria-label={`Reactivate ${user.username}`} className="k-usr-panel">
                          <p className="k-usr-panel-lead">
                            Reactivate {formatIdentity(user.display_name, user.username)}? They get back their
                            old password and these roles:{" "}
                            <strong>{groups.join(", ") || "none besides All Users"}</strong>. They can see{" "}
                            <strong>{userLevels(user).map((l) => l.display_label).join(", ") || baseName}</strong>.
                          </p>
                          <label className="k-usr-toggle">
                            <input type="checkbox" checked={alsoReset} onChange={(e) => setAlsoReset(e.target.checked)} />
                            Also reset their password (recommended if the old one may have been shared or written down)
                          </label>
                          <div className="k-admin-panel-row">
                            <button className="k-btn k-btn-primary k-btn-sm" type="button" disabled={busy} onClick={() => confirmReactivate(user)}>
                              {busy ? "Reactivating..." : "Reactivate"}
                            </button>
                            <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => setRowPanel(null)}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                  {rowPanel?.id === user.id && rowPanel.kind === "groups" ? (
                    <tr className="k-admin-editrow">
                      <td colSpan={7}>
                        <div role="group" aria-label={`Roles for ${user.username}`} className="k-usr-panel">
                          <p className="k-usr-panel-lead">
                            Roles for {formatIdentity(user.display_name, user.username)}. What they can do and
                            see comes from these roles. Everyone is also in All Users.
                          </p>
                          {groupError ? <p className="k-chip k-chip-red">{groupError}</p> : null}
                          {!groupRows && !groupError ? <p className="k-admin-note">Loading roles…</p> : null}
                          {groupRows ? (
                            <ul className="k-usr-grouplist">
                              {groupRows.map((g) => (
                                <li key={g.id}>
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={checkedGroups.has(g.id)}
                                      onChange={(e) => {
                                        const next = new Set(checkedGroups);
                                        if (e.target.checked) next.add(g.id);
                                        else next.delete(g.id);
                                        setCheckedGroups(next);
                                      }}
                                    />
                                    {g.name}
                                    {grantsAdmin(g) ? <span className="k-usr-tag">administrator</span> : null}
                                    {grantedLevels(g, lowestCode).length ? (
                                      <span className="k-usr-tag">
                                        grants {grantedLevels(g, lowestCode).map((l) => l.display_label).join(", ")}
                                      </span>
                                    ) : null}
                                  </label>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <div className="k-admin-panel-row">
                            <button
                              className="k-btn k-btn-primary k-btn-sm"
                              type="button"
                              disabled={busy || !groupRows}
                              onClick={() => saveGroups(user)}
                            >
                              {busy ? "Saving..." : "Save roles"}
                            </button>
                            <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => setRowPanel(null)}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          {!loading && shown.length === 0 ? (
            <p className="k-admin-empty">
              {query.trim()
                ? `No user matches “${query.trim()}”.`
                : users.length
                  ? "No active users. Tick \"Show deactivated\" to see deactivated accounts."
                  : "No users yet."}
            </p>
          ) : null}
          {!loading && shown.length ? (
            <p className="k-admin-note k-usr-footnote">Every account is also in All Users, which grants nothing by itself.</p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
