"use client";

/**
 * WP-AC5b — "New restricted case…": type, name, deputy, members, subjects.
 * Used on My cases and inline on the upload screen.
 *
 * The appliance decides everything: which types this user's roles may
 * create (GET /api/case-types/creatable), that a subject can never be a
 * member (Q-18), and that no restricted case is created while nobody holds
 * the custodian role (Q-5). Its refusal sentences are shown verbatim.
 */

import { useEffect, useMemo, useState } from "react";
import { ApiError } from "@/lib/api/controlPlane";
import {
  createCase,
  getCasePeople,
  getCreatableCaseTypes,
  type Person
} from "@/lib/api/casesClient";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import { lc, localiseRefusal, useTerms } from "@/lib/terms";

export function apiMessage(err: unknown, fallback = "Request failed."): string {
  if (err instanceof ApiError) {
    return typeof err.detail === "string" && err.detail ? err.detail : err.message || fallback;
  }
  return fallback;
}

export function PeoplePicker({
  people,
  chosen,
  onChange,
  exclude = [],
  label,
  idPrefix
}: {
  people: Person[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  exclude?: string[];
  label: string;
  idPrefix: string;
}) {
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return people.filter(
      (p) =>
        !exclude.includes(p.id) &&
        (!f || p.name.toLowerCase().includes(f) || p.username.toLowerCase().includes(f))
    );
  }, [people, filter, exclude]);
  return (
    <fieldset className="k-case-people">
      <legend>{label}</legend>
      <input
        className="k-input"
        type="search"
        aria-label={`Filter ${label.toLowerCase()}`}
        placeholder="Filter by name"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="k-case-people-list">
        {shown.length === 0 ? <p className="k-muted">No one matches.</p> : null}
        {shown.map((p) => {
          const id = `${idPrefix}-${p.id}`;
          return (
            <label key={p.id} htmlFor={id} className="k-case-person">
              <input
                id={id}
                type="checkbox"
                checked={chosen.includes(p.id)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id))
                }
              />
              {p.name}
              {p.name !== p.username ? <span className="k-muted"> ({p.username})</span> : null}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function NewCaseForm({
  onCreated,
  onCancel
}: {
  onCreated: (created: { handle: string; name: string }) => void;
  onCancel?: () => void;
}) {
  const { me } = useAuth();
  const myId = me?.id ? String(me.id) : "";
  const [types, setTypes] = useState<Array<{ id: string; name: string }> | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [typeId, setTypeId] = useState("");
  const [name, setName] = useState("");
  const [deputy, setDeputy] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const w = useTerms();

  useEffect(() => {
    let live = true;
    Promise.all([getCreatableCaseTypes(), getCasePeople()])
      .then(([t, p]) => {
        if (!live) return;
        setTypes(t.case_types);
        setTypeId(t.case_types[0]?.id ?? "");
        setPeople(p.people);
      })
      .catch((err) => {
        if (!live) return;
        setTypes([]);
        setError(localiseRefusal(apiMessage(err, `Could not load ${lc(w.caseTypes)}.`), w));
      });
    return () => {
      live = false;
    };
  }, [w]);

  const others = people.filter((p) => p.id !== myId);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await createCase({
        case_type_id: typeId,
        name: name.trim(),
        deputy_user_id: deputy || null,
        member_user_ids: members,
        subject_user_ids: subjects
      });
      onCreated({ handle: created.handle, name: created.name });
    } catch (err) {
      setError(localiseRefusal(apiMessage(err), w));
    } finally {
      setBusy(false);
    }
  }

  if (types === null) return <p className="k-muted">Loading…</p>;
  if (types.length === 0) {
    return (
      <div className="k-case-new">
        <p className="k-muted">
          {error ?? `Your roles may not create any type of ${w.rcase}.`}
        </p>
        {onCancel ? (
          <button type="button" className="k-btn k-btn-sm" onClick={onCancel}>
            Close
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <form className="k-case-new" onSubmit={submit} aria-label={`New ${w.rcase}`}>
      <div className="k-case-new-row">
        <label>
          Type
          <select className="k-input" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name
          <input
            className="k-input"
            value={name}
            maxLength={200}
            required
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          {w.deputy}
          <select className="k-input" value={deputy} onChange={(e) => setDeputy(e.target.value)}>
            <option value="">No {lc(w.deputy)}</option>
            {others
              .filter((p) => !subjects.includes(p.id))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      <p className="k-muted k-case-note">
        You will be its {lc(w.owner)}. Only the people on this {w.case} see it or its documents. Being on it never
        lets anyone see a {w.sensLevel} or a topic they could not already see.
      </p>
      <div className="k-case-new-row">
        <PeoplePicker
          label={w.members}
          idPrefix="nc-member"
          people={others}
          chosen={members}
          exclude={subjects}
          onChange={setMembers}
        />
        <PeoplePicker
          label={`${w.subjects} (can never be added to it)`}
          idPrefix="nc-subject"
          people={others}
          chosen={subjects}
          exclude={[...members, deputy].filter(Boolean)}
          onChange={setSubjects}
        />
      </div>
      {error ? (
        <p className="k-chip k-chip-red" role="alert">
          {error}
        </p>
      ) : null}
      <div className="k-case-new-actions">
        <button type="submit" className="k-btn k-btn-primary k-btn-sm" disabled={busy || !name.trim() || !typeId}>
          {busy ? "Creating…" : `Create ${w.rcase}`}
        </button>
        {onCancel ? (
          <button type="button" className="k-btn k-btn-sm" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}
