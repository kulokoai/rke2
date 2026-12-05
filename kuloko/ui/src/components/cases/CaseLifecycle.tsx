"use client";

/**
 * WP-AC6 — the case page's lifecycle section, for the owner and deputy:
 * close / reopen, review (confirm each member; the rest are removed),
 * the deputy seat (owner only), and confirming emergency members.
 *
 * The appliance decides every rule (who may, from which state) and its
 * refusal sentences are shown verbatim through `act`. Ordinary members see
 * the state and review date only (on the page header), not these controls.
 */

import { useState } from "react";
import {
  closeCase,
  confirmEmergency,
  recertifyCase,
  reopenCase,
  setCaseDeputy,
  type CaseDetail
} from "@/lib/api/casesClient";
import { shortDate } from "./MyCasesScreen";
import { cap, lc, useTerms } from "@/lib/terms";

export function CaseLifecycle({
  kase,
  busy,
  act
}: {
  kase: CaseDetail;
  busy: boolean;
  act: (fn: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  const manager = kase.my_role === "owner" || kase.my_role === "deputy";
  const owner = kase.my_role === "owner";
  const [reviewing, setReviewing] = useState(false);
  const [keep, setKeep] = useState<string[]>([]);
  const [deputy, setDeputy] = useState(kase.deputy?.id ?? "");
  const w = useTerms();

  if (!manager) return null;
  const emergencies = kase.members.filter((m) => m.emergency);
  const others = kase.members.filter((m) => m.id !== kase.owner?.id);

  return (
    <section className="k-card k-case-card" aria-label={`${cap(w.case)} lifecycle`}>
      <h2 className="k-heading">Lifecycle and review</h2>

      {emergencies.length > 0 ? (
        <div className="k-case-inline" role="status">
          {emergencies.map((m) => (
            <span key={m.id} className="k-case-inline">
              <span className="k-chip k-chip-amber">
                {m.name} was added for emergency access{m.added_by ? ` by ${m.added_by}` : ""}
                {m.added_reason ? `: ${m.added_reason}` : ""}
              </span>
              <button
                type="button"
                className="k-btn k-btn-sm"
                disabled={busy}
                onClick={() => void act(() => confirmEmergency(kase.handle, m.id), `${m.name} is confirmed on this ${w.case}.`)}
              >
                Confirm {m.name}
              </button>
            </span>
          ))}
          <span className="k-muted k-case-note">To refuse emergency access, remove the person above.</span>
        </div>
      ) : null}

      <p className="k-case-inline">
        {kase.state === "open" ? (
          <button
            type="button"
            className="k-btn k-btn-sm"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Close this ${w.case}? The people on it still read it, but no documents or people can be added until it is reopened.`)) return;
              void act(() => closeCase(kase.handle), `The ${w.case} is closed.`);
            }}
          >
            Close {w.case}
          </button>
        ) : null}
        {kase.state === "closed" ? (
          <button
            type="button"
            className="k-btn k-btn-sm"
            disabled={busy}
            onClick={() => void act(() => reopenCase(kase.handle), `The ${w.case} is open again.`)}
          >
            Reopen {w.case}
          </button>
        ) : null}
        <span className="k-muted">
          Review due {shortDate(kase.review_due) || "—"}
          {kase.overdue ? <span className="k-chip k-chip-amber"> overdue</span> : null}
        </span>
        {!reviewing ? (
          <button
            type="button"
            className="k-btn k-btn-sm"
            disabled={busy}
            onClick={() => {
              setKeep(others.map((m) => m.id));
              setReviewing(true);
            }}
          >
            Review members
          </button>
        ) : null}
      </p>

      {reviewing ? (
        <div className="k-case-new" aria-label="Review members">
          <p className="k-muted k-case-note">
            Tick everyone who should stay. Anyone not ticked is removed and loses sight of the {w.case} at
            once. The {lc(w.owner)} always stays.
          </p>
          <div className="k-case-people-list">
            {others.map((m) => (
              <label key={m.id} className="k-case-person">
                <input
                  type="checkbox"
                  checked={keep.includes(m.id)}
                  onChange={(e) => setKeep(e.target.checked ? [...keep, m.id] : keep.filter((x) => x !== m.id))}
                />
                {m.name}
                {m.emergency ? <span className="k-chip k-chip-amber"> emergency</span> : null}
              </label>
            ))}
          </div>
          <div className="k-case-new-actions">
            <button
              type="button"
              className="k-btn k-btn-primary k-btn-sm"
              disabled={busy}
              onClick={() => {
                const removing = others.length - keep.length;
                if (removing > 0 && !window.confirm(`Remove ${removing} member${removing === 1 ? "" : "s"}?`)) return;
                void act(
                  () => recertifyCase(kase.handle, keep),
                  removing > 0
                    ? `Review saved. ${removing} member${removing === 1 ? " was" : "s were"} removed.`
                    : "Review saved. Everyone stays."
                ).then(() => setReviewing(false));
              }}
            >
              Save review
            </button>
            <button type="button" className="k-btn k-btn-sm" onClick={() => setReviewing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {owner ? (
        <p className="k-case-inline">
          <label htmlFor="case-deputy">{w.deputy}: </label>
          <select id="case-deputy" className="k-input" value={deputy} onChange={(e) => setDeputy(e.target.value)}>
            <option value="">No {lc(w.deputy)}</option>
            {others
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
            disabled={busy || deputy === (kase.deputy?.id ?? "")}
            onClick={() =>
              void act(
                () => setCaseDeputy(kase.handle, deputy || null),
                deputy
                  ? `${w.deputy} saved. They take over if your account is deactivated.`
                  : `The ${lc(w.deputy)} seat is empty.`
              )
            }
          >
            Save {lc(w.deputy)}
          </button>
        </p>
      ) : null}
    </section>
  );
}
