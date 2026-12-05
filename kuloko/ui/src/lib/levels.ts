// WP-AC3a (ε, Q-25): the level pickers' rule, in one place.
//
// Levels are a held SET, not a ladder with a ceiling. A picker offers a level
// only if the caller holds it; a held level that is not the most sensitive
// held one (`default_code`) also needs classification.downgrade. This is
// honesty in the UI, never the gate — the server enforces the same rule.
import type { ClassificationRung, ClassificationsResponse } from "@/lib/api/controlPlane";

export type LevelPick = {
  /** Not in the caller's held set ("above your clearance" in today's words). */
  notHeld: boolean;
  /** Held, but below the most sensitive held level without the downgrade slug. */
  needsDowngrade: boolean;
};

export function holdsLevel(
  ladder: Pick<ClassificationsResponse, "levels"> | null | undefined,
  code: string
): boolean {
  return !!ladder && ladder.levels.includes(code);
}

/** Upload / prompt / replace-level select: held, plus the downgrade rule. */
export function levelPick(
  ladder: ClassificationsResponse | null | undefined,
  rung: Pick<ClassificationRung, "code">
): LevelPick {
  const notHeld = !holdsLevel(ladder, rung.code);
  const needsDowngrade =
    !notHeld && rung.code !== ladder?.default_code && !ladder?.can_downgrade;
  return { notHeld, needsDowngrade };
}


/**
 * WP-AC3b (Q-26): the levels a picker, filter or chip list may show. A level
 * the company has hidden leaves every one of them; the only place a hidden
 * level is still drawn is the rename panel on the role screen, so it can be
 * unhidden. Rank order is the server's and is kept.
 */
export function visibleLevels<T extends { hidden?: boolean }>(rungs: readonly T[] | null | undefined): T[] {
  return (rungs ?? []).filter((r) => !r.hidden);
}
