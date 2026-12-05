"use client";

/**
 * WP-AC5F-1 — the first run (docs/WP-AC5F_FirstRun_Kickoff.md §3.2).
 *
 * Organisation → industry → confidential matters → starter set (review,
 * untick, rename) → custodian → apply → summary. Nothing is created until
 * "Set up Kuloko" is pressed, and then only what is ticked, through the
 * ordinary audited admin endpoints (lib/firstRun.ts). "Set up later" records
 * the choice and leaves the appliance exactly as it is.
 */

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, cp } from "@/lib/api/controlPlane";
import {
  applyFirstRun,
  choicesFromPack,
  type FirstRunChoices,
  type StarterPack,
  type StepOutcome
} from "@/lib/firstRun";
import { loadApplianceProfile } from "@/lib/applianceProfile";
import { HelpBody } from "@/components/help/PageHelp";
import type { HelpLevel, HelpTopic } from "@/lib/help/explainers";
import { cap, lc, termsFor } from "@/lib/terms";

type PackSummary = { id: string; name: string; description: string; restricted_cases: boolean };
type User = { id: string; username: string; display_name: string | null; is_active?: boolean };


const api = (method: string, path: string, body?: unknown) =>
  cp(path, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });

function More({
  topic,
  label,
  industry,
  levels
}: {
  topic: HelpTopic;
  label: string;
  industry?: string;
  levels?: HelpLevel[];
}) {
  return (
    <details className="k-help k-help-inline">
      <summary>
        <span className="k-help-q" aria-hidden="true">
          ?
        </span>
        More about {label}
      </summary>
      <HelpBody topic={topic} industry={industry} levels={levels} />
    </details>
  );
}

