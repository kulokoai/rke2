"use client";

/**
 * WP-S0 — external Postgres connection registry (structured.manage).
 * Passwords are write-only: never returned by the API, never shown after save.
 * Allowed tables + Ask context are editable on saved connections.
 */

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { formatApiDetail } from "@/components/upload/documentCopy";
import { ApiError, cp } from "@/lib/api/controlPlane";
import { useAuth } from "@/components/providers/AuthSessionProvider";

function errText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    return formatApiDetail(err.detail, err.message || fallback) || fallback;
  }
  return fallback;
}

type Connection = {
  id: string;
  name: string;
  host: string;
  port: number;
  dbname: string;
  username: string;
  sslmode: string;
  allowed_tables: string;
  ask_notes: string;
  enabled: boolean;
  deactivated_at: string | null;
  last_tested_at: string | null;
  last_test_ok: boolean | null;
  last_test_detail: string | null;
};

type EditDraft = {
  allowed_tables: string;
  ask_notes: string;
  password: string;
};

const EMPTY = {
  name: "",
  host: "",
  port: 5432,
  dbname: "",
  username: "",
  password: "",
  sslmode: "prefer",
  // Empty = at query time, use every public table the DB role can SELECT.
  // Do not pre-fill commerce demo names — that silently breaks rapsheet DBs.
  allowed_tables: "",
  ask_notes: "",
  enabled: true
};

const ASK_NOTES_HINT =
  "Domain glossary for Ask (NL→SQL). Example lines:\n" +
  "age → date_part('year', age(suspects.dob))\n" +
  "arrested in the last year → arrests.arrest_date >= CURRENT_DATE - INTERVAL '1 year'\n" +
  "join suspects to arrests on suspect_id";

const RAPSHEET_TABLES =
  "arrests,case_suspects,cases,evidence,interviews,officers,suspects,witnesses";

