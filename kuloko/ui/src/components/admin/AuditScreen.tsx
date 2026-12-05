"use client";

/**
 * WP6 — Audit Log viewer (wireframe `audit` screen) over GET /api/audit:
 * filters (event type, outcome, who, date range), pagination,
 * expand-to-detail, CSV export of the filtered trail.
 * Append-only by design — there is no delete anywhere.
 */

import { Fragment, useCallback, useEffect, useState } from "react";
import { useStackedTable } from "@/lib/useStackedTable";
import { ApiError, cp, cpText } from "@/lib/api/controlPlane";
import { formatIdentity } from "@/lib/identity";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { AUDIT_CATEGORIES, describeEvent } from "@/components/admin/auditEvents";

type AuditItem = {
  id: number;
  ts: string;
  actor_user_id: string | null;
  actor_username: string | null;
  actor_display_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  // WP-AC2: on document targets, the name people know (target_id is the
  // document's identity).
  target_display_name?: string | null;
  ip: string | null;
  user_agent: string | null;
  detail: Record<string, unknown>;
  success: boolean;
};

const PAGE_SIZE = 50;
// AUD-03: the server's EXPORT_CAP (routers/audit_log.py); said up front so
// a capped export is never mistaken for the whole trail.
const EXPORT_CAP = 50_000;
// AUD-04: the "Other" choice reveals a typed prefix, for any action the
// static map does not know yet.
const OTHER = "__other";

type ActorOption = { id: string; username: string; display_name: string | null };

/** A datetime-local value ("2026-03-03T09:00", local time) as ISO with offset. */
function localToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** AUD-07: a null actor is either a sign-in attempt (the typed name is in
 *  detail.username) or the system itself — say which. */
function ActorCell({ item }: { item: AuditItem }) {
  const typed = typeof item.detail?.username === "string" ? (item.detail.username as string) : null;
  if (typed) {
    return (
      <span className="k-aud-typed" title="This attempt was not tied to an account. This is the username that was entered.">
        typed “{typed}”
      </span>
    );
  }
  return <span className="k-muted">System</span>;
}

