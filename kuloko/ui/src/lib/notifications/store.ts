/**
 * The notification area's store — one place that long-running work reports
 * to, so a user can leave a screen and still learn how the thing they started
 * there ended: uploads, workstation preparation (Kuloko Prep), agent runs,
 * and alerts that are not tied to a screen.
 *
 * IN MEMORY ONLY, for the life of the page. Nothing here is written to
 * localStorage, sessionStorage, IndexedDB or a cookie, and sign-out (a full
 * page load of /login) discards all of it. Notifications name documents and
 * agents the user chose on screen; they would otherwise outlive the session
 * in the browser profile.
 *
 * WHAT A NOTIFICATION MAY SAY — the same rules as the screen it came from,
 * and never more (WP-UX2 §3-δ):
 *   * never a compartment name, label or cue — an inherited compartment the
 *     actor cannot see gets no feedback anywhere (δ-1), and a notification is
 *     not a side door around that;
 *   * refusals carry the appliance's reason verbatim or a generic sentence,
 *     never a sharper one than the screen shows (δ-4);
 *   * "No extractable text" is a warning, never "failed" (δ-6).
 * Callers pass only what the user already sees on the screen that started
 * the work.
 */

import { useSyncExternalStore } from "react";

export type NotificationTone = "progress" | "info" | "success" | "warning" | "error";
export type NotificationSource = "upload" | "prep" | "agent" | "system" | "case";

export interface AppNotification {
  id: string;
  source: NotificationSource;
  tone: NotificationTone;
  title: string;
  detail?: string;
  /** Determinate progress. Omit for work with no known total. */
  progress?: { done: number; total: number };
  /** Where the work lives, for "Open". An in-app path, never a URL. */
  href?: string;
  createdAt: number;
  updatedAt: number;
  read: boolean;
}

export type NotificationInput = Pick<AppNotification, "source" | "tone" | "title"> &
  Partial<Pick<AppNotification, "detail" | "progress" | "href">> & { id?: string };

/** Oldest finished entries drop off past this; in-progress ones never do. */
export const MAX_NOTIFICATIONS = 50;

let items: AppNotification[] = [];
const listeners = new Set<() => void>();
let seq = 0;

function emit() {
  for (const l of listeners) l();
}

function trim(list: AppNotification[]): AppNotification[] {
  if (list.length <= MAX_NOTIFICATIONS) return list;
  const out = [...list];
  for (let i = out.length - 1; i >= 0 && out.length > MAX_NOTIFICATIONS; i--) {
    if (out[i].tone !== "progress") out.splice(i, 1);
  }
  return out;
}

function safeHref(href: string | undefined): string | undefined {
  // In-app paths only. A notification is never a way off the appliance.
  return href && href.startsWith("/") && !href.startsWith("//") ? href : undefined;
}

/**
 * Post a notification, or replace one in place when `id` is given and exists
 * (a batch updating its own entry rather than stacking a new one per step).
 * Returns the id.
 */
export function notify(input: NotificationInput): string {
  const now = Date.now();
  const id = input.id ?? `n${++seq}-${now}`;
  const existing = items.find((n) => n.id === id);
  if (existing) {
    updateNotification(id, input);
    return id;
  }
  const entry: AppNotification = {
    id,
    source: input.source,
    tone: input.tone,
    title: input.title,
    detail: input.detail,
    progress: input.progress,
    href: safeHref(input.href),
    createdAt: now,
    updatedAt: now,
    read: false,
  };
  items = trim([entry, ...items]);
  emit();
  return id;
}

/**
 * Change an existing notification. Reaching an outcome (leaving `progress`)
 * marks it unread again — that is the moment the user needs to look.
 */
export function updateNotification(
  id: string,
  patch: Partial<Omit<AppNotification, "id" | "createdAt" | "updatedAt" | "read">>,
): void {
  let changed = false;
  items = items.map((n) => {
    if (n.id !== id) return n;
    changed = true;
    const tone = patch.tone ?? n.tone;
    const concluded = n.tone === "progress" && tone !== "progress";
    return {
      ...n,
      ...patch,
      href: "href" in patch ? safeHref(patch.href) : n.href,
      tone,
      updatedAt: Date.now(),
      read: concluded ? false : n.read,
    };
  });
  if (changed) emit();
}

export function dismissNotification(id: string): void {
  const next = items.filter((n) => n.id !== id);
  if (next.length !== items.length) {
    items = next;
    emit();
  }
}

/** Clears everything that has finished; work still in progress stays. */
export function clearNotifications(): void {
  items = items.filter((n) => n.tone === "progress");
  emit();
}

export function markAllRead(): void {
  if (items.every((n) => n.read)) return;
  items = items.map((n) => (n.read ? n : { ...n, read: true }));
  emit();
}

export function getNotifications(): AppNotification[] {
  return items;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useNotifications(): AppNotification[] {
  return useSyncExternalStore(subscribe, getNotifications, getNotifications);
}

/** Test seam: start from empty. */
export function resetNotificationsForTest(): void {
  items = [];
  seq = 0;
  emit();
}
