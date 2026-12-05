"use client";

/**
 * WP-AC6 — the custodian's per-case actions: archive, reactivate (after a
 * preview naming exactly who regains access), retire, appoint an owner, and
 * emergency access (reason required; every member is told).
 *
 * Handles and people only: GET /api/custodian/cases/{handle} carries no case
 * name and no document, so nothing here can show one. Refusals are the
 * appliance's sentences, shown verbatim.
 */

import { useCallback, useEffect, useState } from "react";
import {
  appointOwner,
  custodianAction,
  emergencyAdd,
  getCasePeople,
  getCustodianCase,
  previewReactivate,
  type CustodianCase,
  type CustodianMember,
  type Person
} from "@/lib/api/casesClient";
import { apiMessage } from "./NewCaseForm";
import { STATE_CHIP } from "./MyCasesScreen";
import { lc, localiseRefusal, useTerms } from "@/lib/terms";

function Toggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="k-btn k-btn-sm" aria-expanded={open} onClick={onToggle}>
      {open ? "Close" : "Manage"}
    </button>
  );
}

export function CustodianActions({
  handle,
  onChanged,
  onClose
}: {
  handle: string;
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [kase, setKase] = useState<(CustodianCase & { members_detail: CustodianMember[] }) | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [owner, setOwner] = useState("");
  const [who, setWho] = useState("");
  const [reason, setReason] = useState("");
  const [regain, setRegain] = useState<string[] | null>(null);
  const w = useTerms();

  const load = useCallback(async () => {
    try {
      setKase(await getCustodianCase(handle));
      setError(null);
    } catch (err) {
      setKase(null);
      setError(localiseRefusal(apiMessage(err), w));
    }
  }, [handle, w]);

  useEffect(() => {
    setRegain(null);
    setNotice(null);
    void load();
    // The emergency picker lists every active person (custodians may call
    // /api/cases/people); a refusal just leaves the picker empty.
    getCasePeople()
      .then((p) => setPeople(p.people))
      .catch(() => setPeople([]));
  }, [load]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await load();
      await onChanged();
      setNotice(done);
    } catch (err) {
      setError(localiseRefusal(apiMessage(err), w));
    } finally {
      setBusy(false);
    }
  }

  if (!kase) {
    return (
      <section className="k-card k-case-actions">
        {error ? <p className="k-chip k-chip-red">{error}</p> : <p className="k-muted">Loading…</p>}
      </section>
    );
  }

  const memberIds = new Set(kase.members_detail.map((m) => m.id));
  const live = kase.state === "open" || kase.state === "closed";
  const candidates = people.length
    ? people.filter((p) => !memberIds.has(p.id))
    : [];

  return (
    <section className="k-card k-case-actions" aria-label={`Manage ${kase.handle}`}>
      <h2 className="k-heading">
        <span className="k-mono">{kase.handle}</span>{" "}
        <span className={STATE_CHIP[kase.state] ?? "k-chip"}>{kase.state}</span>
      </h2>
      {error ? <p className="k-chip k-chip-red" role="alert">{error}</p> : null}
      {notice ? <p className="k-muted" role="status">{notice}</p> : null}

      <p className="k-case-inline">
        {live ? (
          <button
            type="button"
            className="k-btn k-btn-sm"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Archive ${kase.handle}? Nobody, the people on it included, will see it or its documents until it is reactivated.`)) return;
              void act(() => custodianAction(kase.handle, "archive"), `${kase.handle} is archived.`);
            }}
          >
            Archive
          </button>
        ) : null}
        {kase.state === "archived" ? (
          <>
            <button
              type="button"
              className="k-btn k-btn-sm"
              disabled={busy}
              onClick={() =>
                void previewReactivate(kase.handle)
                  .then((p) => setRegain(p.regain))
                  .catch((err) => setError(localiseRefusal(apiMessage(err), w)))
              }
            >
              Reactivate…
            </button>
            <button
              type="button"
              className="k-btn k-btn-danger k-btn-sm"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Retire ${kase.handle}? This is final.`)) return;
                void act(() => custodianAction(kase.handle, "retire"), `${kase.handle} is retired.`);
              }}
            >
              Retire
            </button>
          </>
        ) : null}
        <button type="button" className="k-btn k-btn-sm" onClick={onClose}>
          Done
        </button>
      </p>

      {regain ? (
        <div className="k-case-new" role="dialog" aria-label="Reactivate preview">
          <p>
            Reactivating gives these {regain.length} people access again:{" "}
            <strong>{regain.length ? regain.join(", ") : "nobody (no one active on it)"}</strong>. The {w.case}
            comes back closed; its {lc(w.owner)} can reopen it.
          </p>
          <div className="k-case-new-actions">
            <button
              type="button"
              className="k-btn k-btn-primary k-btn-sm"
              disabled={busy}
              onClick={() =>
                void act(() => custodianAction(kase.handle, "reactivate"), `${kase.handle} is reactivated (closed).`).then(() =>
                  setRegain(null)
                )
              }
            >
              Reactivate
            </button>
            <button type="button" className="k-btn k-btn-sm" onClick={() => setRegain(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {kase.state !== "retired" ? (
        <p className="k-case-inline">
          <label htmlFor={`own-${kase.handle}`}>Appoint {lc(w.owner)}: </label>
          <select id={`own-${kase.handle}`} className="k-input" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Choose a member</option>
            {kase.members_detail
              .filter((m) => m.active)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
          <button
            type="button"
            className="k-btn k-btn-primary k-btn-sm"
            disabled={busy || !owner}
            onClick={() => {
              const name = kase.members_detail.find((m) => m.id === owner)?.name ?? "The member";
              void act(() => appointOwner(kase.handle, owner), `${name} is now the ${lc(w.owner)} of ${kase.handle}. Everyone on it was told.`).then(() =>
                setOwner("")
              );
            }}
          >
            Appoint
          </button>
        </p>
      ) : null}

      {live ? (
        <div className="k-case-new" aria-label="Emergency access">
          <h3 className="k-heading">Emergency access</h3>
          <p className="k-muted k-case-note">
            Adds a person (you, if needed) to the {w.case}. The {lc(w.owner)}, the {lc(w.deputy)} and everyone on it
            are told at once, with your reason. The person stays flagged until the {lc(w.owner)} confirms or removes
            them.
          </p>
          <div className="k-case-new-row">
            <label>
              Person
              <select className="k-input" value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="">Choose a person</option>
                {candidates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Reason (everyone on the {w.case} sees it)
              <input className="k-input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </label>
          </div>
          <button
            type="button"
            className="k-btn k-btn-danger k-btn-sm"
            disabled={busy || !who || reason.trim().length < 10}
            onClick={() => {
              const name = candidates.find((p) => p.id === who)?.name ?? "The person";
              if (!window.confirm(`Add ${name} to ${kase.handle} for emergency access? Everyone on it is told.`)) return;
              void act(() => emergencyAdd(kase.handle, who, reason.trim()), `${name} was added for emergency access. Everyone on it was told.`).then(
                () => {
                  setWho("");
                  setReason("");
                }
              );
            }}
          >
            Add for emergency access
          </button>
        </div>
      ) : null}
    </section>
  );
}

CustodianActions.Toggle = Toggle;
