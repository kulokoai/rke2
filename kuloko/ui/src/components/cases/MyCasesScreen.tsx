"use client";

/**
 * WP-AC5b — My cases: the open and closed restricted cases the caller is an
 * active member of (GET /api/cases/mine), and "New restricted case…" for
 * holders of cases.create. A user who is on no case sees an empty list —
 * the same screen whether or not any case exists on this appliance.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import { listMyCases, type CaseSummary } from "@/lib/api/casesClient";
import { useStackedTable } from "@/lib/useStackedTable";
import { NewCaseForm, apiMessage } from "./NewCaseForm";
import { cap, localiseRefusal, useTerms } from "@/lib/terms";

export const STATE_CHIP: Record<string, string> = {
  open: "k-chip k-chip-green",
  closed: "k-chip k-chip-slate",
  archived: "k-chip k-chip-navy",
  retired: "k-chip k-chip-slate"
};

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
}

export function MyCasesScreen() {
  const { hasPerm } = useAuth();
  const router = useRouter();
  const [cases, setCases] = useState<CaseSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const canCreate = hasPerm("cases.create");
  const tableRef = useStackedTable();
  const t = useTerms();

  const load = useCallback(async () => {
    try {
      const data = await listMyCases();
      setCases(data.cases);
      setError(null);
    } catch (err) {
      setCases([]);
      setError(localiseRefusal(apiMessage(err, `Could not load your ${t.cases}.`), t));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="k-admin-page k-cases">
      <AdminPageHeader
        title={t.myCases}
        subtitle={
          cases ? `${cases.length} ${cases.length === 1 ? t.rcase : t.rcases} you are a member of` : undefined
        }
        actions={
          canCreate && !creating ? (
            <button type="button" className="k-btn k-btn-primary k-btn-sm" onClick={() => setCreating(true)}>
              New {t.rcase}…
            </button>
          ) : null
        }
        error={error}
      />
      {creating ? (
        <section className="k-card k-case-card">
          <h2 className="k-heading">New {t.rcase}</h2>
          <NewCaseForm
            onCancel={() => setCreating(false)}
            onCreated={(c) => {
              setCreating(false);
              router.push(`/cases/${encodeURIComponent(c.handle)}`);
            }}
          />
        </section>
      ) : null}
      {cases === null ? (
        <p className="k-muted">Loading…</p>
      ) : cases.length === 0 ? (
        <p className="k-admin-empty">You are not a member of any {t.rcase}.</p>
      ) : (
        <section className="k-admin-table">
          <div className="k-card">
            <table ref={tableRef} className="k-table k-table-stack k-stack-860">
              <thead>
                <tr>
                  <th>{cap(t.case)}</th>
                  <th>Code</th>
                  <th>Type</th>
                  <th>State</th>
                  <th>{t.owner}</th>
                  <th>{t.members}</th>
                  <th>Review due</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((c) => (
                  <tr key={c.handle}>
                    <td>
                      <Link className="k-case-link" href={`/cases/${encodeURIComponent(c.handle)}`}>
                        {c.name}
                      </Link>
                    </td>
                    <td className="k-mono">{c.handle}</td>
                    <td>{c.type}</td>
                    <td>
                      <span className={STATE_CHIP[c.state] ?? "k-chip"}>{c.state}</span>
                    </td>
                    <td>{c.owner ?? `No active ${t.owner.toLowerCase()}`}</td>
                    <td>{c.member_count}</td>
                    <td>{shortDate(c.review_due)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
