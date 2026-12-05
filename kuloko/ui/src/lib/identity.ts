/** UB-1 — one identity format everywhere identity or clearance is shown.
 *
 * Two users sharing a surname made surname-only displays genuinely
 * dangerous on clearance screens (an admin nearly acted on the wrong
 * account). Every identity render goes through this helper so the full
 * name AND the unambiguous username always appear together.
 *
 * Display only: clearance/permission enforcement is server-side; this
 * changes what operators SEE, never what the server allows.
 */
export function formatIdentity(
  displayName?: string | null,
  username?: string | null
): string {
  const u = (username ?? "").trim();
  const d = (displayName ?? "").trim();
  if (d && u && d !== u) return `${d} (${u})`;
  return d || u || "—";
}
