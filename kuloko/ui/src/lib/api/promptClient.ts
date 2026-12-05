// WP2a — prompt library client (kuloko-api /api/prompts; server enforces
// scope slugs + classification via the single access predicate; this client
// is convenience only).

import { cp } from "@/lib/api/controlPlane";

export type PromptScope = "personal" | "org" | "system";
export type PromptListScope = "all" | "system" | "org" | "mine";

export type PromptClassification = {
  code: string;
  rank: number;
  display_label: string;
};

export type PromptVariableDef = {
  name: string;
  type?: "text" | "select" | "date";
  required?: boolean;
  options?: string[];
};

export type PromptTemplateRecord = {
  id: string;
  name: string;
  description: string | null;
  body: string;
  scope: PromptScope;
  classification: PromptClassification;
  category: string | null;
  tags: string[];
  packLabel: string | null;
  variables: PromptVariableDef[];
  tokenKeys: string[];
  createdById: string | null;
  createdByLabel: string;
  createdAt: string;
  updatedAt: string;
  usedCount: number;
  lastUsedAt: string | null;
  versionCount: number;
  isEditable?: boolean;
  // PRM-06: set when archived (only in the Archived listing).
  archivedAt?: string | null;
};

export type PromptListResponse = {
  prompts: PromptTemplateRecord[];
  ceiling: PromptClassification;
  can: {
    use: boolean;
    create_personal: boolean;
    create_org: boolean;
    create_system: boolean;
  };
};

// All requests go through cp() — the app's ONE request wrapper (WP7 CSRF
// header on every call, 401 -> login redirect, ApiError shaping). The
// original WP2a client bypassed the wrapper and omitted X-Kuloko-CSRF, so
// every browser write got 403 "missing CSRF header" (found by hand
// 2026-07-12). The suite's raw-fetch pin now polices this class.

export async function listPrompts(input?: {
  scope?: PromptListScope;
  search?: string;
  category?: string;
  // PRM-06: archived prompts the caller could restore, instead of live ones.
  archived?: boolean;
}) {
  const params = new URLSearchParams();
  if (input?.scope) params.set("scope", input.scope);
  if (input?.search) params.set("search", input.search);
  if (input?.category) params.set("category", input.category);
  if (input?.archived) params.set("archived", "true");
  const query = params.toString() ? `?${params.toString()}` : "";
  return cp<PromptListResponse>(`/api/prompts${query}`);
}

export async function getPromptById(id: string) {
  return cp<PromptTemplateRecord>(`/api/prompts/${id}`);
}

export async function createPromptTemplate(input: {
  name: string;
  body: string;
  scope: PromptScope;
  description?: string | null;
  classification?: string | null;
  category?: string | null;
  tags?: string[];
  pack_label?: string | null;
  variables?: PromptVariableDef[];
}) {
  return cp<PromptTemplateRecord>("/api/prompts", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export async function updatePromptTemplate(
  id: string,
  input: Partial<{
    name: string;
    description: string | null;
    body: string;
    classification: string;
    category: string | null;
    tags: string[];
    pack_label: string | null;
    variables: PromptVariableDef[];
  }>
) {
  return cp<PromptTemplateRecord>(`/api/prompts/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

// WP2c (P5): bookkeeping when a prompt is applied into the composer —
// used_count/last_used_at only. Grants nothing; the composed query still
// goes through the gated /api/query like any other (P3).
// (Named to dodge the react-hooks lint pattern — this is a plain API call.)
export async function recordPromptUse(id: string) {
  return cp<PromptTemplateRecord>(`/api/prompts/${id}/use`, { method: "POST" });
}

// PRM-06: DELETE archives — the prompt and its version history are kept and
// can be restored by anyone who could edit it.
export async function deletePromptTemplate(id: string) {
  return cp<{ ok: true; archived?: boolean }>(`/api/prompts/${id}`, { method: "DELETE" });
}

export async function restorePromptTemplate(id: string) {
  return cp<PromptTemplateRecord>(`/api/prompts/${id}/restore`, { method: "POST" });
}

export type PromptImportError = {
  index: number;
  name: string | null;
  error: string;
};

export type PromptImportItem = {
  index: number;
  name: string | null;
  result: "created" | "replaced" | "skipped" | "failed";
  error?: string;
};

export type PromptImportSummary = {
  created: number;
  updated: number;
  skipped: number;
  errors: PromptImportError[];
  // PRM-03: per-item outcome; absent from an older API.
  items?: PromptImportItem[];
};

export async function importPromptTemplates(input: {
  prompts: unknown[];
  overwrite?: boolean;
}) {
  return cp<PromptImportSummary>("/api/prompts/import", {
    method: "POST",
    body: JSON.stringify({
      prompts: input.prompts,
      // PRM-03: replacing same-named prompts is opt-in, never the default.
      overwrite: input.overwrite === true
    })
  });
}
