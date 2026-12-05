"use client";

/**
 * WP-UX6-δ — the appliance dashboard. The REFERENCE IMPLEMENTATION for the
 * design baseline. Phase 2 serves it at `/appliance`; `/` is the OS landing.
 *
 * ── THE RULE ────────────────────────────────────────────────────────────────
 * EVERY TILE IS BACKED BY A QUERY. Not one number on this screen is a
 * constant, an estimate, or a placeholder. A metric that cannot be computed
 * from live state does not appear — there is no storage tile, no GPU tile, no
 * "system health" gauge, because nothing on the control plane can answer those
 * honestly. A plausible number looks like working software, and the moment a
 * dashboard shows one, every other number on it becomes unfalsifiable too.
 * (UI gap audit SYS-04: the Services tile is not a gauge — it is one live
 * reachability probe per service, up or down, for administrators only.)
 *
 * ── WHY TILES DISAPPEAR ─────────────────────────────────────────────────────
 * Sections render only when the caller holds a slug in them, matching the nav
 * tiers (IA §5) and UX5-γ's banner. `/api/dashboard/summary` OMITS a section
 * the caller is not entitled to, so the check here is `!== undefined`, never
 * `> 0`. Absent means "not entitled to know"; zero means "none". Rendering a 0
 * for an absent field would invent a fact.
 *
 * ── WHERE THE CORPUS NUMBERS COME FROM ──────────────────────────────────────
 * The register (`/api/documents`), not a dashboard query — its totals sit
 * behind the clearance guard and the WP-C2.1 compartment guard, so they are
 * this caller's corpus by construction. See lib/api/controlPlane.ts.
 *
 * ── PRIMITIVES ──────────────────────────────────────────────────────────────
 * Built from KCard and nothing bespoke. No new row, banner or dialog was
 * written for this screen (acceptance criterion 7).
 */

import { cap, lc, useTerms } from "@/lib/terms";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { KCard } from "@/components/ui/primitives";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import {
  getDashboardSummary,
  getRegisterTotals,
  type DashboardSummary,
  type RegisterTotals
} from "@/lib/api/controlPlane";
import {
  getServiceHealth,
  HEALTH_SLUGS,
  SERVICE_COPY,
  type ServiceHealth
} from "@/lib/api/systemStatus";

/** Integers with thin separators — 1,209 not 1209. Never rounded: the whole
 *  point is that the number is the queried one. */
function n(value: number) {
  return value.toLocaleString("en-CA");
}

/** Latency is reported in whatever unit keeps it readable, and the unit is
 *  always shown. 12540 -> "12.5 s", 840 -> "840 ms". */
function ms(value: number) {
  return value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;
}

/** SYS-26: agent_runs.status in words a records officer can act on. An
 *  unknown status falls through as itself rather than being guessed at. */
const RUN_STATUS_WORDS: Record<string, string> = {
  completed: "finished",
  partial: "finished with gaps",
  failed: "failed",
  running: "still running"
};

/** SYS-24: the dashboard re-queries on its own at this interval, as the
 *  wireframe's "auto-refreshes" does; Refresh does it now. */
const AUTO_REFRESH_MS = 60_000;

function Metric({
  value,
  label,
  hint,
  href,
  tone = "default"
}: {
  value: string;
  label: string;
  hint?: string;
  /** SYS-05: where this number is fixed. Only given when the caller can open it. */
  href?: string;
  tone?: "default" | "ok" | "warn" | "danger";
}) {
  const body = (
    <>
      <span className="k-dash__value">{value}</span>
      <span className="k-dash__label">{label}</span>
    </>
  );
  return (
    <div className="k-dash__metric" data-tone={tone}>
      {href ? (
        <Link href={href} className="gap-sys-metric-link">
          {body}
        </Link>
      ) : (
        body
      )}
      {hint ? <span className="k-dash__hint">{hint}</span> : null}
    </div>
  );
}

