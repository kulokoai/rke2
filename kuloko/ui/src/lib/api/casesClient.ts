/**
 * WP-AC5b — restricted cases: the client for /api/cases, /api/case-types,
 * /api/custodian/cases and /api/notices (WP-AC5a's API, API level 7).
 *
 * Every refusal the appliance gives about a case is "case not found" for a
 * case the caller is not a member of, exactly as for one that does not exist
 * (D4). Screens show that sentence verbatim; they never sharpen it.
 */

import { cp } from "@/lib/api/controlPlane";
import { getApplianceProfile } from "@/lib/applianceProfile";
import { lc, termsFor, type Terms } from "@/lib/terms";

export type CaseState = "open" | "closed" | "archived" | "retired";

export type CaseSummary = {
  handle: string;
  name: string;
  type: string;
  state: CaseState;
  owner: string | null;
  deputy: string | null;
  member_count: number;
  created_at: string;
  /** WP-AC6: when the owner should next confirm the members. */
  review_due?: string | null;
  overdue?: boolean;
};

export type CasePerson = { id: string; name: string; active: boolean };

export type CaseMember = CasePerson & {
  added_at: string;
  added_by: string | null;
  added_reason: string | null;
  emergency: boolean;
};

export type CaseDocument = {
  document: string;
  display_name: string;
  mode: "native" | "copy" | "moved";
  source_display_name: string | null;
  assigned_at: string;
  assigned_by: string | null;
};

export type CaseDetail = {
  handle: string;
  name: string;
  type: string;
  state: CaseState;
  created_at: string;
  owner: CasePerson | null;
  deputy: CasePerson | null;
  my_role: "owner" | "deputy" | "member";
  members: CaseMember[];
  subjects: Array<CasePerson & { added_at: string }>;
  documents: CaseDocument[];
  /** WP-AC6. */
  review_due?: string | null;
  overdue?: boolean;
};

export type CaseHistoryRow = {
  member: string | null;
  added_at: string;
  added_by: string | null;
  reason: string | null;
  emergency: boolean;
  removed_at: string | null;
  removed_by: string | null;
};

export type CaseType = {
  id: string;
  name: string;
  restricted: boolean;
  review_interval_days: number | null;
  active: boolean;
  created_at?: string;
  roles?: Array<{ id: string; name: string }>;
};

export type Person = { id: string; name: string; username: string };

export type GapRow = { user: string; lacks: string[] };

export type CustodianCase = {
  handle: string;
  type: string;
  state: CaseState;
  owner: string | null;
  deputy: string | null;
  members: string[];
  member_count: number;
  created_at: string;
  /** WP-AC6. */
  review_due?: string | null;
  overdue?: boolean;
  no_owner?: boolean;
};

export type ServerNotice = {
  id: string;
  kind: string;
  body: Record<string, unknown>;
  created_at: string;
  read: boolean;
};

const h = (handle: string) => encodeURIComponent(handle);
const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

// ── Cases (members) ──────────────────────────────────────────────────────

export const listMyCases = () => cp<{ cases: CaseSummary[] }>("/api/cases/mine");

export const getCase = (handle: string) => cp<CaseDetail>(`/api/cases/${h(handle)}`);

export const getCaseHistory = (handle: string) =>
  cp<{ handle: string; history: CaseHistoryRow[] }>(`/api/cases/${h(handle)}/history`);

export const getCasePeople = () => cp<{ people: Person[] }>("/api/cases/people");

export const getCreatableCaseTypes = () =>
  cp<{ case_types: Array<{ id: string; name: string }> }>("/api/case-types/creatable");

export const createCase = (body: {
  case_type_id: string;
  name: string;
  deputy_user_id?: string | null;
  member_user_ids?: string[];
  subject_user_ids?: string[];
}) => cp<{ handle: string; name: string; state: CaseState }>("/api/cases", json(body));

export const addCaseMember = (handle: string, userId: string) =>
  cp(`/api/cases/${h(handle)}/members`, json({ user_id: userId }));

