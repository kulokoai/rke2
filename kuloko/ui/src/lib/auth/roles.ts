export type AppRole = "admin" | "superuser" | "user";

/**
 * USR-12: who is an "Administrator". The SAME definition the backend's
 * administrator floor counts (admin_floor.py ADMIN_SLUG = groups.manage) —
 * not users.manage, and not membership of a group called "Administrators".
 * Someone holding groups.manage can grant themselves anything, so labelling
 * them "Member" (as the users.manage-based label did) contradicted the floor's
 * own count. One predicate, used by every role label.
 */
export const ADMIN_CAPABILITY = "groups.manage";

export function roleLabel(hasPerm: (slug: string) => boolean): "Administrator" | "Member" {
  return hasPerm(ADMIN_CAPABILITY) ? "Administrator" : "Member";
}

export function isPromptManagerRole(role: AppRole | string | null | undefined) {
  return role === "admin" || role === "superuser";
}