export function ConnectionsScreen() {
  const { hasPerm } = useAuth();
  const can = hasPerm("structured.manage");

  const [rows, setRows] = useState<Connection[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [edits, setEdits] = useState<Record<string, EditDraft>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!can) return;
    try {
      const data = await cp<{ connections: Connection[] }>(
        "/api/admin/structured/connections"
      );
      setRows(data.connections);
      const next: Record<string, EditDraft> = {};
      for (const c of data.connections) {
        next[c.id] = {
          allowed_tables: c.allowed_tables || "",
          ask_notes: c.ask_notes || "",
          password: ""
        };
      }
      setEdits(next);
      setError(null);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 403
          ? "You do not have permission to manage connections."
          : "Failed to load connections."
      );
    }
  }, [can]);

  useEffect(() => {
    load();
  }, [load]);

  function patchEdit(id: string, patch: Partial<EditDraft>) {
    setEdits((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || { allowed_tables: "", ask_notes: "", password: "" }), ...patch }
    }));
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await cp("/api/admin/structured/connections", {
        method: "POST",
        body: JSON.stringify(form)
      });
      setForm(EMPTY);
      setNotice("Connection saved.");
      await load();
    } catch (err) {
      setError(errText(err, "Save failed."));
    } finally {
      setBusy(false);
    }
  }

  async function onTestDraft() {
    if (busy || !form.password) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await cp<{ ok: boolean; result: { allowed_visible: string[] } }>(
        "/api/admin/structured/connections/test-draft",
        { method: "POST", body: JSON.stringify(form) }
      );
      const n = out.result?.allowed_visible?.length ?? 0;
      setNotice(`Draft connection OK — ${n} allowed table(s) visible.`);
    } catch (err) {
      setError(errText(err, "Test failed."));
    } finally {
      setBusy(false);
    }
  }

  async function onTest(id: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await cp<{ detail: string }>(
        `/api/admin/structured/connections/${id}/test`,
        { method: "POST" }
      );
      setNotice(out.detail);
      await load();
    } catch (err) {
      setError(errText(err, "Test failed."));
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function onToggle(row: Connection) {
    setBusy(true);
    setError(null);
    try {
      await cp(`/api/admin/structured/connections/${row.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !row.enabled })
      });
      await load();
    } catch (err) {
      setError(errText(err, "Update failed."));
    } finally {
      setBusy(false);
    }
  }

  async function onSaveEdit(row: Connection) {
    const draft = edits[row.id];
    if (!draft) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const body: Record<string, string> = {
      allowed_tables: draft.allowed_tables,
      ask_notes: draft.ask_notes
    };
    if (draft.password.trim()) {
      body.password = draft.password.trim();
    }
    try {
      await cp(`/api/admin/structured/connections/${row.id}`, {
        method: "PATCH",
        body: JSON.stringify(body)
      });
      setNotice(`Saved settings for “${row.name}”.`);
      await load();
    } catch (err) {
      setError(errText(err, "Save failed."));
    } finally {
      setBusy(false);
    }
  }

  async function onDeactivate(id: string) {
    if (!window.confirm("Deactivate this connection? Queriers will no longer see it.")) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await cp(`/api/admin/structured/connections/${id}/deactivate`, {
        method: "POST"
      });
      await load();
    } catch (err) {
      setError(errText(err, "Deactivate failed."));
    } finally {
      setBusy(false);
    }
  }

  if (!can) {
    return (
      <div className="k-page">
        <AdminPageHeader title="Connections" />
        <p className="k-muted">You do not have permission to manage connections.</p>
      </div>
    );
  }

  const active = rows.filter((r) => !r.deactivated_at);
  const inactive = rows.filter((r) => r.deactivated_at);

  return (
    <div className="k-page">
      <AdminPageHeader
        title="Connections"
        subtitle="External Postgres databases for live query and (later) ingest. Passwords are never shown after save. Edit allowed tables and Ask context on each saved connection below."
        error={error}
        notice={notice}
      />

      <form className="k-card" onSubmit={onCreate} style={{ marginBottom: 16 }}>
        <h2 className="k-heading">Add connection</h2>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
            gap: 12,
            marginTop: 12
          }}
        >
          <Field label="Name" value={form.name}
            onChange={(v) => setForm({ ...form, name: v })} required />
          <Field label="Host" value={form.host}
            onChange={(v) => setForm({ ...form, host: v })} required />
          <Field label="Port" value={String(form.port)} type="number"
            onChange={(v) => setForm({ ...form, port: Number(v) || 5432 })} />
          <Field label="Database" value={form.dbname}
            onChange={(v) => setForm({ ...form, dbname: v })} required />
          <Field label="Username" value={form.username}
            onChange={(v) => setForm({ ...form, username: v })} required />
          <Field label="Password" value={form.password} type="password"
            onChange={(v) => setForm({ ...form, password: v })} required />
          <label>
            SSL mode
            <select
              className="k-input"
              value={form.sslmode}
              onChange={(e) => setForm({ ...form, sslmode: e.target.value })}
            >
              {["disable", "allow", "prefer", "require", "verify-ca", "verify-full"].map(
                (m) => (
                  <option key={m} value={m}>{m}</option>
                )
              )}
            </select>
          </label>
        </div>
        <label style={{ display: "block", marginTop: 12 }}>
          Allowed tables (comma-separated; leave empty = all tables this user can SELECT)
          <input
            className="k-input"
            value={form.allowed_tables}
            placeholder={RAPSHEET_TABLES}
            onChange={(e) => setForm({ ...form, allowed_tables: e.target.value })}
          />
        </label>
        <label style={{ display: "block", marginTop: 12 }}>
          Ask context
          <textarea
            className="k-input"
            rows={5}
            value={form.ask_notes}
            placeholder={ASK_NOTES_HINT}
            onChange={(e) => setForm({ ...form, ask_notes: e.target.value })}
            style={{ width: "100%", fontFamily: "inherit", resize: "vertical" }}
          />
        </label>
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button className="k-btn k-btn-secondary" type="button" disabled={busy}
            onClick={onTestDraft}>
            Test without saving
          </button>
          <button className="k-btn k-btn-primary" type="submit" disabled={busy}>
            Save
          </button>
        </div>
      </form>

      <div className="k-card">
        <h2 className="k-heading">Saved connections</h2>
        {active.length === 0 ? (
          <p className="k-muted" style={{ marginTop: 8 }}>None yet.</p>
        ) : (
          <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 16 }}>
            {active.map((r) => {
              const draft = edits[r.id] || {
                allowed_tables: r.allowed_tables || "",
                ask_notes: r.ask_notes || "",
                password: ""
              };
              const dirty =
                draft.allowed_tables !== (r.allowed_tables || "") ||
                draft.ask_notes !== (r.ask_notes || "") ||
                draft.password.trim() !== "";
              return (
                <div
                  key={r.id}
                  style={{
                    borderTop: "1px solid var(--k-border, #ddd)",
                    paddingTop: 12
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 8,
                      alignItems: "baseline",
                      justifyContent: "space-between"
                    }}
                  >
                    <div>
                      <strong>{r.name}</strong>
                      <span className="k-muted" style={{ marginLeft: 8 }}>
                        {r.username}@{r.host}:{r.port}/{r.dbname}
                      </span>
                      <span className="k-muted" style={{ marginLeft: 8 }}>
                        {r.enabled ? "Enabled" : "Disabled"}
                      </span>
                    </div>
                    <div style={{ whiteSpace: "nowrap" }}>
                      <button className="k-btn k-btn-secondary k-btn-sm" type="button"
                        disabled={busy} onClick={() => onTest(r.id)}>
                        Test
                      </button>{" "}
                      <button className="k-btn k-btn-secondary k-btn-sm" type="button"
                        disabled={busy} onClick={() => onToggle(r)}>
                        {r.enabled ? "Disable" : "Enable"}
                      </button>{" "}
                      <button className="k-btn k-btn-secondary k-btn-sm" type="button"
                        disabled={busy} onClick={() => onDeactivate(r.id)}>
                        Deactivate
                      </button>
                    </div>
                  </div>
                  <p className="k-muted" style={{ margin: "8px 0 4px", fontSize: 13 }}>
                    Last test:{" "}
                    {r.last_tested_at
                      ? `${r.last_test_ok ? "OK" : "Fail"} — ${r.last_test_detail || ""}`
                      : "—"}
                  </p>
                  <label style={{ display: "block", marginBottom: 8 }}>
                    Allowed tables
                    <input
                      className="k-input"
                      value={draft.allowed_tables}
                      placeholder={RAPSHEET_TABLES}
                      onChange={(e) =>
                        patchEdit(r.id, { allowed_tables: e.target.value })
                      }
                    />
                  </label>
                  <label style={{ display: "block", marginBottom: 8 }}>
                    New password (leave blank to keep current)
                    <input
                      className="k-input"
                      type="password"
                      value={draft.password}
                      autoComplete="new-password"
                      onChange={(e) =>
                        patchEdit(r.id, { password: e.target.value })
                      }
                    />
                  </label>
                  <label style={{ display: "block" }}>
                    Ask context
                    <textarea
                      className="k-input"
                      rows={4}
                      value={draft.ask_notes}
                      placeholder={ASK_NOTES_HINT}
                      onChange={(e) =>
                        patchEdit(r.id, { ask_notes: e.target.value })
                      }
                      style={{ width: "100%", fontFamily: "inherit", resize: "vertical" }}
                    />
                  </label>
                  <button
                    className="k-btn k-btn-primary k-btn-sm"
                    type="button"
                    style={{ marginTop: 8 }}
                    disabled={busy || !dirty}
                    onClick={() => onSaveEdit(r)}
                  >
                    Save connection settings
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {inactive.length > 0 ? (
          <p className="k-muted" style={{ marginTop: 16 }}>
            Deactivated: {inactive.map((r) => r.name).join(", ")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  required
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
}) {
  return (
    <label>
      {label}
      <input
        className="k-input"
        type={type}
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={type === "password" ? "new-password" : "off"}
      />
    </label>
  );
}