export const removeCaseMember = (handle: string, userId: string) =>
  cp(`/api/cases/${h(handle)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" });

/** A level by code (web) or rank (desktop); labels by id (web) or key (desktop). */
export type GapQuery = {
  classification?: string;
  rank?: number;
  labels?: string[];
  labelKeys?: string[];
};

export const getCaseGap = (handle: string, g: GapQuery) => {
  const q = new URLSearchParams();
  if (g.classification) q.set("classification", g.classification);
  else if (typeof g.rank === "number") q.set("rank", String(g.rank));
  for (const l of g.labels ?? []) q.append("labels", l);
  for (const k of g.labelKeys ?? []) q.append("label_keys", k);
  return cp<{ missing: GapRow[]; member_count: number }>(`/api/cases/${h(handle)}/gap?${q}`);
};

export const addCaseDocument = (handle: string, document: string, mode: "copy" | "moved") =>
  cp<{ handle: string; document: string; mode: string; display_name?: string }>(
    `/api/cases/${h(handle)}/documents`,
    json({ document, mode })
  );

/** Documents the caller can see, for the copy-in picker (the register, searched). */
export const searchVisibleDocuments = (q: string) =>
  cp<{ documents: Array<{ name: string; display_name?: string }> }>(
    `/api/documents?limit=20&q=${encodeURIComponent(q)}`
  );

// ── WP-AC6: lifecycle (owner / deputy) ───────────────────────────────────

export const closeCase = (handle: string) => cp(`/api/cases/${h(handle)}/close`, json({}));
export const reopenCase = (handle: string) => cp(`/api/cases/${h(handle)}/reopen`, json({}));
export const recertifyCase = (handle: string, keep: string[]) =>
  cp<{ confirmed: number; removed: number; review_due: string | null }>(
    `/api/cases/${h(handle)}/recertify`,
    json({ keep_user_ids: keep })
  );
export const setCaseDeputy = (handle: string, userId: string | null) =>
  cp(`/api/cases/${h(handle)}/deputy`, json({ user_id: userId }));

// ── Custodian (handles only) ─────────────────────────────────────────────

export const listCustodianCases = () =>
  cp<{ cases: CustodianCase[] }>("/api/custodian/cases");

export type CustodianMember = { id: string; name: string; active: boolean; emergency: boolean };

export const getCustodianCase = (handle: string) =>
  cp<CustodianCase & { members_detail: CustodianMember[] }>(
    `/api/custodian/cases/${h(handle)}`
  );

export const previewReactivate = (handle: string) =>
  cp<{ handle: string; regain: string[] }>(`/api/custodian/cases/${h(handle)}/reactivate-preview`);

export const custodianAction = (
  handle: string,
  action: "archive" | "reactivate" | "retire"
) => cp<{ handle: string; state: CaseState }>(`/api/custodian/cases/${h(handle)}/${action}`, json({}));

export const appointOwner = (handle: string, userId: string) =>
  cp(`/api/custodian/cases/${h(handle)}/owner`, json({ user_id: userId }));

export const emergencyAdd = (handle: string, userId: string, reason: string) =>
  cp(`/api/custodian/cases/${h(handle)}/emergency-member`, json({ user_id: userId, reason }));

export const confirmEmergency = (handle: string, userId: string) =>
  cp(`/api/cases/${h(handle)}/members/${encodeURIComponent(userId)}/confirm`, json({}));

// ── Case types (groups.manage) ───────────────────────────────────────────

export const listCaseTypes = () => cp<{ case_types: CaseType[] }>("/api/case-types");

export const createCaseType = (body: {
  name: string;
  restricted?: boolean;
  review_interval_days?: number | null;
}) => cp<CaseType>("/api/case-types", json({ restricted: true, ...body }));

export const setCaseTypeRoles = (id: string, groupIds: string[]) =>
  cp(`/api/case-types/${encodeURIComponent(id)}/roles`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ group_ids: groupIds })
  });

export const setCaseTypeActive = (id: string, active: boolean) =>
  cp(`/api/case-types/${encodeURIComponent(id)}/${active ? "activate" : "deactivate"}`, json({}));

// ── Notices (Q-20) ───────────────────────────────────────────────────────

export const listNotices = () => cp<{ notices: ServerNotice[] }>("/api/notices?limit=50");

export const markNoticeRead = (id: string) =>
  cp(`/api/notices/${encodeURIComponent(id)}/read`, json({}));

/**
 * One sentence per notice kind. A member's notice names the case; a
 * custodian's carries the handle only — the server chose the body, this
 * only words it, and never adds anything the body does not carry.
 */
export function noticeText(
  n: Pick<ServerNotice, "kind" | "body">,
  // WP-AC5F-2: this appliance's words (police, i.e. today's, by default).
  w: Terms = termsFor(getApplianceProfile()?.industry)
): {
  title: string;
  detail?: string;
  href?: string;
} {
  const b = n.body as Record<string, string | undefined>;
  const owner = lc(w.owner);
  const deputy = lc(w.deputy);
  // "X now owns Y" reads naturally only with the police word; others say "is now the …".
  const owns = (who: string) => (w.owner === "Owner" ? `${who} now owns ${label}` : `${who} is now the ${owner} of ${label}`);
  const handle = typeof b.handle === "string" ? b.handle : "";
  const label = b.case ? `${b.case} (${handle})` : handle;
  const memberHref = handle && b.case ? `/cases/${handle}` : undefined;
  const custodianHref = handle && !b.case ? "/custodian" : undefined;
  switch (n.kind) {
    case "case.added":
      return { title: `You were added to ${label}`, detail: b.by ? `By ${b.by}.` : undefined, href: memberHref };
    case "case.removed":
      return { title: `You were removed from ${label}` };
    case "case.member_added":
      return { title: `${b.member ?? "Someone"} was added to ${label}`, detail: b.by ? `By ${b.by}.` : undefined, href: memberHref };
    case "case.member_removed":
      return { title: `${b.member ?? "Someone"} was removed from ${label}`, detail: b.by ? `By ${b.by}.` : undefined, href: memberHref };
    case "case.emergency_added":
      return {
        title: `Emergency access: ${b.member ?? "someone"} was added to ${label}`,
        detail: [b.by ? `By ${lc(w.custodian)} ${b.by}.` : "", b.reason ? `Reason: ${b.reason}` : ""].filter(Boolean).join(" "),
        href: memberHref ?? custodianHref
      };
    case "case.closed":
      return { title: `${label} was closed`, href: memberHref };
    case "case.reopened":
      return { title: `${label} was reopened`, href: memberHref };
    case "case.archived":
      return { title: `${label} was archived`, href: custodianHref };
    case "case.reactivated":
      return { title: `${label} was reactivated`, href: memberHref ?? custodianHref };
    case "case.retired":
      return { title: `${label} was retired` };
    case "case.owner_appointed":
      return { title: owns(b.owner ?? `A new ${owner}`), href: memberHref ?? custodianHref };
    case "case.owner_promoted":
      return { title: owns(b.owner ?? `The ${deputy}`), detail: `The previous ${owner}'s account was deactivated.`, href: memberHref ?? custodianHref };
    case "case.no_owner":
      return {
        title: `${handle} has no active ${owner}`,
        detail: w.owner === "Owner" ? "Appoint one from its members." : `Appoint one from the people on it.`,
        href: custodianHref
      };
    case "case.review_due":
      return { title: `${label} is due for review`, href: memberHref ?? custodianHref };
    case "case.credential_reset":
      return {
        title: `${b.member ?? "Someone"} on ${label} had their sign-in reset`,
        detail: `An administrator reset their ${b.what ?? "password or second factor"}.`,
        href: memberHref ?? custodianHref
      };
    case "case.deputy_set":
      return { title: `You are now the ${deputy} of ${label}`, detail: b.by ? `By ${b.by}.` : undefined, href: memberHref };
    case "case.custodian_granted":
      return { title: `Someone was given the ${lc(w.custodian)} role`, detail: b.detail ?? undefined, href: "/custodian" };
    default:
      return { title: label ? `Update on ${label}` : "Update" };
  }
}