export function ApplianceDashboard() {
  const { hasPerm, me } = useAuth();
  const w = useTerms();
  const [totals, setTotals] = useState<RegisterTotals | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [health, setHealth] = useState<ServiceHealth | null>(null);
  const [healthFailed, setHealthFailed] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [asOf, setAsOf] = useState<Date | null>(null);

  const canSeeRegister = hasPerm("source.view") || hasPerm("source.upload");
  // SYS-04: asked only by callers the server will answer — a refused probe
  // would just log an authz.denied for nothing.
  const canSeeHealth = HEALTH_SLUGS.some((slug) => hasPerm(slug));

  const load = useCallback(async () => {
    const problems: string[] = [];
    // Settled independently: the register failing must not blank the
    // agent tile, and vice versa. A tile whose query failed says so —
    // it does not fall back to a zero.
    const [t, s, h] = await Promise.allSettled([
      canSeeRegister ? getRegisterTotals() : Promise.reject(new Error("skip")),
      getDashboardSummary(),
      canSeeHealth ? getServiceHealth() : Promise.reject(new Error("skip"))
    ]);
    if (t.status === "fulfilled") setTotals(t.value);
    else if (canSeeRegister) problems.push("the document register");
    if (s.status === "fulfilled") setSummary(s.value);
    else problems.push("appliance activity");
    if (h.status === "fulfilled") {
      setHealth(h.value);
      setHealthFailed(false);
    } else if (canSeeHealth) {
      setHealthFailed(true);
    }
    setFailed(problems);
    setAsOf(new Date());
    setLoading(false);
  }, [canSeeRegister, canSeeHealth]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  // NOT named `window`: this is a client component and shadowing the DOM
  // global inside it is a trap for the next person to add a resize handler.
  const windowDays = summary?.window_days ?? 7;
  const canAudit = hasPerm("audit.view");
  const canDocs = hasPerm("source.view") || hasPerm("source.upload");

  // SYS-16: when nothing renders, say so — in words that describe only this
  // account, never what exists beyond it.
  const anyTile = Boolean(
    totals ||
      summary?.queries ||
      summary?.access ||
      summary?.agents ||
      summary?.authz_denied !== undefined ||
      health ||
      healthFailed
  );

  return (
    <div className="k-dash k-os-app">
      <header className="k-dash__head">
        <h1 className="k-dash__title">Appliance</h1>
        <p className="k-dash__sub">
          {me?.display_name || me?.username ? (
            <>Signed in as {me.display_name || me.username}. </>
          ) : null}
          Every figure below is queried live
          {asOf ? (
            <>
              {" "}— as of{" "}
              <time dateTime={asOf.toISOString()}>
                {asOf.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </time>
              , refreshed every minute
            </>
          ) : null}
          .{" "}
          <button
            type="button"
            className="k-ui-btn k-ui-btn--secondary gap-sys-refresh"
            onClick={() => void refresh()}
            disabled={loading || refreshing}
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </p>
      </header>

      {failed.length > 0 ? (
        // Naming what failed, so a missing tile is never mistaken for a zero.
        <p className="k-dash__degraded" role="status">
          Could not load {failed.join(" or ")}. Those figures are omitted rather
          than estimated.
        </p>
      ) : null}

      {loading ? (
        <p className="k-dash__loading">Querying…</p>
      ) : !anyTile && failed.length === 0 ? (
        <p className="k-dash__loading">Nothing to report for your account.</p>
      ) : (
        <div className="k-dash__grid">
          {/* ── SERVICES — any admin-bank slug (SYS-04) ───────────────── */}
          {health ? (
            <KCard
              title="Services"
              meta="Reachable right now, checked from the appliance itself"
            >
              {/* WP-AC5b (Q-5 safeguard 2): set-up items, as badges in the
                  existing health card — not a monitoring stack. */}
              {(health.attention ?? []).length > 0 ? (
                <ul className="gap-sys-health" data-testid="health-attention">
                  {(health.attention ?? []).map((a) => (
                    <li key={a.key} className="gap-sys-health__row" data-up="false">
                      <span className="k-chip k-chip-amber">Needs set-up</span>
                      <span className="gap-sys-health__name">
                        {a.key === "no_custodian" && w.custodian !== "Custodian" ? `No ${lc(w.custodian)} assigned` : a.label}
                      </span>
                      {a.key === "no_custodian" ? (
                        <span className="gap-sys-health__if">
                          Give one person the cases.custodian permission (Roles &amp; permissions).{" "}
                          {cap(w.rcases)} cannot be created until then.
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <ul className="gap-sys-health">
                {Object.entries(health.services).map(([key, up]) => {
                  const copy = SERVICE_COPY[key] ?? { name: key, ifDown: "Contact support." };
                  return (
                    <li key={key} className="gap-sys-health__row" data-up={up ? "true" : "false"}>
                      <span className={up ? "k-chip k-chip-green" : "k-chip k-chip-red"}>
                        {up ? "Up" : "Down"}
                      </span>
                      <span className="gap-sys-health__name">{copy.name}</span>
                      {up ? null : <span className="gap-sys-health__if">If red: {copy.ifDown}</span>}
                    </li>
                  );
                })}
              </ul>
            </KCard>
          ) : healthFailed ? (
            <KCard title="Services">
              <p className="k-dash__foot" role="status">
                Could not check the services just now. That is not the same as
                them being down — try Refresh.
              </p>
            </KCard>
          ) : null}

          {/* ── CORPUS — source.view ──────────────────────────────────── */}
          {totals ? (
            <KCard
              title="Corpus"
              meta={`${w.visibleToYou} (${totals.clearance.code})`}
            >
              <div className="k-dash__metrics">
                <Metric value={n(totals.total)} label="documents" href="/documents" />
                <Metric
                  value={n(totals.vector_total)}
                  label="indexed chunks"
                  hint="vectors retrievable by you"
                />
              </div>
            </KCard>
          ) : null}

          {/* ── FRESHNESS — from the register's own scoring ───────────── */}
          {totals ? (
            <KCard
              title="Freshness"
              meta="Governance review status across your visible documents"
            >
              <div className="k-dash__metrics">
                <Metric
                  value={n(totals.freshness_counts.green)}
                  label="current"
                  tone="ok"
                  href={canDocs ? "/documents?freshness=green" : undefined}
                />
                <Metric
                  value={n(totals.freshness_counts.amber)}
                  label="due for review"
                  tone="warn"
                  href={canDocs ? "/documents?freshness=amber" : undefined}
                />
                <Metric
                  value={n(totals.freshness_counts.red)}
                  label="overdue"
                  tone="danger"
                  hint={totals.freshness_counts.red > 0 ? "past its review date — open to review" : undefined}
                  href={canDocs ? "/documents?freshness=red" : undefined}
                />
              </div>
              {/* SYS-27: say what the terms mean, and where to act. */}
              <p className="k-dash__foot">
                An ungoverned document scores <strong>due for review</strong>,
                never <strong>current</strong>. Documents without a review date
                count as due for review — set review dates in Documents.
              </p>
            </KCard>
          ) : null}

          {/* ── QUERY PERFORMANCE — audit.view ────────────────────────── */}
          {summary?.queries ? (
            <KCard
              title="Query performance"
              meta={`Median and 95th percentile, last ${windowDays} days`}
            >
              {summary.queries.runs > 0 &&
              summary.queries.p50_ms !== undefined &&
              summary.queries.p95_ms !== undefined ? (
                <div className="k-dash__metrics">
                  <Metric value={ms(summary.queries.p50_ms)} label="median" />
                  <Metric
                    value={ms(summary.queries.p95_ms)}
                    label="95th percentile"
                    hint="the slow tail, not the average"
                  />
                  <Metric
                    value={n(summary.queries.runs)}
                    label="queries run"
                    href={canAudit ? "/admin/audit?action=query.run" : undefined}
                  />
                </div>
              ) : (
                // SYS-25: a true zero, stated — not a missing tile.
                <p className="k-dash__foot">No queries in the last {windowDays} days.</p>
              )}
            </KCard>
          ) : null}

          {/* ── ACCESS — groups.manage ────────────────────────────────── */}
          {summary?.access ? (
            <KCard title="Access model" meta="Current administrable state">
              <div className="k-dash__metrics">
                <Metric
                  value={n(summary.access.active_users)}
                  label="active accounts"
                  href={hasPerm("users.manage") ? "/admin/users" : undefined}
                />
                <Metric value={n(summary.access.groups)} label="groups" href="/admin/groups" />
                <Metric
                  value={n(summary.access.active_compartments)}
                  label="active compartments"
                  href={hasPerm("compartments.manage") ? "/admin/compartments" : undefined}
                />
              </div>
            </KCard>
          ) : null}

          {/* ── AGENTS — agent.run | agent.create ─────────────────────── */}
          {summary?.agents ? (
            <KCard title="Agents" meta={`Runs in the last ${windowDays} days`}>
              <div className="k-dash__metrics">
                <Metric value={n(summary.agents.active)} label="enabled" href="/agents" />
                <Metric value={n(summary.agents.runs)} label="runs" href="/agents" />
                {Object.entries(summary.agents.by_status).map(([status, count]) => (
                  <Metric
                    key={status}
                    value={n(count)}
                    label={RUN_STATUS_WORDS[status] ?? status}
                    hint={
                      status === "partial"
                        ? "stopped at a time or search limit; the brief says what it didn't cover"
                        : undefined
                    }
                    href="/agents"
                    tone={status === "failed" ? "danger" : status === "partial" ? "warn" : "default"}
                  />
                ))}
              </div>
              {summary.agents.runs === 0 ? (
                // A true zero, stated as one. This is NOT the same as the
                // tile being absent, and the wording keeps them distinct.
                <p className="k-dash__foot">
                  No agent has run in the last {windowDays} days.
                </p>
              ) : null}
            </KCard>
          ) : null}

          {/* ── REFUSALS — audit.view ─────────────────────────────────── */}
          {summary?.authz_denied !== undefined ? (
            <KCard
              title="Refused attempts"
              meta={`Authorisation denials, last ${windowDays} days`}
            >
              <div className="k-dash__metrics">
                <Metric
                  value={n(summary.authz_denied)}
                  label="denied"
                  hint="every denial is audited"
                  href={canAudit ? "/admin/audit?action=authz.denied" : undefined}
                  tone={summary.authz_denied > 0 ? "warn" : "ok"}
                />
              </div>
              {/* SYS-15: when the number matters. */}
              <p className="k-dash__foot">
                Occasional denials are normal — a stale bookmark, a screen
                someone isn&apos;t set up for. Many from one account in a short
                time are worth reviewing in the audit log.
              </p>
            </KCard>
          ) : null}
        </div>
      )}
    </div>
  );
}
