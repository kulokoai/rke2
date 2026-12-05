/**
 * WP-AC5F-1 — applying a starter pack (docs/WP-AC5F_FirstRun_Kickoff.md §3.2).
 *
 * Every item goes through the SAME audited endpoint an administrator's screen
 * uses — no back door, and the audit log shows each one as the
 * administrator's action. ADDITIVE ONLY: a role, label or case type whose
 * name already exists is left exactly as it is (reported, never changed).
 * Each step reports its own outcome; one refusal does not stop the rest.
 */

export type PackLevel = { code: string; display_label: string; hidden: boolean };
export type PackLabel = { key: string; label: string; visibility: "open" | "need_to_know" };
export type PackRole = {
  name: string;
  description: string;
  levels: string[];
  labels: string[];
  permissions: string[];
};
export type PackCaseType = { name: string; review_interval_days: number; roles: string[] };
export type StarterPack = {
  id: string;
  name: string;
  description: string;
  restricted_cases: boolean;
  levels: PackLevel[];
  labels: PackLabel[];
  roles: PackRole[];
  case_types: PackCaseType[];
  custodian_role: string | null;
};

/** What the administrator kept on the review page. */
export type FirstRunChoices = {
  organisationName: string;
  industry: string;
  restrictedCases: boolean;
  levels: PackLevel[];
  labels: PackLabel[];
  roles: PackRole[];
  caseTypes: PackCaseType[];
  custodianRole: string | null;
  custodianUserId: string | null;
};

export type StepOutcome = { what: string; ok: boolean; note?: string };

export type Api = (method: string, path: string, body?: unknown) => Promise<unknown>;

const enc = encodeURIComponent;

function message(err: unknown): string {
  const e = err as { detail?: unknown; message?: string };
  if (typeof e?.detail === "string" && e.detail) return e.detail;
  return e?.message || "Refused.";
}

/** Choices derived from a pack, with the confidential-matters answer applied. */
export function choicesFromPack(pack: StarterPack, restrictedCases: boolean, organisationName = ""): FirstRunChoices {
  return {
    organisationName,
    industry: pack.id,
    restrictedCases,
    levels: pack.levels.map((l) => ({ ...l })),
    labels: pack.labels.map((l) => ({ ...l })),
    roles: pack.roles.map((r) => ({
      ...r,
      permissions: restrictedCases ? [...r.permissions] : r.permissions.filter((s) => !s.startsWith("cases."))
    })),
    caseTypes: restrictedCases ? pack.case_types.map((c) => ({ ...c, roles: [...c.roles] })) : [],
    custodianRole: restrictedCases ? pack.custodian_role : null,
    custodianUserId: null
  };
}

