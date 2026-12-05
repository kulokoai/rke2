"use client";

/**
 * External read-only SQL — Phase D-δ rails, minimal UI (WP-S0 connection picker).
 * Schema suggestion chips, Recharts view, XLSX (API) + PDF (client) export.
 */

import { FormEvent, useEffect, useMemo, useState } from "react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { StructuredResultChart } from "@/components/data/StructuredResultChart";
import { formatApiDetail } from "@/components/upload/documentCopy";
import { ApiError, cp } from "@/lib/api/controlPlane";
import { chartSpecFromResult } from "@/lib/structured/chartable";
import { downloadStructuredPdf } from "@/lib/structured/exportPdf";
import { useAuth } from "@/components/providers/AuthSessionProvider";

type Status = { enabled: boolean };
type ConnOpt = { id: string; name: string };
type Suggestion = { kind: string; question: string };

type AskResult = {
  question?: string;
  sql: string;
  columns: string[];
  rows: Record<string, unknown>[];
  row_count: number;
  truncated: boolean;
};

export function StructuredDataScreen() {
  const { hasPerm } = useAuth();
  const canRun = hasPerm("query.run");

  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [connections, setConnections] = useState<ConnOpt[]>([]);
  const [connectionId, setConnectionId] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [question, setQuestion] = useState("");
  const [sql, setSql] = useState("");
  const [result, setResult] = useState<AskResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const chart = useMemo(
    () =>
      result
        ? chartSpecFromResult(result.columns, result.rows, {
            question: result.question || question
          })
        : null,
    [result, question]
  );

  useEffect(() => {
    if (!canRun) return;
    Promise.all([
      cp<Status>("/api/structured/status"),
      cp<{ connections: ConnOpt[] }>("/api/structured/connections").catch(
        () => ({ connections: [] as ConnOpt[] })
      )
    ])
      .then(([s, c]) => {
        setEnabled(s.enabled);
        setConnections(c.connections);
        if (c.connections.length === 1) setConnectionId(c.connections[0].id);
      })
      .catch((e) =>
        setError(e instanceof ApiError ? String(e.detail) : "Could not load status.")
      );
  }, [canRun]);

  useEffect(() => {
    if (!canRun || !connectionId) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    cp<{ suggestions: Suggestion[] }>(
      `/api/structured/suggestions?connection_id=${encodeURIComponent(connectionId)}`
    )
      .then((out) => {
        if (!cancelled) setSuggestions(out.suggestions ?? []);
      })
      .catch(() => {
        if (!cancelled) setSuggestions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [canRun, connectionId]);

  async function onAsk(e: FormEvent) {
    e.preventDefault();
    if (!question.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await cp<AskResult>("/api/structured/ask", {
        method: "POST",
        body: JSON.stringify({
          question: question.trim(),
          connection_id: connectionId || null
        })
      });
      setResult(out);
      setSql(out.sql);
    } catch (err) {
      setResult(null);
      setError(
        err instanceof ApiError
          ? formatApiDetail(err.detail, err.message || "Ask failed.")
          : "Ask failed."
      );
    } finally {
      setBusy(false);
    }
  }

  async function onRunSql(e: FormEvent) {
    e.preventDefault();
    if (!sql.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await cp<AskResult>("/api/structured/sql", {
        method: "POST",
        body: JSON.stringify({
          sql: sql.trim(),
          connection_id: connectionId || null
        })
      });
      setResult(out);
      setSql(out.sql);
    } catch (err) {
      setResult(null);
      setError(
        err instanceof ApiError
          ? formatApiDetail(err.detail, err.message || "SQL failed.")
          : "SQL failed."
      );
    } finally {
      setBusy(false);
    }
  }

  async function onExportXlsx() {
    if (!sql.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/structured/export", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Kuloko-CSRF": "1"
        },
        body: JSON.stringify({
          sql: sql.trim(),
          connection_id: connectionId || null
        }),
        cache: "no-store"
      });
      if (!response.ok) {
        let detail: unknown;
        try {
          detail = (await response.json())?.detail;
        } catch {
          detail = await response.text();
        }
        throw new ApiError(response.status, detail);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `kuloko-query-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice("Excel download started.");
    } catch (err) {
      setError(
        err instanceof ApiError
          ? formatApiDetail(err.detail, err.message || "Excel export failed.")
          : "Excel export failed."
      );
    } finally {
      setBusy(false);
    }
  }

  function onExportPdf() {
    if (!result || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      downloadStructuredPdf({
        sql: result.sql || sql,
        question: result.question || question || undefined,
        columns: result.columns,
        rows: result.rows,
        chart
      });
      setNotice("PDF download started (chart + table).");
    } catch {
      setError("PDF export failed.");
    } finally {
      setBusy(false);
    }
  }

  if (!canRun) {
    return (
      <div className="k-page">
        <AdminPageHeader title="Data" subtitle="Structured database query" />
        <p className="k-muted">You do not have permission to run queries.</p>
      </div>
    );
  }

  if (enabled === false) {
    return (
      <div className="k-page">
        <AdminPageHeader title="Data" subtitle="Structured database query" />
        <p className="k-muted">
          No database connections are enabled. An administrator can add one under
          Connections.
        </p>
      </div>
    );
  }

  return (
    <div className="k-page">
      <AdminPageHeader
        title="Data"
        subtitle="Ask in plain language. The SQL always shows before you trust the numbers."
        error={error}
        notice={notice}
      />

      {connections.length > 0 ? (
        <label className="k-card" style={{ display: "block", marginBottom: 16 }}>
          Connection
          <select
            className="k-input"
            value={connectionId}
            onChange={(e) => setConnectionId(e.target.value)}
            disabled={busy}
          >
            <option value="">Select…</option>
            {connections.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
      ) : null}

      {suggestions.length > 0 ? (
        <div className="k-card" style={{ marginBottom: 16 }}>
          <p className="k-muted" style={{ marginBottom: 8 }}>
            Questions this schema can answer (from tables and columns — not the model):
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {suggestions.map((s) => (
              <button
                key={s.question}
                type="button"
                className="k-btn k-btn-secondary k-btn-sm"
                disabled={busy}
                onClick={() => setQuestion(s.question)}
              >
                {s.question}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <form className="k-card" onSubmit={onAsk} style={{ marginBottom: 16 }}>
        <label htmlFor="structured-q">Question</label>
        <textarea
          id="structured-q"
          className="k-input"
          rows={3}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="e.g. How many unpaid invoices are there, and what is the total amount?"
          disabled={busy || enabled === null}
        />
        <div style={{ marginTop: 12 }}>
          <button
            className="k-btn k-btn-primary"
            type="submit"
            disabled={busy || !question.trim() || (connections.length > 0 && !connectionId)}
          >
            {busy ? "Working…" : "Ask"}
          </button>
        </div>
      </form>

      <form className="k-card" onSubmit={onRunSql} style={{ marginBottom: 16 }}>
        <label htmlFor="structured-sql">SQL (editable — SELECT only)</label>
        <textarea
          id="structured-sql"
          className="k-input"
          rows={6}
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          spellCheck={false}
          style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
          disabled={busy || enabled === null}
        />
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className="k-btn k-btn-secondary"
            type="submit"
            disabled={busy || !sql.trim() || (connections.length > 0 && !connectionId)}
          >
            Run SQL
          </button>
          <button
            className="k-btn k-btn-secondary"
            type="button"
            disabled={busy || !sql.trim() || (connections.length > 0 && !connectionId)}
            onClick={onExportXlsx}
          >
            Download Excel
          </button>
          <button
            className="k-btn k-btn-secondary"
            type="button"
            disabled={busy || !result}
            onClick={onExportPdf}
            title="PDF includes the chart/metric when the result is chartable"
          >
            Download PDF
          </button>
        </div>
      </form>

      {result ? (
        <div className="k-card">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              marginBottom: 8,
              flexWrap: "wrap"
            }}
          >
            <p className="k-muted" style={{ margin: 0 }}>
              {result.row_count} row{result.row_count === 1 ? "" : "s"}
              {result.truncated ? " (truncated at row cap)" : ""}
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                className="k-btn k-btn-secondary k-btn-sm"
                type="button"
                disabled={busy || !sql.trim()}
                onClick={onExportXlsx}
              >
                Download Excel
              </button>
              <button
                className="k-btn k-btn-secondary k-btn-sm"
                type="button"
                disabled={busy}
                onClick={onExportPdf}
              >
                Download PDF
              </button>
            </div>
          </div>
          {result.row_count === 0 ? (
            <p className="k-muted" style={{ marginBottom: 8 }}>
              The SQL ran successfully but matched no rows. Check the WHERE
              clause (for unpaid invoices use invoices.paid = false — order
              status is not &quot;Outstanding&quot;).
            </p>
          ) : null}
          {chart ? <StructuredResultChart spec={chart} /> : null}
          {result.columns.length === 0 ? (
            <p className="k-muted">No columns returned.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="k-table">
                <thead>
                  <tr>
                    {result.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, i) => (
                    <tr key={i}>
                      {result.columns.map((c) => (
                        <td key={c}>{formatCell(row[c])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
