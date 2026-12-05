import type { DashboardPayload } from "@/types/dashboard";
import type { QuerySource } from "@/lib/types/query";

const DASHBOARD_STORAGE_PREFIX = "kuloko.dashboard.";

function getKey(id: string) {
  return `${DASHBOARD_STORAGE_PREFIX}${id}`;
}

// WFL-02 / WFL-03 / WFL-12: what the CLIENT knows about the answer that
// produced a dashboard — never read from the model's JSON, which could claim
// anything. Stored under the same prefix as the payload so any sweep of
// `kuloko.dashboard.*` takes both.
export interface DashboardProvenance {
  question?: string;
  generatedAt?: string;
  model?: string;
  conversationId?: string;
  // undefined = not recorded (an older message); [] = the answer used none.
  sources?: QuerySource[];
}

function getProvenanceKey(id: string) {
  return `${getKey(id)}.provenance`;
}

export function saveDashboardPayload(payload: DashboardPayload, provenance?: DashboardProvenance) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(getKey(payload.id), JSON.stringify(payload));
  // A payload saved without provenance must not wear an earlier answer's.
  if (provenance) {
    window.sessionStorage.setItem(getProvenanceKey(payload.id), JSON.stringify(provenance));
  } else {
    window.sessionStorage.removeItem(getProvenanceKey(payload.id));
  }
}

export function loadDashboardPayload(id: string): DashboardPayload | null {
  if (typeof window === "undefined") return null;

  const stored = window.sessionStorage.getItem(getKey(id));
  if (!stored) return null;

  try {
    return JSON.parse(stored) as DashboardPayload;
  } catch {
    window.sessionStorage.removeItem(getKey(id));
    return null;
  }
}

export function loadDashboardProvenance(id: string): DashboardProvenance | null {
  if (typeof window === "undefined") return null;
  const stored = window.sessionStorage.getItem(getProvenanceKey(id));
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as DashboardProvenance;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