export async function applyFirstRun(
  c: FirstRunChoices,
  api: Api,
  report: (o: StepOutcome) => void = () => {}
): Promise<StepOutcome[]> {
  const out: StepOutcome[] = [];
  const log = (o: StepOutcome) => {
    out.push(o);
    report(o);
  };
  async function step(what: string, fn: () => Promise<unknown>, okNote?: string) {
    try {
      await fn();
      log({ what, ok: true, note: okNote });
      return true;
    } catch (err) {
      log({ what, ok: false, note: message(err) });
      return false;
    }
  }

  // 1. Levels: names first, then hiding (the lowest level is never hidden).
  const current = ((await api("GET", "/api/classifications").catch(() => ({}))) as {
    classifications?: Array<{ code: string; display_label: string; hidden?: boolean }>;
  }).classifications ?? [];
  for (const lv of c.levels) {
    const now = current.find((x) => x.code === lv.code);
    if (!now) continue;
    if (lv.display_label.trim() && now.display_label !== lv.display_label.trim()) {
      await step(`Level ${now.display_label} renamed to ${lv.display_label.trim()}`, () =>
        api("PATCH", `/api/classifications/${enc(lv.code)}`, { display_label: lv.display_label.trim() })
      );
    }
    if (Boolean(now.hidden) !== lv.hidden) {
      await step(`Level ${lv.display_label} ${lv.hidden ? "hidden" : "shown"}`, () =>
        api("PUT", `/api/classifications/${enc(lv.code)}/hidden`, { hidden: lv.hidden })
      );
    }
  }

  // 2. Labels (by key).
  const labelIds = new Map<string, string>();
  const existingLabels = ((await api("GET", "/api/compartments/manage").catch(() => ({}))) as {
    compartments?: Array<{ id: string; key: string }>;
  }).compartments ?? [];
  for (const l of existingLabels) labelIds.set(l.key, l.id);
  for (const lb of c.labels) {
    if (labelIds.has(lb.key)) {
      log({ what: `Label ${lb.label}`, ok: true, note: "already exists, left unchanged" });
      continue;
    }
    await step(`Label ${lb.label} created (${lb.visibility === "open" ? "open" : "need-to-know"})`, async () => {
      const made = (await api("POST", "/api/compartments", lb)) as { id: string };
      labelIds.set(lb.key, made.id);
    });
  }

  // 3. Roles (by name). Existing ones are never touched.
  const groupIds = new Map<string, string>();
  const created = new Set<string>();
  const existingGroups = ((await api("GET", "/api/groups").catch(() => ({}))) as {
    groups?: Array<{ id: string; name: string }>;
  }).groups ?? [];
  for (const g of existingGroups) groupIds.set(g.name.toLowerCase(), g.id);
  for (const r of c.roles) {
    if (groupIds.has(r.name.toLowerCase())) {
      log({ what: `Role ${r.name}`, ok: true, note: "already exists, left unchanged" });
      continue;
    }
    const ok = await step(`Role ${r.name} created`, async () => {
      const made = (await api("POST", "/api/groups", { name: r.name, description: r.description })) as { id: string };
      groupIds.set(r.name.toLowerCase(), made.id);
      created.add(r.name.toLowerCase());
    });
    if (!ok) continue;
    const gid = groupIds.get(r.name.toLowerCase())!;
    await step(`Role ${r.name}: permissions`, () => api("PUT", `/api/groups/${enc(gid)}/permissions`, { slugs: r.permissions }));
    await step(`Role ${r.name}: levels`, () => api("PUT", `/api/groups/${enc(gid)}/levels`, { codes: r.levels }));
    for (const key of r.labels) {
      const lid = labelIds.get(key);
      if (!lid) continue;
      const name = c.labels.find((l) => l.key === key)?.label ?? key;
      await step(`Role ${r.name}: label ${name}`, () => api("PUT", `/api/compartments/${enc(lid)}/groups/${enc(gid)}`));
    }
  }

  // 4. Kinds of case (restricted cases on only).
  if (c.restrictedCases && c.caseTypes.length) {
    const existingTypes = ((await api("GET", "/api/case-types").catch(() => ({}))) as {
      case_types?: Array<{ name: string }>;
    }).case_types ?? [];
    const have = new Set(existingTypes.map((t) => t.name.toLowerCase()));
    for (const ct of c.caseTypes) {
      if (have.has(ct.name.toLowerCase())) {
        log({ what: `Case type ${ct.name}`, ok: true, note: "already exists, left unchanged" });
        continue;
      }
      let typeId = "";
      const ok = await step(`Case type ${ct.name} created`, async () => {
        const made = (await api("POST", "/api/case-types", {
          name: ct.name,
          restricted: true,
          review_interval_days: ct.review_interval_days
        })) as { id: string };
        typeId = made.id;
      });
      const gids = ct.roles.map((n) => groupIds.get(n.toLowerCase())).filter((x): x is string => Boolean(x));
      if (ok && gids.length) {
        await step(`Case type ${ct.name}: who may create it`, () =>
          api("PUT", `/api/case-types/${enc(typeId)}/roles`, { group_ids: gids })
        );
      }
    }
  }

  // 5. The custodian: only into a role this run created (never edit an
  //    existing role's members).
  if (c.restrictedCases && c.custodianRole && c.custodianUserId) {
    const key = c.custodianRole.toLowerCase();
    const gid = groupIds.get(key);
    if (gid && created.has(key)) {
      await step(`Custodian added to ${c.custodianRole}`, () =>
        api("PUT", `/api/groups/${enc(gid)}/members`, { user_ids: [c.custodianUserId] })
      );
    } else {
      log({
        what: `Custodian`,
        ok: false,
        note: `${c.custodianRole} already existed, so its members were not changed. Add the custodian there yourself.`
      });
    }
  }

  // 6. The profile, last: the first run is done.
  await step("Organisation settings saved", () =>
    api("PUT", "/api/appliance/profile", {
      organisation_name: c.organisationName.trim() || null,
      industry: c.industry,
      features: { restricted_cases: c.restrictedCases },
      first_run: "done"
    })
  );
  return out;
}
