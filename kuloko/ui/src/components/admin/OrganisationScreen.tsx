"use client";

/**
 * WP-AC5F-1 — Admin → Organisation (policies.manage; docs/WP-AC5F_FirstRun_Kickoff.md §3.6).
 *
 * The organisation's name, its kind, and the restricted-cases switch. The
 * appliance refuses turning restricted cases off while any case is open,
 * closed or archived; its sentence is shown as is. "Run the starter set
 * again" only ever adds what is ticked.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { ApiError, cp } from "@/lib/api/controlPlane";
import { loadApplianceProfile, setApplianceProfile, type ApplianceProfile } from "@/lib/applianceProfile";

import { cap, lc, localiseRefusal, termsFor } from "@/lib/terms";

const INDUSTRY_NAME: Record<string, string> = {
  police: "Police service",
  education: "School division",
  shipping: "Shipping / logistics",
  legal: "Law firm",
  hr: "HR / payroll bureau",
  general: "General business"
};

export function OrganisationScreen() {
  const [profile, setProfile] = useState<ApplianceProfile | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    cp<ApplianceProfile>("/api/appliance/profile")
      .then((p) => {
        setProfile(p);
        setName(p.organisation_name ?? "");
      })
      .catch(() => setError("Could not load the organisation settings."));
  }, []);

  async function save(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const p = await cp<ApplianceProfile>("/api/appliance/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      setProfile(p);
      setApplianceProfile(p);
      void loadApplianceProfile(true);
      setNotice(done);
    } catch (err) {
      setError(
        err instanceof ApiError && typeof err.detail === "string"
          ? localiseRefusal(err.detail, termsFor(profile?.industry))
          : "Could not save."
      );
    } finally {
      setBusy(false);
    }
  }

  if (!profile) {
    return (
      <div className="k-admin-page">
        <AdminPageHeader title="Organisation" error={error} />
        {!error ? <p className="k-muted">Loading…</p> : null}
      </div>
    );
  }

  const casesOn = profile.features.restricted_cases;
  const w = termsFor(profile.industry);

  return (
    <div className="k-admin-page k-setup">
      <AdminPageHeader
        title="Organisation"
        subtitle="What Kuloko shows depends on these settings. Who can see a document never does."
        help={casesOn ? ["organisation", "custodian"] : "organisation"}
        error={error}
        notice={notice}
      />

      <section className="k-card k-setup-card">
        <h2 className="k-heading">Name</h2>
        <div className="k-case-inline">
          <input
            className="k-input"
            aria-label="Organisation name"
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="button"
            className="k-btn k-btn-primary k-btn-sm"
            disabled={busy || name.trim() === (profile.organisation_name ?? "")}
            onClick={() => void save({ organisation_name: name }, "Name saved. Audited.")}
          >
            Save name
          </button>
        </div>
        <p className="k-muted k-case-note">Shown at the top of every page and on the sign-in page.</p>
      </section>

      <section className="k-card k-setup-card">
        <h2 className="k-heading">Kind of organisation</h2>
        <p>
          <strong>{INDUSTRY_NAME[profile.industry] ?? profile.industry}</strong>
          {profile.first_run === "skipped" ? <span className="k-muted"> · first set-up was skipped</span> : null}
        </p>
        <p>
          <Link className="k-btn k-btn-sm" href="/setup?rerun=1">
            Run the starter set again
          </Link>
        </p>
        <p className="k-muted k-case-note">
          Adds only what you tick. Nothing that already exists is changed or removed.
        </p>
      </section>

      <section className="k-card k-setup-card">
        <h2 className="k-heading">{cap(w.rcases)}</h2>
        <p>
          Currently <strong>{casesOn ? "on" : "off"}</strong>.{" "}
          {casesOn
            ? `Named people can keep confidential matters in ${w.rcases}, looked after by a ${lc(w.custodian)}.`
            : `No ${w.case} screens, ${w.case} permissions or ${lc(w.custodian)} reminders are shown.`}
        </p>
        <button
          type="button"
          className={casesOn ? "k-btn k-btn-sm" : "k-btn k-btn-primary k-btn-sm"}
          disabled={busy}
          onClick={() => {
            if (casesOn && !window.confirm(`Turn ${w.rcases} off? ${cap(w.case)} screens and permissions will be hidden.`)) return;
            void save(
              { features: { restricted_cases: !casesOn } },
              casesOn ? `${cap(w.rcases)} are off. Audited.` : `${cap(w.rcases)} are on. Audited.`
            );
          }}
        >
          {casesOn ? `Turn ${w.rcases} off` : `Turn ${w.rcases} on`}
        </button>
      </section>
    </div>
  );
}