export function FirstRunWizard({ rerun = false }: { rerun?: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [pack, setPack] = useState<StarterPack | null>(null);
  const [orgName, setOrgName] = useState("");
  const [confidential, setConfidential] = useState(true);
  const [choices, setChoices] = useState<FirstRunChoices | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<StepOutcome[] | null>(null);
  // Unticked items ("label:<key>", "role:<name>", "type:<name>"): filtered out
  // only when the set-up is applied, so a tick can be put back.
  const [off, setOff] = useState<Set<string>>(new Set());
  const isOn = (k: string) => !off.has(k);
  const toggle = (k: string) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  useEffect(() => {
    cp<{ packs: PackSummary[] }>("/api/appliance/starter-packs")
      .then((d) => setPacks(d.packs))
      .catch(() => setError("Could not load the starter sets."));
    cp<{ users: User[] }>("/api/users")
      .then((d) => setUsers((d.users ?? []).filter((u) => u.is_active !== false)))
      .catch(() => setUsers([]));
    cp<{ organisation_name: string | null }>("/api/appliance/profile")
      .then((p) => setOrgName(p.organisation_name ?? ""))
      .catch(() => undefined);
  }, []);

  async function choosePack(id: string) {
    setError(null);
    try {
      const p = await cp<StarterPack>(`/api/appliance/starter-packs/${encodeURIComponent(id)}`);
      setPack(p);
      setConfidential(p.restricted_cases);
    } catch {
      setError("Could not load that starter set.");
    }
  }

  function toReview() {
    if (!pack) return;
    setChoices(choicesFromPack(pack, confidential, orgName));
    setOff(new Set());
    setStep(3);
  }

  function patch(fn: (c: FirstRunChoices) => FirstRunChoices) {
    setChoices((c) => (c ? fn(c) : c));
  }

  function finalChoices(c: FirstRunChoices): FirstRunChoices {
    const labels = c.labels.filter((l) => isOn(`label:${l.key}`));
    const keys = new Set(labels.map((l) => l.key));
    const roles = c.roles
      .filter((r) => isOn(`role:${r.name}`))
      .map((r) => ({ ...r, labels: r.labels.filter((k) => keys.has(k)) }));
    const names = new Set(roles.map((r) => r.name));
    return {
      ...c,
      organisationName: orgName,
      labels,
      roles,
      caseTypes: c.caseTypes
        .filter((t) => isOn(`type:${t.name}`))
        .map((t) => ({ ...t, roles: t.roles.filter((n) => names.has(n)) })),
      custodianRole: c.custodianRole && names.has(c.custodianRole) ? c.custodianRole : null
    };
  }

  async function apply() {
    if (!choices) return;
    setBusy(true);
    setError(null);
    const log: StepOutcome[] = [];
    setOutcomes([]);
    await applyFirstRun(finalChoices(choices), api, (o) => {
      log.push(o);
      setOutcomes([...log]);
    });
    await loadApplianceProfile(true);
    setBusy(false);
    setStep(5);
  }

  async function later() {
    setBusy(true);
    try {
      await api("PUT", "/api/appliance/profile", { first_run: "skipped" });
      await loadApplianceProfile(true);
      router.replace("/");
    } catch (err) {
      setError(err instanceof ApiError && typeof err.detail === "string" ? err.detail : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  const custodianNeeded = Boolean(
    choices?.restrictedCases && choices?.custodianRole && isOn(`role:${choices.custodianRole}`)
  );
  // WP-AC5F-2: the chosen kind of organisation's words, from the industry step on.
  const w = termsFor(pack?.id);
  // Step names in the same words as the screens they set up.
  const STEPS = ["Organisation", "Type of organisation", cap(w.rcases), "Starter set", cap(w.custodian), "Finish"];
  const failed = useMemo(() => (outcomes ?? []).filter((o) => !o.ok), [outcomes]);

  return (
    <div className="k-admin-page k-setup">
      <header className="k-admin-head">
        <div className="k-admin-titles">
          <h1 className="k-page-title">{rerun ? "Run the set-up again" : "Set up Kuloko"}</h1>
          <p className="k-admin-sub">
            A few questions so Kuloko shows only what your organisation uses. You can change every answer later
            under Admin → Organisation.
          </p>
        </div>
      </header>

      <ol className="k-setup-steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li
            key={s}
            className={
              i === 4 && step >= 3 && choices && !custodianNeeded
                ? "is-skipped"
                : i === step
                  ? "is-current"
                  : i < step
                    ? "is-done"
                    : undefined
            }
            title={i === 4 && step >= 3 && choices && !custodianNeeded ? "Not needed: no restricted cases" : undefined}
            aria-current={i === step ? "step" : undefined}
          >
            {i < step && outcomes === null ? (
              <button type="button" className="k-setup-step" onClick={() => setStep(i)} title={`Back to ${s}`}>
                <span className="k-setup-step-n" aria-hidden="true">
                  ✓
                </span>
                {s}
              </button>
            ) : (
              <span className="k-setup-step">
                <span className="k-setup-step-n" aria-hidden="true">
                  {i < step ? "✓" : i + 1}
                </span>
                {s}
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className="k-setup-progress">
        Step {step + 1} of {STEPS.length}: <strong>{STEPS[step]}</strong>
      </p>

      {error ? (
        <p className="k-chip k-chip-red" role="alert">
          {error}
        </p>
      ) : null}

      <section className="k-card k-setup-card">
        {step === 0 ? (
          <>
            <h2 className="k-heading">What is your organisation called?</h2>
            <label className="k-setup-field">
              Organisation name
              <input
                className="k-input"
                value={orgName}
                maxLength={120}
                placeholder="e.g. Northfield Police Service"
                onChange={(e) => setOrgName(e.target.value)}
              />
            </label>
            <p className="k-muted k-case-note">Shown at the top of every page and on the sign-in page.</p>
            <div className="k-setup-actions">
              <button type="button" className="k-btn k-btn-primary" onClick={() => setStep(1)}>
                Next
              </button>
              {rerun ? (
                <button type="button" className="k-btn" onClick={() => router.push("/admin/organisation")}>
                  Cancel
                </button>
              ) : (
                <button type="button" className="k-btn" disabled={busy} onClick={() => void later()}>
                  Set up later
                </button>
              )}
            </div>
          </>
        ) : null}

        {step === 1 ? (
          <>
            <h2 className="k-heading">What kind of organisation is it?</h2>
            <div className="k-setup-packs" role="list">
              {packs.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="listitem"
                  aria-pressed={pack?.id === p.id}
                  className={`k-setup-pack${pack?.id === p.id ? " is-selected" : ""}`}
                  onClick={() => void choosePack(p.id)}
                >
                  <strong>{p.name}</strong>
                  <span>{p.description}</span>
                </button>
              ))}
            </div>
            <div className="k-setup-actions">
              <button type="button" className="k-btn k-btn-primary" disabled={!pack} onClick={() => setStep(2)}>
                Next
              </button>
              <button type="button" className="k-btn" onClick={() => setStep(0)}>
                Back
              </button>
            </div>
          </>
        ) : null}

        {step === 2 && pack ? (
          <>
            <h2 className="k-heading">Do you handle confidential matters that only named people may see?</h2>
            <p className="k-muted">
              For example investigations, complaints, claims or HR files. If yes, Kuloko adds {w.rcases}: a{" "}
              {w.case} and its documents are visible only to the people on it, and a {lc(w.custodian)} looks after
              them.
            </p>
            <div className="k-choice-row" role="radiogroup" aria-label={cap(w.rcases)}>
              <label className="k-choice">
                <input type="radio" name="confidential" checked={confidential} onChange={() => setConfidential(true)} />
                Yes
              </label>
              <label className="k-choice">
                <input type="radio" name="confidential" checked={!confidential} onChange={() => setConfidential(false)} />
                No
              </label>
            </div>
            <div className="k-setup-actions">
              <button type="button" className="k-btn k-btn-primary" onClick={toReview}>
                Next
              </button>
              <button type="button" className="k-btn" onClick={() => setStep(1)}>
                Back
              </button>
            </div>
          </>
        ) : null}

        {step === 3 && choices ? (
          <>
            <h2 className="k-heading">Your starter set</h2>
            <p className="k-muted">
              This is exactly what will be created. Untick anything you do not want and rename what you like.
              Nothing already on the appliance is changed.
            </p>

            <h3 className="k-heading">{cap(w.sensLevels)}</h3>
            <p className="k-setup-hint">
              <em>How sensitive a document is.</em> Every document gets one level when it is uploaded, and a person
              sees it only if one of their roles can see that level. Untick a level you won&apos;t use and it is
              offered nowhere. You can rename or hide levels later under Roles &amp; permissions.
            </p>
            <More topic="levels" label={w.sensLevels} industry={pack?.id} levels={choices.levels} />
            <div className="k-setup-grid">
              {choices.levels.map((lv, i) => (
                <div key={lv.code} className="k-setup-row">
                  <input
                    className="k-input"
                    aria-label={`Name for level ${i + 1}`}
                    value={lv.display_label}
                    onChange={(e) =>
                      patch((c) => ({
                        ...c,
                        levels: c.levels.map((x) => (x.code === lv.code ? { ...x, display_label: e.target.value } : x))
                      }))
                    }
                  />
                  {i > 0 ? (
                    <label className="k-choice">
                      <input
                        type="checkbox"
                        checked={!lv.hidden}
                        onChange={(e) =>
                          patch((c) => ({
                            ...c,
                            levels: c.levels.map((x) => (x.code === lv.code ? { ...x, hidden: !e.target.checked } : x))
                          }))
                        }
                      />
                      In use
                    </label>
                  ) : (
                    <span className="k-muted">Base level: everyone who signs in sees documents at this level</span>
                  )}
                </div>
              ))}
            </div>

            {choices.labels.length ? (
              <>
                <h3 className="k-heading">Topics</h3>
                <p className="k-setup-hint">
                  <em>What a document is about.</em> A document with a topic reaches only the roles given that topic,
                  even if others can see its level. An unlisted topic&apos;s name is secret too; a listed topic&apos;s
                  name is in everyone&apos;s list, so anyone can file a document under it.
                </p>
                <More topic="labels" label="topics" industry={pack?.id} levels={choices.levels} />
              </>
            ) : null}
            <div className="k-setup-list">
            {choices.labels.map((lb) => (
              <label key={lb.key} className="k-choice">
                <input type="checkbox" checked={isOn(`label:${lb.key}`)} onChange={() => toggle(`label:${lb.key}`)} />
                {lb.label} <span className="k-muted">({lb.visibility === "open" ? "listed" : "unlisted"})</span>
              </label>
            ))}
            </div>

            <h3 className="k-heading">Roles</h3>
            <p className="k-setup-hint">
              <em>A job.</em> Everyone in a role gets its permissions (what they can do) and its levels and topics
              (what they can see). People are added to roles after set-up, under Roles &amp; permissions.
            </p>
            <More topic="roles" label="roles" industry={pack?.id} levels={choices.levels} />
            {choices.roles.map((r) => (
              <div key={r.name} className="k-setup-role">
                <label className="k-choice">
                  <input type="checkbox" checked={isOn(`role:${r.name}`)} onChange={() => toggle(`role:${r.name}`)} />
                  <strong>{r.name}</strong>
                </label>
                <span className="k-muted">{r.description}</span>
                <span className="k-setup-sees">
                  Sees:{" "}
                  {r.levels
                    .map((code) => choices.levels.find((l) => l.code === code))
                    .filter((l) => l && !l.hidden)
                    .map((l) => l!.display_label)
                    .join(", ") || "the base level"}
                  {r.labels.filter((k) => isOn(`label:${k}`)).length
                    ? ` · topics: ${r.labels
                        .filter((k) => isOn(`label:${k}`))
                        .map((k) => choices.labels.find((l) => l.key === k)?.label ?? k)
                        .join(", ")}`
                    : ""}
                </span>
              </div>
            ))}

            {choices.caseTypes.length ? (
              <>
                <h3 className="k-heading">{w.caseTypes}</h3>
                <p className="k-setup-hint">
                  <em>{cap(w.rcases)} for confidential matters.</em> Documents in a {w.case} are seen only by the people
                  its {lc(w.owner)} names. Everyone else, administrators included, gets &ldquo;{w.case} not found&rdquo;.
                </p>
                <More topic="caseTypes" label={lc(w.caseTypes)} industry={pack?.id} levels={choices.levels} />
              </>
            ) : null}
            <div className="k-setup-list">
            {choices.caseTypes.map((t) => (
              <label key={t.name} className="k-choice">
                <input type="checkbox" checked={isOn(`type:${t.name}`)} onChange={() => toggle(`type:${t.name}`)} />
                {t.name} <span className="k-muted">(members reviewed every {t.review_interval_days} days)</span>
              </label>
            ))}
            </div>

            <div className="k-setup-actions">
              <button
                type="button"
                className="k-btn k-btn-primary"
                onClick={() => setStep(custodianNeeded ? 4 : 5)}
              >
                Next
              </button>
              <button type="button" className="k-btn" onClick={() => setStep(2)}>
                Back
              </button>
            </div>
          </>
        ) : null}

        {step === 4 && choices ? (
          <>
            <h2 className="k-heading">Who is your {lc(w.custodian)}?</h2>
            <p className="k-muted">
              The {lc(w.custodian)} looks after {w.rcases}: they see each {w.case}&apos;s code,{" "}
              {lc(w.owner)} and the people on it, never its name or documents, and can give emergency access.{" "}
              {cap(w.rcases)} cannot be created until someone holds this role. They will be added to <strong>{choices.custodianRole}</strong>.
            </p>
            <More topic="custodian" label={`the ${lc(w.custodian)}`} industry={pack?.id} />
            <label className="k-setup-field">
              Custodian
              <select
                className="k-input"
                value={choices.custodianUserId ?? ""}
                onChange={(e) => patch((c) => ({ ...c, custodianUserId: e.target.value || null }))}
              >
                <option value="">Later (the dashboard will remind you)</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.display_name || u.username}
                  </option>
                ))}
              </select>
            </label>
            <div className="k-setup-actions">
              <button type="button" className="k-btn k-btn-primary" onClick={() => setStep(5)}>
                Next
              </button>
              <button type="button" className="k-btn" onClick={() => setStep(3)}>
                Back
              </button>
            </div>
          </>
        ) : null}

        {step === 5 && choices ? (
          outcomes === null ? (
            <>
              <h2 className="k-heading">Ready</h2>
              <ul className="k-setup-summary">
                <li>
                  Organisation: <strong>{orgName.trim() || "(no name)"}</strong>
                </li>
                <li>
                  Kind: <strong>{pack?.name}</strong>
                </li>
                <li>
                  {cap(w.rcases)}: <strong>{choices.restrictedCases ? "on" : "off"}</strong>
                </li>
                <li>
                  {finalChoices(choices).roles.length} role(s), {finalChoices(choices).labels.length} label(s),{" "}
                  {finalChoices(choices).caseTypes.length} {lc(w.caseTypes)}
                </li>
              </ul>
              <div className="k-setup-actions">
                <button type="button" className="k-btn k-btn-primary" disabled={busy} onClick={() => void apply()}>
                  {busy ? "Setting up…" : "Set up Kuloko"}
                </button>
                <button type="button" className="k-btn" disabled={busy} onClick={() => setStep(custodianNeeded ? 4 : 3)}>
                  Back
                </button>
              </div>
            </>
          ) : (
            <>
              <h2 className="k-heading">{busy ? "Setting up…" : failed.length ? "Done, with problems" : "Done"}</h2>
              <ul className="k-setup-log" aria-live="polite">
                {outcomes.map((o, i) => (
                  <li key={i} className={o.ok ? "is-ok" : "is-bad"}>
                    <span aria-hidden="true">{o.ok ? "✓" : "✕"}</span> {o.what}
                    {o.note ? <span className="k-muted"> — {o.note}</span> : null}
                  </li>
                ))}
              </ul>
              {!busy ? (
                <div className="k-setup-actions">
                  <button type="button" className="k-btn k-btn-primary" onClick={() => router.replace("/")}>
                    Start using Kuloko
                  </button>
                  <button type="button" className="k-btn" onClick={() => router.push("/admin/users")}>
                    Add people
                  </button>
                </div>
              ) : null}
            </>
          )
        ) : null}
      </section>
    </div>
  );
}
