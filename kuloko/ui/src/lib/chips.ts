/** Phase 1b — shared display mapping from classification rank to the
 * wireframe chip ladder. Display only; enforcement is server-side. */
export function clearanceChipClass(rank: number | null | undefined): string {
  switch (rank ?? 0) {
    case 3: return "k-chip k-chip-red";
    case 2: return "k-chip k-chip-gold";
    case 1: return "k-chip k-chip-blue";
    default: return "k-chip k-chip-slate";
  }
}
