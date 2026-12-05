/**
 * WP6 — thin client for the kuloko-api control plane.
 *
 * Same-origin: Caddy routes /api/* to kuloko-api, so plain fetch() with the
 * HttpOnly kuloko_session cookie just works. Any 401 outside the login page
 * means the session expired or was revoked (idle timeout, deactivation,
 * password reset) → hard redirect to /login.
 */

import { revokeAllApplianceMedia } from "@/lib/media/applianceImage";

export class ApiError extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, detail: unknown) {
    super(typeof detail === "string" ? detail : `Request failed (${status})`);
    this.status = status;
    this.detail = detail;
  }
}

// WP-UX1 (UX1-ε): session expiry is handled ONCE, globally, at this wrapper —
// the same "one predicate, reused everywhere" discipline Phase C ran on. Any
// 401 lands the user on the login page with reason=session, where the locked
// wording ("Your session expired — please sign in again.") is shown instead
// of controls silently disappearing (standing finding #2). Exported so the
// approved raw-fetch call-sites (queryStreamClient) route their 401s through
// the SAME handler — never a per-surface variant.
export function redirectToLogin() {
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    // WP-F0D: drop evidence images before leaving (the page load would too;
    // this does not depend on it).
    revokeAllApplianceMedia();
    const callbackUrl = encodeURIComponent(
      window.location.pathname + window.location.search
    );
    window.location.href = `/login?callbackUrl=${callbackUrl}&reason=session`;
  }
}

// A face import holds the rest of the folder in this page. Navigating to
// /login on a 401 throws that list away, so while a batch is being copied
// the page stays put and asks the user to sign in here.
let holdPage = false;

export function holdPageOn401(hold: boolean) {
  holdPage = hold;
}

/**
 * A 401 that is NOT a lost session: the caller IS signed in and re-typed a
 * credential that was wrong — the current password on Change password, or
 * the authenticator code that confirms TOTP enrolment. kuloko-api answers
 * those with 401 too (tests/wp3_auth.py pins it), so the wrapper below must
 * not read them as expiry: doing so signed the user out for a typo, and the
 * screen's own "Invalid code — try again" message never showed.
 *
 * Matched on path AND the server's exact refusal, so a 401 from either
 * endpoint for any OTHER reason (a session that really did expire while the
 * form was open) still takes the one global sign-in path.
 */
const CREDENTIAL_RECHECK_401: Record<string, string> = {
  "/api/auth/password": "current password incorrect",
  "/api/auth/totp/enroll/verify": "invalid code"
};

async function isCredentialRecheck401(path: string, response: Response): Promise<unknown> {
  const expected = CREDENTIAL_RECHECK_401[path.split("?")[0]];
  if (!expected) return undefined;
  try {
    const detail = (await response.clone().json())?.detail;
    return detail === expected ? detail : undefined;
  } catch {
    return undefined;
  }
}

