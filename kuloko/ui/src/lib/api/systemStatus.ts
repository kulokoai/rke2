/**
 * UI gap audit (SYS area) — the appliance-status calls: service health badges
 * (SYS-04), the API version for About (SYS-29) and Ollama's installed tags
 * for the Models screen (SYS-12). Kept out of controlPlane.ts so the shared
 * client file stays as it was.
 */

import { cp } from "@/lib/api/controlPlane";

/** The admin-bank slugs that may see service health — mirrors
 *  backend routers/dashboard.py ADMIN_SLUGS. The server is the authority;
 *  this only avoids asking (and logging a denial) for callers who can't. */
export const HEALTH_SLUGS = [
  "audit.view",
  "users.manage",
  "groups.manage",
  "compartments.manage",
  "models.manage",
  "policies.manage"
] as const;

export type ServiceHealth = {
  services: Record<string, boolean>;
  probe_timeout_seconds: number;
  /** WP-AC5a/b (Q-5): appliance set-up items that need an administrator,
   *  e.g. "No custodian assigned". Absent when there are none. */
  attention?: Array<{ key: string; label: string }>;
};

export const getServiceHealth = () => cp<ServiceHealth>("/api/dashboard/health");

export type ApplianceAbout = {
  api_version: string;
  /** UI-08: absent from appliances built before it was added. */
  api_level?: number;
  build?: { id: string | null; date: string | null };
  support_contact: string | null;
};

export const getApplianceAbout = () => cp<ApplianceAbout>("/api/dashboard/about");

export type InstalledModels = { available: boolean; tags: string[] };

export const getInstalledModels = () => cp<InstalledModels>("/api/admin/models/installed");

/**
 * One plain sentence per service: what it does, and what red means for the
 * person looking at it. Names the reader would recognise, not container names.
 */
export const SERVICE_COPY: Record<string, { name: string; ifDown: string }> = {
  ollama: {
    name: "Language models",
    ifDown: "Answers will fail. Restart the appliance or contact support."
  },
  qdrant: {
    name: "Search index",
    ifDown: "Questions can't find documents. Restart the appliance or contact support."
  },
  node_red: {
    name: "Answer pipeline",
    ifDown: "Questions and uploads will fail. Restart the appliance or contact support."
  },
  docling: {
    name: "Document reader",
    ifDown: "New uploads can't be read. Existing documents still answer questions."
  },
  pre_ingest: {
    name: "Upload checks",
    ifDown: "New uploads will fail. Existing documents still answer questions."
  },
  reranker: {
    name: "Answer re-ranking",
    ifDown: "Answers still work but may be less relevant."
  },
  postgres: {
    name: "Accounts database",
    ifDown: "Sign-in and every screen will fail. Contact support."
  },
  redis: {
    name: "Sessions",
    ifDown: "Sign-in will fail. Contact support."
  }
};
