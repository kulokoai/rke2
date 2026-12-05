"use client";

/**
 * WP-AC5b — Custodian → Restricted cases (cases.custodian).
 *
 * Handles, types, owners, members and state. Never a case name and never a
 * document: the custodian role grants no reading (Q-5, AC0 §7.2). The server
 * sends nothing more than that, so this screen cannot show more.
 */

import { useCallback, useEffect, useState } from "react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { listCustodianCases, type CustodianCase } from "@/lib/api/casesClient";
import { useStackedTable } from "@/lib/useStackedTable";
import { apiMessage } from "./NewCaseForm";
import { STATE_CHIP, shortDate } from "./MyCasesScreen";
import { CustodianActions } from "./CustodianActions";
import { cap, lc, localiseRefusal, useTerms } from "@/lib/terms";

export function CustodianScreen() {
  const [cases, setCases] = useState<CustodianCase[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const tableRef = useStackedTable();
  const w = useTerms();

  const load = useCallback(async () => {
    try {
      setCases((await listCustodianCases()).cases);
      setError(null);
    } catch (err) {
      setCases([]);
      setError(localiseRefusal(apiMessage(err, `Could not load ${w.rcases}.`), w));
    }
  }, [w]);

  useEffect(() => {
    void load();
  }, [load]);

  const attention = (cases ?? []).filter((c) => c.no_owner || c.overdue).length;

  return (
    <div className="k-admin-page k-cases">
      <AdminPageHeader
        title={cap(w.rcases)}
        subtitle={
          cases
            ? `${cases.length} ${cases.length === 1 ? w.case : w.cases}${attention ? ` · ${attention} need attention` : ""}. You see codes, ${lc(w.owner)}s and ${w.members === "Members" ? "members" : "who is on each"}, never names or documents.`
            : undefined
        }
        error={error}
      />
      {cases === null ? (
        <p className="k-muted">Loading…</p>
      ) : cases.length === 0 ? (
        <p className="k-admin-empty">No {w.rcases} yet.</p>
      ) : (
        <section className="k-admin-table">
          <div className="k-card">
            <table ref={tableRef} className="k-table k-table-stack k-stack-980 k-stack-actions-last">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Type</th>
                  <th>State</th>
                  <th>{w.owner}</th>
                  <th>{w.deputy}</th>
                  <th>{w.members}</th>
                  <th>Created</th>
                  <th>Review due</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {cases.map((c) => (
                  <tr
                    key={c.handle}
                    aria-selected={selected === c.handle}
                    className={selected === c.handle ? "is-selected" : undefined}
                  >
                    <td className="k-mono">{c.handle}</td>
                    <td>{c.type}</td>
                    <td>
                      <span className={STATE_CHIP[c.state] ?? "k-chip"}>{c.state}</span>
                    </td>
                    <td>
                      {c.owner ?? <span className="k-chip k-chip-red">No active {lc(w.owner)}</span>}
                    </td>
                    <td>{c.deputy ?? ""}</td>
                    <td title={c.members.join(", ")}>
                      {c.member_count}
                      {c.members.length ? <span className="k-muted"> ({c.members.join(", ")})</span> : null}
                    </td>
                    <td>{shortDate(c.created_at)}</td>
                    <td>
                      {shortDate(c.review_due)}
                      {c.overdue ? <span className="k-chip k-chip-amber"> overdue</span> : null}
                    </td>
                    <td className="k-case-actions-cell">
                      <div className="k-admin-rowactions">
                        <CustodianActions.Toggle
                          open={selected === c.handle}
                          onToggle={() => setSelected(selected === c.handle ? null : c.handle)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {selected ? (
        <CustodianActions handle={selected} onChanged={load} onClose={() => setSelected(null)} />
      ) : null}
    </div>
  );
}