export async function cp<T = unknown>(
  path: string,
  init: RequestInit & { rawBody?: BodyInit } = {}
): Promise<T> {
  const { rawBody, ...rest } = init;
  const headers = new Headers(rest.headers);
  let body: BodyInit | undefined = rawBody;
  if (!rawBody && rest.body !== undefined) {
    body = rest.body as BodyInit;
  }
  if (body !== undefined && !(body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  // CSRF defense-in-depth (WP7): kuloko-api rejects state-changing calls
  // without this custom header; browsers can't forge it cross-site.
  headers.set("X-Kuloko-CSRF", "1");
  const response = await fetch(path, { ...rest, body, headers, cache: "no-store" });
  if (response.status === 401) {
    const recheck = await isCredentialRecheck401(path, response);
    if (recheck !== undefined) throw new ApiError(401, recheck);
    if (!holdPage) redirectToLogin();
    throw new ApiError(401, "not authenticated");
  }
  if (!response.ok) {
    let detail: unknown;
    try {
      detail = (await response.json())?.detail;
    } catch {
      detail = await response.text().catch(() => "");
    }
    throw new ApiError(response.status, detail);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

// WP-B3: the SAME wrapper discipline for non-JSON responses (the research
// brief is the server's own HTML document, rendered verbatim in-app).
export async function cpText(path: string, init: RequestInit = {}): Promise<string> {
  const headers = new Headers(init.headers);
  headers.set("X-Kuloko-CSRF", "1");
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  if (response.status === 401) {
    if (!holdPage) redirectToLogin();
    throw new ApiError(401, "not authenticated");
  }
  if (!response.ok) {
    let detail: unknown;
    try {
      detail = (await response.json())?.detail;
    } catch {
      detail = await response.text().catch(() => "");
    }
    throw new ApiError(response.status, detail);
  }
  return response.text();
}

export interface Clearance {
  rank: number;
  code: string;
  display_label: string;
}

export interface MeResponse {
  id: string;
  username: string;
  display_name: string | null;
  email: string | null;
  totp_enabled: boolean;
  must_change_password: boolean;
  permissions: string[];
  // WP1a-0: effective clearance = max rank across the user's groups.
  // WP-AC3a: display only now — the most sensitive level in `levels`.
  clearance: Clearance;
  // WP-AC3a (ε): the held SET of levels (rank-ordered). This decides access.
  levels: Clearance[];
  // WP-UX5 (UX5-γ): active human principals holding groups.manage. Present
  // ONLY for callers who hold that slug themselves — the API omits the field
  // for everyone else, so `undefined` means "not entitled to know", not zero.
  admin_count?: number;
}

export interface ClassificationRung {
  rank: number;
  code: string;
  display_label: string;
  description: string | null;
  // WP-AC3b (Q-26): the company hid this level. The server always sends it;
  // optional only so an older fixture reads as "visible". Every picker,
  // filter and chip list leaves a hidden level out (lib/levels.ts).
  hidden?: boolean;
}

// WP-AC3a (ε): levels are a held SET, not a ladder with a ceiling.
// `levels` = the codes the caller holds (rank-ordered); `default_code` = the
// most sensitive held code (the upload default). See lib/levels.ts.
export interface ClassificationsResponse {
  classifications: ClassificationRung[];
  levels: string[];
  default_code: string;
  can_downgrade: boolean;
}

// WP-C2 — the no-oracle compartment picker (C2-beta): the server returns
// ONLY what this actor may assign (their memberships, or all active for
// compartments.manage holders). The UI never filters this list further —
// and never learns names outside it.
export interface Compartment {
  id: string;
  key: string;
  label: string;
}

export const getMe = () => cp<MeResponse>("/api/auth/me");
export const postLogout = () => cp("/api/auth/logout", { method: "POST", body: "{}" });
export const getClassifications = () =>
  cp<ClassificationsResponse>("/api/classifications");
export const getCompartments = () =>
  cp<{ compartments: Compartment[] }>("/api/compartments");

// WP-C3 — the compartment management surface. Every call is server-enforced
// by compartments.manage (403 otherwise); the UI gating is convenience only.
// WP-C6 (C6-alpha) adds the lifecycle STATE alongside active/document_count.
export interface ManagedCompartment extends Compartment {
  active: boolean;
  // WP-AC4b: a label is open (its name shown to every labeller) or
  // need-to-know (holders and label managers only). Optional: older API.
  visibility?: LabelVisibility;
  state: "active" | "dormant" | "retired";
  retired_at: string | null;
  created_at: string;
  document_count: number;
  groups: Array<{
    id: string;
    name: string;
    // CMP-07: when and by whom each grant was made (optional: older API).
    granted_at?: string | null;
    granted_by_username?: string | null;
    granted_by_display_name?: string | null;
  }>;
  // CMP-07: who created / retired it (optional: older API).
  created_by_username?: string | null;
  created_by_display_name?: string | null;
  retired_by_username?: string | null;
  retired_by_display_name?: string | null;
}

// CMP-03 / CMP-10: the principals a group's grant reaches — names only.
// `everyone` marks the all-accounts group, which the server never expands.
export interface GroupReach {
  id: string;
  name: string;
  everyone: boolean;
  users: Array<{ id: string; username: string; display_name: string | null }>;
  agents: Array<{ id: string; name: string }>;
}

// WP-W1 — workflow definition authoring (agent.create-gated server-side;
// owner-scoped: the list is the caller's own definitions). No execution:
// deployWorkflow exists so the stub is honest — the server answers 501.
export interface WorkflowSummary {
  id: string;
  name: string;
  status: string;
  classification: Clearance;
  node_count: number;
  created_at: string;
  updated_at: string;
  description?: string | null; // WFL-18
}

export interface WorkflowRecord extends Omit<WorkflowSummary, "node_count"> {
  definition: { nodes: unknown[]; edges: unknown[] };
}

export const listWorkflows = () =>
  cp<{ workflows: WorkflowSummary[] }>("/api/workflows");
export const getWorkflow = (id: string) =>
  cp<{ workflow: WorkflowRecord }>(`/api/workflows/${id}`);
export const createWorkflow = (body: {
  name: string; classification_code?: string | null; definition: unknown;
  description?: string | null;
}) => cp<{ id: string; status: string }>("/api/workflows", {
  method: "POST", body: JSON.stringify(body)
});
export const updateWorkflow = (id: string, body: {
  name: string; classification_code?: string | null; definition: unknown;
  description?: string | null;
}) => cp(`/api/workflows/${id}`, { method: "PUT", body: JSON.stringify(body) });
export const deleteWorkflow = (id: string) =>
  cp(`/api/workflows/${id}`, { method: "DELETE" });
// WFL-11: delete is soft; the owner's Recently deleted list, restore, and the
// saved versions of a workflow. All owner-scoped server-side (404 otherwise).
export interface WorkflowVersionSummary {
  version: number;
  name: string;
  node_count: number;
  classification: Clearance;
  created_at: string;
}
export const listDeletedWorkflows = () =>
  cp<{ workflows: Array<WorkflowSummary & { deleted_at: string }> }>("/api/workflows/deleted");
export const restoreWorkflow = (id: string) =>
  cp(`/api/workflows/${id}/restore`, { method: "POST" });
export const listWorkflowVersions = (id: string) =>
  cp<{ versions: WorkflowVersionSummary[] }>(`/api/workflows/${id}/versions`);
export const getWorkflowVersion = (id: string, version: number) =>
  cp<{ version: WorkflowVersionSummary & {
    description: string | null; definition: { nodes: unknown[]; edges: unknown[] };
  } }>(`/api/workflows/${id}/versions/${version}`);

export const getManagedCompartments = () =>
  cp<{ compartments: ManagedCompartment[] }>("/api/compartments/manage");
export const getCompartmentGroupCandidates = () =>
  cp<{ groups: Array<{ id: string; name: string }> }>(
    "/api/compartments/group-candidates");
// WP-AC4b: label kinds. Visibility decides who sees and may assign the
// label's NAME; both kinds gate documents identically.
export type LabelVisibility = "open" | "need_to_know";
export const createCompartment = (
  key: string, label: string, visibility: LabelVisibility = "need_to_know"
) =>
  cp<{ id: string }>("/api/compartments", {
    method: "POST",
    body: JSON.stringify({ key, label, visibility })
  });
export const setCompartmentVisibility = (id: string, visibility: LabelVisibility) =>
  cp<{ status: "ok" | "unchanged"; visibility: LabelVisibility }>(
    `/api/compartments/${id}/visibility`,
    { method: "PUT", body: JSON.stringify({ visibility }) });

// WP-AC4b: a role's default labels (role_upload_profiles). The role-side
// read/write is groups.manage; the uploader's read (GET /api/upload-profiles,
// source.upload) names only labels the caller may assign.
export interface UploadProfileLabel { id: string; key: string; label: string; visibility?: LabelVisibility }
export interface UploadProfile { group_id: string; name: string; default_labels: UploadProfileLabel[] }
export const getGroupUploadProfile = (groupId: string) =>
  cp<{ group_id: string; default_labels: UploadProfileLabel[] }>(
    `/api/groups/${groupId}/upload-profile`);
export const putGroupUploadProfile = (groupId: string, defaultLabelIds: string[]) =>
  cp<{ status: string; default_label_ids: string[] }>(
    `/api/groups/${groupId}/upload-profile`,
    { method: "PUT", body: JSON.stringify({ default_label_ids: defaultLabelIds }) });
export const getUploadProfiles = () =>
  cp<{ profiles: UploadProfile[] }>("/api/upload-profiles");
export const relabelCompartment = (id: string, label: string) =>
  cp(`/api/compartments/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ label })
  });
export const deactivateCompartment = (id: string) =>
  cp(`/api/compartments/${id}/deactivate`, { method: "POST", body: "{}" });
export const grantCompartmentGroup = (id: string, groupId: string) =>
  cp(`/api/compartments/${id}/groups/${groupId}`, { method: "PUT", body: "{}" });
export const revokeCompartmentGroup = (id: string, groupId: string) =>
  cp(`/api/compartments/${id}/groups/${groupId}`, { method: "DELETE" });
export const getCompartmentReach = (id: string, candidateGroupId?: string) =>
  cp<{ groups: GroupReach[]; candidate: GroupReach | null }>(
    `/api/compartments/${id}/reach` +
      (candidateGroupId ? `?group_id=${encodeURIComponent(candidateGroupId)}` : ""));

// WP-C6 (C6-beta/gamma) — reactivate (reversible dormancy), contents
// (coverage is automatic for a manager; CLEARANCE still splits visible vs
// hidden_count), bulk retag/release, and retire (refuses non-empty).
export interface ReactivatePreview {
  active: boolean;
  confirm_required?: boolean;
  status?: string;
  groups_regaining_access: Array<{ id: string; name: string }>;
}
export const reactivateCompartment = (id: string, confirm: boolean) =>
  cp<ReactivatePreview>(`/api/compartments/${id}/reactivate`, {
    method: "POST", body: JSON.stringify({ confirm })
  });
export interface CompartmentDocument {
  name: string;
  // CMP-01: the tag outlived a purge; retire clears it, retag skips it.
  // Optional so an older API reads as "not purged".
  purged?: boolean;
  classification: { code: string; rank: number; display_label: string };
}
export const getCompartmentDocuments = (id: string) =>
  cp<{ compartment: Compartment & { active: boolean };
       documents: CompartmentDocument[]; hidden_count: number;
       live_count?: number }>(
    `/api/compartments/${id}/documents`
  );
export const retagCompartmentDocuments = (
  id: string, targetCompartmentId: string | null,
  // CMP-08: omit to move every visible document (the original behaviour).
  documentNames?: string[]
) => cp<{ retagged: string[]; skipped_above_clearance: number;
          skipped_purged?: number;
          target: Compartment | null }>(`/api/compartments/${id}/retag`, {
  method: "POST",
  body: JSON.stringify(documentNames
    ? { target_compartment_id: targetCompartmentId, document_names: documentNames }
    : { target_compartment_id: targetCompartmentId })
});
export const retireCompartment = (id: string) =>
  cp<{ status: string; active: boolean; retired: boolean }>(
    `/api/compartments/${id}/retire`, { method: "POST" }
  );

// WP-C6 (C6-delta/epsilon) — per-document legal hold + §3a.2 provenance.
// documents.legalhold-gated; orthogonal to compartments.manage and to
// clearance (the same "managing != membership" precedent).
export interface HoldInfo { reason: string; applied_by: string | null; applied_at: string }
export interface HoldEvent { event: "applied" | "released"; reason: string;
  actor: string | null; occurred_at: string }
export const getDocumentHold = (name: string) =>
  cp<{ document_name: string; held: boolean; hold: HoldInfo | null;
       history: HoldEvent[] }>(`/api/documents/${encodeURIComponent(name)}/hold`);
export const applyDocumentHold = (name: string, reason: string) =>
  cp<{ document_name: string; held: boolean; applied_at: string }>(
    `/api/documents/${encodeURIComponent(name)}/hold`,
    { method: "POST", body: JSON.stringify({ reason }) }
  );
export const releaseDocumentHold = (name: string, reason?: string) =>
  cp<{ document_name: string; held: boolean; released_at: string }>(
    `/api/documents/${encodeURIComponent(name)}/hold/release`,
    { method: "POST", body: JSON.stringify({ reason: reason ?? null }) }
  );
// WP-AC2 (δ): GET /api/prep/register-lookup?filename=X — the documents THIS
// caller can see whose display name is X (case-insensitive). Hidden and
// above-clearance documents are simply absent, so "none you can see" and
// "none at all" are the same empty list (D4). `document` is the identity.
export interface RegisterLookupMatch {
  document: string;
  display_name: string;
  level: { rank: number; code: string; label: string };
  added_at: string | null;
  added_by: string | null;
}
export const registerLookupPath = (filename: string) =>
  `/api/prep/register-lookup?filename=${encodeURIComponent(filename)}`;
export const getDocumentProvenance = (name: string) =>
  cp<{ document_name: string; sha256: string; uploaded_at: string;
       classification_at_upload: string; purged: boolean;
       purged_at: string | null; retained_under: string | null }>(
    `/api/documents/${encodeURIComponent(name)}/provenance`
  );

// ── WP-UX6: the appliance dashboard ─────────────────────────────────────────
// TWO calls, deliberately, because the numbers have two different owners.
//
// The corpus figures come from the REGISTER (`/api/documents`), not from a
// dashboard-specific query, because the register's `total`, `vector_total` and
// `freshness_counts` are computed after the clearance guard AND the WP-C2.1
// compartment guard. Asking a second endpoint for a document count would mean
// re-implementing two security guards in a second place, and a raw count would
// report the whole corpus to a caller entitled to part of it.
//
// `limit=1` because only the aggregates are wanted: all three are computed
// server-side BEFORE the page slice, so one row costs nothing and carries them.
export interface RegisterTotals {
  total: number;
  vector_total: number;
  freshness_counts: { red: number; amber: number; green: number };
  clearance: { code: string; rank: number };
  // WP-AC3a (ε): the caller's held set, beside the display `clearance`.
  levels?: { code: string; rank: number; display_label: string }[];
}
export const getRegisterTotals = () =>
  cp<RegisterTotals>("/api/documents?limit=1");

// Every field here is OPTIONAL and that is the contract: the API omits a
// section the caller holds no slug for. Absent means "not entitled to know",
// never zero — so the UI must render nothing rather than a 0.
export interface DashboardSummary {
  window_days: number;
  // SYS-25: runs 0 arrives without latency figures ("no queries", not "0 ms").
  queries?: { runs: number; p50_ms?: number; p95_ms?: number };
  authz_denied?: number;
  agents?: { active: number; runs: number; by_status: Record<string, number> };
  access?: { active_users: number; groups: number; active_compartments: number };
}
export const getDashboardSummary = () =>
  cp<DashboardSummary>("/api/dashboard/summary");