export function AuditScreen() {
  // Narrow windows: rows stack with their column labels (kuloko-responsive.css).
  const tableRef = useStackedTable();
  const [items, setItems] = useState<AuditItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  // AUD-04: a category / action picker. `eventChoice` is the select's
  // value; `actionFilter` is the prefix actually sent (debounced when typed).
  const [eventChoice, setEventChoice] = useState("");
  const [otherPrefix, setOtherPrefix] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [successFilter, setSuccessFilter] = useState<"" | "true" | "false">("");
  // AUD-01 / AUD-02: the API has always taken since/until/actor; the screen
  // now sends them.
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [actor, setActor] = useState<{ id: string; label: string } | null>(null);
  const [actorOptions, setActorOptions] = useState<ActorOption[]>([]);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // USR-10: "View activity" on a Users row lands here as
  // ?actor=<user id>&who=<name>. Read once on mount (not in a state
  // initialiser, which would differ between server and client render), and
  // nothing loads until it has been read — otherwise an unfiltered first
  // request could resolve after the filtered one and overwrite it.
  const [urlRead, setUrlRead] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("actor");
    if (id) setActor({ id, label: params.get("who") || "selected account" });
    // SYS-05: the dashboard's tiles deep-link here (?action=authz.denied).
    // Shown as a typed prefix in the event picker, applied before first load.
    const action = params.get("action");
    if (action) {
      setEventChoice(OTHER);
      setOtherPrefix(action);
      setActionFilter(action);
    }
    setUrlRead(true);
  }, []);
  const [exporting, setExporting] = useState(false);

  // The filter half of the query, shared by the page load and the export so
  // the file holds exactly what the screen says matched.
  const filterParams = useCallback(() => {
    const params = new URLSearchParams();
    if (actionFilter.trim()) params.set("action", actionFilter.trim());
    if (successFilter) params.set("success", successFilter);
    const sinceIso = localToIso(since);
    const untilIso = localToIso(until);
    if (sinceIso) params.set("since", sinceIso);
    if (untilIso) params.set("until", untilIso);
    if (actor) params.set("actor", actor.id);
    return params;
  }, [actionFilter, successFilter, since, until, actor]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = filterParams();
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(offset));
    try {
      const data = await cp<{ total: number; items: AuditItem[] }>(`/api/audit?${params}`);
      setItems(data.items);
      setTotal(data.total);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403
        ? "You do not have permission to view the audit log."
        : "Failed to load audit events.");
    } finally {
      setLoading(false);
    }
  }, [offset, filterParams]);

  useEffect(() => {
    if (urlRead) load();
  }, [load, urlRead]);

  // AUD-04 (UX2 F13): a typed prefix waits for a pause in typing instead of
  // querying on every keystroke.
  useEffect(() => {
    if (eventChoice !== OTHER) return;
    const t = setTimeout(() => { setOffset(0); setActionFilter(otherPrefix); }, 300);
    return () => clearTimeout(t);
  }, [eventChoice, otherPrefix]);

  // The picker lists accounts from /api/users, which needs users.manage. An
  // auditor without it still filters by clicking an Actor cell.
  useEffect(() => {
    cp<{ users: ActorOption[] }>("/api/users")
      .then((d) => setActorOptions(d.users))
      .catch(() => setActorOptions([]));
  }, []);

  const filtered = Boolean(actionFilter.trim() || eventChoice || successFilter || since || until || actor);
  function clearFilters() {
    setOffset(0);
    setEventChoice("");
    setOtherPrefix("");
    setActionFilter("");
    setSuccessFilter("");
    setSince("");
    setUntil("");
    setActor(null);
  }

  function onEventChoice(value: string) {
    setEventChoice(value);
    setOffset(0);
    if (value !== OTHER) setActionFilter(value);
  }

  // AUD-03: the filtered trail as a CSV file, built on the appliance. The
  // server writes its own audit.exported row recording who pulled what.
  async function onExport() {
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const csv = await cpText(`/api/audit/export?${filterParams()}`);
      if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `kuloko-audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }
      setNotice(
        `Exported ${Math.min(total, EXPORT_CAP)} event(s)` +
        (total > EXPORT_CAP ? ` — the newest ${EXPORT_CAP.toLocaleString()} of ${total}; narrow the filter for the rest` : "") +
        ". The export is itself audited."
      );
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403
        ? "You do not have permission to export the audit log."
        : "Export failed.");
    } finally {
      setExporting(false);
    }
  }

  function toggle(id: number) {
    setExpandedId(expandedId === id ? null : id);
  }

  // WP-UX8 (γ): the wireframe's audit page — header with the count, a filter
  // row, the events in a card with paging at its foot. Same query, same
  // columns, same click-to-expand JSON. Still no delete anywhere.
  return (
    <div className="container k-os-admin k-admin-page">
      <AdminPageHeader
        title="Audit Log"
        subtitle={`Append-only · ${total} events match the current filter`}
        actions={
          <>
            <button
              className="k-btn k-btn-secondary k-btn-sm"
              type="button"
              onClick={onExport}
              disabled={exporting || total === 0}
              title={total > EXPORT_CAP ? `Exports the newest ${EXPORT_CAP.toLocaleString()} events` : undefined}
            >
              {exporting ? "Exporting…" : `Export CSV (${Math.min(total, EXPORT_CAP)} events)`}
            </button>
            <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => load()}>
              Refresh
            </button>
          </>
        }
        error={error}
        notice={notice}
      />
      <p className="k-admin-note">
        Append-only record of every auth event, permission denial, admin action,
        query, and ingest. Click an event to see its full detail.
      </p>
      <div className="k-admin-toolbar">
        <select
          className="k-select"
          aria-label="Event type"
          value={eventChoice}
          onChange={(e) => onEventChoice(e.target.value)}
        >
          <option value="">All events</option>
          {AUDIT_CATEGORIES.map((c) => (
            <optgroup key={c.prefix} label={c.label}>
              <option value={c.prefix}>All {c.label.toLowerCase()}</option>
              {c.actions.map((a) => (
                <option key={a} value={a}>{describeEvent(a, {}, true) ?? a}</option>
              ))}
            </optgroup>
          ))}
          <option value={OTHER}>Other (type an action prefix)…</option>
        </select>
        {eventChoice === OTHER ? (
          <input
            className="k-input"
            placeholder="action prefix, e.g. auth. or query.run"
            aria-label="Action prefix"
            value={otherPrefix}
            onChange={(e) => setOtherPrefix(e.target.value)}
            style={{ width: 240 }}
          />
        ) : null}
        <select
          className="k-select"
          aria-label="Outcome"
          value={successFilter}
          onChange={(e) => { setOffset(0); setSuccessFilter(e.target.value as typeof successFilter); }}
        >
          <option value="">success + failure</option>
          <option value="true">success only</option>
          <option value="false">failure only</option>
        </select>
        {actorOptions.length ? (
          <select
            className="k-select"
            aria-label="Who"
            value={actor?.id ?? ""}
            onChange={(e) => {
              setOffset(0);
              const u = actorOptions.find((o) => o.id === e.target.value);
              setActor(u ? { id: u.id, label: formatIdentity(u.display_name, u.username) } : null);
            }}
          >
            <option value="">anyone</option>
            {actor && !actorOptions.some((o) => o.id === actor.id) ? (
              <option value={actor.id}>{actor.label}</option>
            ) : null}
            {actorOptions.map((u) => (
              <option key={u.id} value={u.id}>{formatIdentity(u.display_name, u.username)}</option>
            ))}
          </select>
        ) : actor ? (
          <span className="k-chip k-chip-navy">
            Who: {actor.label}{" "}
            <button type="button" className="k-admin-chipx" aria-label="Clear who" onClick={() => { setOffset(0); setActor(null); }}>×</button>
          </span>
        ) : null}
        <label className="k-admin-field">
          <span>From</span>
          <input
            className="k-input"
            type="datetime-local"
            aria-label="From"
            value={since}
            onChange={(e) => { setOffset(0); setSince(e.target.value); }}
          />
        </label>
        <label className="k-admin-field">
          <span>To</span>
          <input
            className="k-input"
            type="datetime-local"
            aria-label="To"
            value={until}
            onChange={(e) => { setOffset(0); setUntil(e.target.value); }}
          />
        </label>
        {filtered ? (
          <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={clearFilters}>
            Clear filters
          </button>
        ) : null}
      </div>
      <section className="k-admin-table">
        <div className="k-card">
          {/* UX2 F13: only the FIRST load replaces the table; a refetch keeps
              the rows on screen (marked busy) instead of blanking them. */}
          {loading && items.length === 0 ? <p className="k-admin-empty">Loading...</p> : (
            <table ref={tableRef} className="k-table k-table-stack k-stack-860" aria-busy={loading}>
              <thead>
                <tr>
                  <th>Time (your time zone)</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>IP</th>
                  <th title="✗ covers permission refusals, lockouts and failed actions">Result</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const sentence = describeEvent(item.action, item.detail, item.success);
                  return (
                    // Keyed Fragment: the bare <> this used to be gave React no
                    // key for the row pair.
                    <Fragment key={item.id}>
                      <tr
                        className={item.success ? "is-expandable" : "k-row-danger is-expandable"}
                        onClick={() => toggle(item.id)}
                        // AUD-08 (UX2 F3): reachable and operable by keyboard.
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(item.id); }
                        }}
                        aria-expanded={expandedId === item.id}
                      >
                        <td style={{ whiteSpace: "nowrap" }}>{new Date(item.ts).toLocaleString()}</td>
                        <td>
                          {item.actor_user_id ? (
                            // AUD-02: one click narrows to everything this person did.
                            <button
                              type="button"
                              className="k-admin-linkbtn"
                              title="Show only this person's events"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOffset(0);
                                setActor({
                                  id: item.actor_user_id as string,
                                  label: formatIdentity(item.actor_display_name, item.actor_username)
                                });
                              }}
                            >
                              {formatIdentity(item.actor_display_name, item.actor_username)}
                            </button>
                          ) : (
                            <ActorCell item={item} />
                          )}
                        </td>
                        <td>
                          {/* AUD-04: the raw name stays (it is what the filter
                              and the export use); the sentence says what it means. */}
                          <span className="k-mono k-aud-action-raw">{item.action}</span>
                          {sentence ? <span className="k-aud-action-text">{sentence}</span> : null}
                        </td>
                        <td>{item.target_type ? `${item.target_type}:${item.target_display_name ?? item.target_id ?? ""}` : "—"}</td>
                        <td>{item.ip ?? "—"}</td>
                        <td>
                          {/* AUD-09: the glyph says it twice over, in words too. */}
                          <span className="k-aud-result">
                            {item.success ? (
                              <span className="k-chip k-chip-green">✓</span>
                            ) : (
                              <span className="k-chip k-chip-red">✗</span>
                            )}
                            <span>{item.success ? "Succeeded" : "Refused or failed"}</span>
                          </span>
                        </td>
                      </tr>
                      {expandedId === item.id ? (
                        <tr>
                          <td colSpan={6} className="k-expand-cell">
                            {/* AUD-09: where the request came from — the browser
                                string tells a workstation from a script. */}
                            <dl className="k-aud-context">
                              <dt>IP address</dt>
                              <dd>{item.ip ?? "—"}</dd>
                              <dt>User agent</dt>
                              <dd className="k-mono">{item.user_agent ?? "—"}</dd>
                              <dt>Time (UTC)</dt>
                              <dd className="k-mono">{new Date(item.ts).toISOString()}</dd>
                            </dl>
                            <pre className="k-mono" aria-label="Raw detail" style={{ fontSize: 11, margin: 4, whiteSpace: "pre-wrap" }}>
                              {JSON.stringify(item.detail, null, 2)}
                            </pre>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          {!loading && items.length === 0 ? (
            <p className="k-admin-empty">No events match the current filter.</p>
          ) : null}
          <div className="k-admin-tablefoot">
            <button className="k-btn k-btn-secondary k-btn-sm" type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              ← Newer
            </button>
            <span className="k-muted">
              {total === 0 ? "No events" : `${offset + 1}–${Math.min(offset + PAGE_SIZE, total)} of ${total}`}
            </span>
            <button
              className="k-btn k-btn-secondary k-btn-sm"
              type="button"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              Older →
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
