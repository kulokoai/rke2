/**
 * WP-AC5b (Q-20) — the appliance's own notices (GET /api/notices) in the
 * existing bell, beside the in-page ones (store.ts).
 *
 * The server chose each notice's body: a member's names the case, a
 * custodian's carries only the handle (AC0 §4 row 11). This module words
 * the body (casesClient.noticeText) and adds nothing to it.
 *
 * Unread server notices are posted into the store once each; opening the
 * bell marks those read on the appliance too, so they do not come back on
 * the next poll or on another device.
 */

import { listNotices, markNoticeRead, noticeText } from "@/lib/api/casesClient";
import { notify } from "./store";

export const SERVER_NOTICE_POLL_MS = 60_000;
const PREFIX = "srv-";

const posted = new Set<string>();
const readSent = new Set<string>();

/** Fetch unread notices and post the new ones. Quiet on failure. */
export async function pullServerNotices(): Promise<number> {
  let added = 0;
  try {
    const { notices } = await listNotices();
    for (const n of [...notices].reverse()) {
      if (n.read || posted.has(n.id)) continue;
      posted.add(n.id);
      const text = noticeText(n);
      notify({
        id: `${PREFIX}${n.id}`,
        source: "case",
        tone: n.kind === "case.emergency_added" || n.kind === "case.no_owner" || n.kind === "case.custodian_granted"
          ? "warning"
          : "info",
        title: text.title,
        detail: text.detail,
        href: text.href
      });
      added += 1;
    }
  } catch {
    // The bell keeps working on in-page notices alone.
  }
  return added;
}

/** Mark every posted server notice read on the appliance. */
export async function markServerNoticesRead(): Promise<void> {
  const ids = [...posted].filter((id) => !readSent.has(id));
  for (const id of ids) readSent.add(id);
  await Promise.all(ids.map((id) => markNoticeRead(id).catch(() => undefined)));
}

export function isServerNoticeId(id: string): boolean {
  return id.startsWith(PREFIX);
}

/** Test seam. */
export function resetServerNoticesForTest(): void {
  posted.clear();
  readSent.clear();
}
