"use client";

/**
 * WP-AC5b — Admin → Case types (groups.manage; Q-23).
 *
 * A company defines its own case types: a name, a review period, and which
 * roles may create cases of the type (they also need cases.create). Types
 * are never deleted, only deactivated. Case-type names are not secret
 * (AC0 §3.3); no case is named or counted on this screen.
 */

import { useCallback, useEffect, useState } from "react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { cp } from "@/lib/api/controlPlane";
import { useStackedTable } from "@/lib/useStackedTable";
import {
  createCaseType,
  listCaseTypes,
  setCaseTypeActive,
  setCaseTypeRoles,
  type CaseType
} from "@/lib/api/casesClient";
import { apiMessage } from "./NewCaseForm";
import { cap, lc, localiseRefusal, useTerms } from "@/lib/terms";

type Role = { id: string; name: string; is_system?: boolean };

export function CaseTypesScreen() {
  const [types, setTypes] = useState<CaseType[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [review, setReview] = useState("90");
  const [editing, setEditing] = useState<string | null>(null);
  const [draftRoles, setDraftRoles] = useState<string[]>([]);
  const tableRef = useStackedTable();
  const w = useTerms();

  const load = useCallback(async () => {
    try {
      const [t, g] = await Promise.all([
        listCaseTypes(),
        cp<{ groups: Role[] }>("/api/groups").catch(() => ({ groups: [] as Role[] }))
      ]);
      setTypes(t.case_types);
      setRoles(g.groups.filter((r) => r.name !== "All Users"));
    } catch (err) {
      setTypes([]);
      setError(localiseRefusal(apiMessage(err, `Could not load ${lc(w.caseTypes)}.`), w));
    }
  }, [w]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await load();
      setNotice(done);
    } catch (err) {
      setError(localiseRefusal(apiMessage(err), w));
    } finally {
      setBusy(false);
    }
  }

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    const days = review.trim() ? Number(review.trim()) : null;
    const n = name.trim();
    await act(
      () => createCaseType({ name: n, review_interval_days: days }),
      `${w.caseType} "${n}" created. Choose which roles may create it. Audited.`
    );
    setName("");
  }

  return (
    <div className="k-admin-page k-cases">
      <AdminPageHeader
        title={w.caseTypes}
        help="caseTypes"
        subtitle={types ? `${types.length} type${types.length === 1 ? "" : "s"}` : undefined}
        error={error}
        notice={notice}
      />
      <form className="k-card k-case-card k-case-form-inline" onSubmit={onCreate} aria-label={`New ${lc(w.caseType)}`}>
        <label className="k-case-field k-case-field-grow">
          Name
          <input className="k-input" value={name} minLength={2} maxLength={128} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="k-case-field">
          Review every
          <span className="k-case-suffix">
            <input
              className="k-input k-case-days"
              type="number"
              min={1}
              max={3650}
              value={review}
              onChange={(e) => setReview(e.target.value)}
            />
            days
          </span>
        </label>
        <button type="submit" className="k-btn k-btn-primary k-btn-sm" disabled={busy || name.trim().length < 2}>
          Add {lc(w.caseType)}
        </button>
      </form>
      {types === null ? (
        <p className="k-muted">Loading…</p>
      ) : types.length === 0 ? (
        <p className="k-admin-empty">
          No {lc(w.caseTypes)} yet. {cap(w.rcases)} can be created once a type exists and a role may create it.
        </p>
      ) : (
        <section className="k-admin-table">
          <div className="k-card">
            <table ref={tableRef} className="k-table k-table-stack k-stack-860 k-stack-actions-last">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Review</th>
                  <th>Roles that may create it</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {types.map((t) => (
                  <tr key={t.id} className={editing === t.id ? "is-editing" : undefined}>
                    <td>{t.name}</td>
                    <td>{t.review_interval_days ? `Every ${t.review_interval_days} days` : "Appliance default"}</td>
                    <td>
                      {editing === t.id ? (
                        <div className="k-case-people-list">
                          {roles.map((r) => (
                            <label key={r.id} className="k-case-person">
                              <input
                                type="checkbox"
                                checked={draftRoles.includes(r.id)}
                                onChange={(e) =>
                                  setDraftRoles(
                                    e.target.checked ? [...draftRoles, r.id] : draftRoles.filter((x) => x !== r.id)
                                  )
                                }
                              />
                              {r.name}
                            </label>
                          ))}
                        </div>
                      ) : (t.roles ?? []).length ? (
                        (t.roles ?? []).map((r) => r.name).join(", ")
                      ) : (
                        <span className="k-muted">None yet</span>
                      )}
                    </td>
                    <td>
                      <span className={t.active ? "k-chip k-chip-green" : "k-chip k-chip-slate"}>
                        {t.active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="k-case-actions-cell">
                      <div className="k-admin-rowactions">
                        {editing === t.id ? (
                          <>
                            <button
                              type="button"
                              className="k-btn k-btn-primary k-btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void act(() => setCaseTypeRoles(t.id, draftRoles), `Roles for "${t.name}" saved. Audited.`).then(() =>
                                  setEditing(null)
                                )
                              }
                            >
                              Save roles
                            </button>
                            <button type="button" className="k-btn k-btn-sm" onClick={() => setEditing(null)}>
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="k-btn k-btn-sm"
                              disabled={busy}
                              onClick={() => {
                                setEditing(t.id);
                                setDraftRoles((t.roles ?? []).map((r) => r.id));
                              }}
                            >
                              Edit roles
                            </button>
                            <button
                              type="button"
                              className="k-btn k-btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void act(
                                  () => setCaseTypeActive(t.id, !t.active),
                                  t.active
                                    ? `"${t.name}" deactivated: no new ${w.cases} of this type. Existing ${w.cases} are unaffected. Audited.`
                                    : `"${t.name}" reactivated. Audited.`
                                )
                              }
                            >
                              {t.active ? "Deactivate" : "Reactivate"}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <p className="k-admin-note">
        A role also needs the permission <span className="k-mono">cases.create</span> (Roles &amp; permissions)
        to create {w.cases} of a type.
      </p>
    </div>
  );
}
