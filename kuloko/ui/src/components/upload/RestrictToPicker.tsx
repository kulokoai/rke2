"use client";

/**
 * WP-AC5b (AC5 §3 Upload, Q-10, Q-17) — "Restrict to…" on the upload screen.
 *
 * Lists the OPEN restricted cases the uploader is an active member of, plus
 * "New restricted case…" for holders of cases.create. The default reads
 * "Not restricted". No help text sits near it (WP-UX2 §3-δ item 8 applies
 * here as it does to the label picker — deliberate-by-design.test.ts pins
 * this file too). With no case to offer and no right to create one, it
 * renders nothing.
 *
 * When a case is chosen, the label-gap warning names the members who would
 * not see the document at the chosen level and labels (Q-17), before Upload
 * is pressed. The appliance computes it; this only shows it.
 */

import { useCallback, useEffect, useState } from "react";
import {
  getCaseGap,
  listMyCases,
  type CaseSummary,
  type GapQuery,
  type GapRow
} from "@/lib/api/casesClient";
import { NewCaseForm } from "@/components/cases/NewCaseForm";
import { useApplianceProfile } from "@/lib/applianceProfile";
import { TERMS, termsFor, type Terms } from "@/lib/terms";

export const NOT_RESTRICTED = "Not restricted";
const NEW_CASE = "__new__";

export function gapSentence(missing: GapRow[], memberCount: number, w: Terms = TERMS.police): string {
  const names = missing.map((m) => `${m.user} (${m.lacks.join(", ")})`).join(", ");
  const who = w === TERMS.police ? `member${memberCount === 1 ? "" : "s"}` : `${memberCount === 1 ? "person" : "people"} on the ${w.case}`;
  return `${missing.length} of ${memberCount} ${who} will not see this document: ${names}.`;
}

export function RestrictToPicker({
  canCreate,
  value,
  onChange,
  gapQuery,
  id = "ingest-restrict-to"
}: {
  canCreate: boolean;
  value: string;
  onChange: (handle: string) => void;
  /** The level and labels the document would go up with (web: code + ids;
   *  desktop: rank + keys). */
  gapQuery: GapQuery;
  id?: string;
}) {
  const [cases, setCases] = useState<CaseSummary[] | null>(null);
  const profile = useApplianceProfile();
  const w = termsFor(profile?.industry);
  const [creating, setCreating] = useState(false);
  const [gap, setGap] = useState<{ missing: GapRow[]; member_count: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await listMyCases();
      setCases(data.cases.filter((c) => c.state === "open"));
    } catch {
      setCases([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A stable key, so a fresh object with the same values does not refetch.
  const gapKey = JSON.stringify(gapQuery);
  useEffect(() => {
    setGap(null);
    const g = JSON.parse(gapKey) as GapQuery;
    if (!value || (!g.classification && typeof g.rank !== "number")) return;
    let live = true;
    getCaseGap(value, g)
      .then((g) => {
        if (live) setGap(g);
      })
      .catch(() => {
        if (live) setGap(null);
      });
    return () => {
      live = false;
    };
  }, [value, gapKey]);

  // WP-AC5F-1: restricted cases switched off on this appliance -> no picker.
  if (profile && !profile.features.restricted_cases) return null;
  if (cases === null) return null;
  if (cases.length === 0 && !canCreate) return null;

  return (
    <>
      <p className="k-upload-field">
        <label htmlFor={id}>
          Restrict to:
        </label>
        <select
          id={id}
          value={creating ? NEW_CASE : value}
          onChange={(e) => {
            if (e.target.value === NEW_CASE) {
              setCreating(true);
              return;
            }
            setCreating(false);
            onChange(e.target.value);
          }}
        >
          <option value="">{NOT_RESTRICTED}</option>
          {cases.map((c) => (
            <option key={c.handle} value={c.handle}>
              {c.name} ({c.handle})
            </option>
          ))}
          {canCreate ? <option value={NEW_CASE}>New {w.rcase}…</option> : null}
        </select>
      </p>
      {creating ? (
        <div className="k-card k-case-card" style={{ textAlign: "left", margin: "0 auto 8px", maxWidth: 640 }}>
          <NewCaseForm
            onCancel={() => setCreating(false)}
            onCreated={(c) => {
              setCreating(false);
              void load().then(() => onChange(c.handle));
            }}
          />
        </div>
      ) : null}
      {value && gap && gap.missing.length > 0 ? (
        <p className="k-chip k-chip-amber k-upload-gap" role="status" data-testid="case-gap-warning">
          {gapSentence(gap.missing, gap.member_count, w)}
        </p>
      ) : null}
    </>
  );
}
