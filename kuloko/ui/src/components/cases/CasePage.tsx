"use client";

/**
 * WP-AC5b — the case page, addressed by handle (members only).
 *
 * Anyone who is not an active member gets the appliance's "case not found",
 * shown verbatim — the same page as for a handle that never existed (D4).
 * Documents listed are only the ones this member can see: a member who lacks
 * a document's level or a label does not see it here either (AC0 §5 g).
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import {
  addCaseDocument,
  addCaseMember,
  getCase,
  getCaseHistory,
  getCasePeople,
  removeCaseMember,
  searchVisibleDocuments,
  type CaseDetail,
  type CaseHistoryRow,
  type Person
} from "@/lib/api/casesClient";
import { useStackedTable } from "@/lib/useStackedTable";
import { apiMessage } from "./NewCaseForm";
import { STATE_CHIP, shortDate } from "./MyCasesScreen";
import { CaseLifecycle } from "./CaseLifecycle";
import { cap, lc, localiseRefusal, useTerms, type Terms } from "@/lib/terms";

const modeText = (w: Terms): Record<string, string> => ({
  native: `Uploaded into the ${w.case}`,
  copy: "Copied in",
  moved: "Moved in"
});

export function CasePage({ handle }: { handle: string }) {
  const { hasPerm } = useAuth();
  const [kase, setKase] = useState<CaseDetail | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [people, setPeople] = useState<Person[]>([]);
  const [addWho, setAddWho] = useState("");
  const [history, setHistory] = useState<CaseHistoryRow[] | null>(null);
  const [docQuery, setDocQuery] = useState("");
  const [docHits, setDocHits] = useState<Array<{ name: string; display_name?: string }> | null>(null);
  const membersRef = useStackedTable();
  const docsRef = useStackedTable();
  const historyRef = useStackedTable();
  const w = useTerms();
  const MODE_TEXT = modeText(w);

  const load = useCallback(async () => {
    try {
      const data = await getCase(handle);
      setKase(data);
      setMissing(null);
    } catch (err) {
      setKase(null);
      // The server's sentence, in this appliance's words: the same for a
      // missing and a forbidden handle, so still no oracle.
      setMissing(localiseRefusal(apiMessage(err, "case not found"), w));
    }
  }, [handle, w]);

  useEffect(() => {
    void load();
  }, [load]);

  const manager = kase ? kase.my_role === "owner" || kase.my_role === "deputy" : false;
  const open = kase?.state === "open";

  useEffect(() => {
    if (!manager || !open) return;
    getCasePeople()
      .then((p) => setPeople(p.people))
      .catch(() => setPeople([]));
  }, [manager, open]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await load();
      if (history) setHistory((await getCaseHistory(handle)).history);
      setNotice(done);
    } catch (err) {
      setError(localiseRefusal(apiMessage(err), w));
    } finally {
      setBusy(false);
    }
  }

  async function findDocuments(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const data = await searchVisibleDocuments(docQuery.trim());
      const inCase = new Set((kase?.documents ?? []).map((d) => d.document));
      setDocHits(data.documents.filter((d) => !inCase.has(d.name)));
    } catch (err) {
      setDocHits([]);
      setError(apiMessage(err, "Could not search documents."));
    }
  }

  if (missing) {
    return (
      <div className="k-admin-page k-cases">
        <AdminPageHeader title={cap(w.case)} />
        <p className="k-admin-empty" role="status">
          {missing}
        </p>
        <p className="k-case-inline">
          <Link className="k-btn k-btn-sm" href="/cases">
            {w.myCases}
          </Link>
        </p>
      </div>
    );
  }
  if (!kase) return <p className="k-muted">Loading…</p>;

  const memberIds = new Set(kase.members.map((m) => m.id));
  const subjectIds = new Set(kase.subjects.map((s) => s.id));
  const addable = people.filter((p) => !memberIds.has(p.id) && !subjectIds.has(p.id));

  return (
    <div className="k-admin-page k-cases">
      <AdminPageHeader
        title={kase.name}
        subtitle={
          <>
            <span className="k-mono">{kase.handle}</span> · {kase.type} ·{" "}
            <span className={STATE_CHIP[kase.state] ?? "k-chip"}>{kase.state}</span> · you are{" "}
            {kase.my_role === "member" ? "a member" : `the ${lc(kase.my_role === "owner" ? w.owner : w.deputy)}`}
          </>
        }
        actions={
          <Link className="k-btn k-btn-sm" href="/cases">
            {w.myCases}
          </Link>
        }
        error={error}
        notice={notice}
      />

      <section className="k-card k-case-card">
        <h2 className="k-heading">People</h2>
        <p className="k-case-meta">
          {w.owner}: <strong>{kase.owner?.name ?? `No active ${lc(w.owner)}`}</strong>
          {" · "}{w.deputy}: <strong>{kase.deputy?.name ?? "None"}</strong>
          {kase.review_due ? <> · Review due {shortDate(kase.review_due)}</> : null}
        </p>
        <table ref={membersRef} className="k-table k-table-stack k-stack-860 k-stack-actions-last">
          <thead>
            <tr>
              <th>Member</th>
              <th>Added</th>
              <th>By</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {kase.members.map((m) => (
              <tr key={m.id}>
                <td>
                  {m.name}
                  {m.active ? null : <span className="k-chip k-chip-slate"> deactivated</span>}
                  {m.emergency ? (
                    <span className="k-chip k-chip-amber" title={m.added_reason ?? undefined}>
                      {" "}emergency access{m.added_reason ? `: ${m.added_reason}` : ""}
                    </span>
                  ) : null}
                </td>
                <td>{shortDate(m.added_at)}</td>
                <td>{m.added_by ?? ""}</td>
                <td className="k-case-actions-cell">
                  <div className="k-admin-rowactions">
                    {manager && m.id !== kase.owner?.id ? (
                      <button
                        type="button"
                        className="k-btn k-btn-danger k-btn-sm"
                        disabled={busy}
                        onClick={() => {
                          if (!window.confirm(`Remove ${m.name} from this ${w.case}? They lose sight of its documents at once.`)) return;
                          void act(() => removeCaseMember(kase.handle, m.id), `${m.name} was removed.`);
                        }}
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {manager && open ? (
          <p className="k-case-inline">
            <label htmlFor="case-add-member">Add member: </label>
            <select id="case-add-member" className="k-input" value={addWho} onChange={(e) => setAddWho(e.target.value)}>
              <option value="">Choose a person</option>
              {addable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="k-btn k-btn-primary k-btn-sm"
              disabled={busy || !addWho}
              onClick={() => {
                const who = people.find((p) => p.id === addWho)?.name ?? "The member";
                void act(() => addCaseMember(kase.handle, addWho), `${who} was added.`).then(() => setAddWho(""));
              }}
            >
              Add
            </button>
          </p>
        ) : null}
        <h3 className="k-heading">{w.subjects}</h3>
        {kase.subjects.length === 0 ? (
          <p className="k-muted">None recorded.</p>
        ) : (
          <ul>
            {kase.subjects.map((s) => (
              <li key={s.id}>{s.name}</li>
            ))}
          </ul>
        )}
        <p className="k-muted k-case-note">
          {w.subjects === "Subjects"
            ? "A subject can never be added as a member of this case."
            : `${w.subjects}: can never be added to this ${w.case}.`}
        </p>
      </section>

      <section className="k-card k-case-card">
        <h2 className="k-heading">Documents</h2>
        {kase.documents.length === 0 ? (
          <p className="k-muted">No documents you can see.</p>
        ) : (
          <table ref={docsRef} className="k-table k-table-stack k-stack-860">
            <thead>
              <tr>
                <th>Document</th>
                <th>How</th>
                <th>Added</th>
                <th>By</th>
              </tr>
            </thead>
            <tbody>
              {kase.documents.map((d) => (
                <tr key={d.document}>
                  <td>{d.display_name}</td>
                  <td>
                    {MODE_TEXT[d.mode] ?? d.mode}
                    {d.source_display_name ? ` from ${d.source_display_name}` : ""}
                  </td>
                  <td>{shortDate(d.assigned_at)}</td>
                  <td>{d.assigned_by ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {open && hasPerm("source.upload") ? (
          <>
            <h3 className="k-heading">Add an existing document</h3>
            <p className="k-muted k-case-note">
              Copying makes a new document for this {w.case}; the original stays where it is.
              {manager
                ? ` Moving puts the original itself in the ${w.case}, and works only when its uploader is on it.`
                : ""}
            </p>
            <form className="k-case-inline" onSubmit={findDocuments}>
              <input
                className="k-input"
                type="search"
                aria-label="Find a document to add"
                placeholder="Document name"
                value={docQuery}
                onChange={(e) => setDocQuery(e.target.value)}
              />
              <button type="submit" className="k-btn k-btn-primary k-btn-sm" disabled={!docQuery.trim()}>
                Find
              </button>
            </form>
            {docHits ? (
              docHits.length === 0 ? (
                <p className="k-muted">No documents you can see match.</p>
              ) : (
                <ul className="k-case-hits">
                  {docHits.map((d) => (
                    <li key={d.name}>
                      <span className="k-case-hit-name">{d.display_name ?? d.name}</span>
                      <button
                        type="button"
                        className="k-btn k-btn-sm"
                        disabled={busy}
                        onClick={() =>
                          void act(
                            () => addCaseDocument(kase.handle, d.name, "copy"),
                            `A copy of ${d.display_name ?? d.name} was added. It is processing.`
                          ).then(() => setDocHits(null))
                        }
                      >
                        Copy in
                      </button>
                      {manager ? (
                        <button
                          type="button"
                          className="k-btn k-btn-sm"
                          disabled={busy}
                          onClick={() => {
                            if (!window.confirm(`Move ${d.display_name ?? d.name} into this ${w.case}? Anyone not on the ${w.case} loses sight of it.`)) return;
                            void act(
                              () => addCaseDocument(kase.handle, d.name, "moved"),
                              `${d.display_name ?? d.name} was moved into the ${w.case}.`
                            ).then(() => setDocHits(null));
                          }}
                        >
                          Move in
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </>
        ) : null}
      </section>

      <CaseLifecycle kase={kase} busy={busy} act={act} />

      <section className="k-card k-case-card">
        <h2 className="k-heading">Access history</h2>
        {history === null ? (
          <button
            type="button"
            className="k-btn k-btn-sm"
            onClick={() =>
              void getCaseHistory(kase.handle)
                .then((d) => setHistory(d.history))
                .catch((err) => setError(localiseRefusal(apiMessage(err), w)))
            }
          >
            Show who could see this {w.case}, and when
          </button>
        ) : (
          <table ref={historyRef} className="k-table k-table-stack k-stack-860">
            <thead>
              <tr>
                <th>Member</th>
                <th>From</th>
                <th>Added by</th>
                <th>Until</th>
                <th>Removed by</th>
              </tr>
            </thead>
            <tbody>
              {history.map((r, i) => (
                <tr key={i}>
                  <td>
                    {r.member}
                    {r.emergency ? (
                      <span className="k-chip k-chip-amber"> emergency{r.reason ? `: ${r.reason}` : ""}</span>
                    ) : null}
                  </td>
                  <td>{shortDate(r.added_at)}</td>
                  <td>{r.added_by ?? ""}</td>
                  <td>{r.removed_at ? shortDate(r.removed_at) : "Now"}</td>
                  <td>{r.removed_by ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
