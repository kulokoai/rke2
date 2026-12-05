"use client";

/**
 * WP-F0D — evidence images, loaded the one way that works everywhere.
 *
 * `<img src="/api/…">` never reaches the appliance in the desktop app: only
 * fetch() goes through the Rust chokepoint (windows-client shell/apiFetch.ts),
 * so a plain image load hits the app's own origin and fails. Every evidence
 * image is therefore FETCHED (same request, same gate, same audit row as in
 * the browser) and shown from a `blob:` URL, which both CSPs allow.
 *
 * One entry per URL, shared by every component showing it: a thumbnail and
 * the viewer it opens are one request, not two. When the last user lets go, a
 * load still in flight is aborted at once; a loaded image is kept for
 * KEEP_AFTER_RELEASE_MS, then revoked (WP-S2: switching result tabs, or
 * opening and closing the viewer, must not download the photo again — each
 * download is another audited view). `revokeAllApplianceMedia()` drops
 * everything at once on sign-out.
 *
 * A refused, missing, non-image or oversized response yields `null` — the
 * caller shows no image, never a broken one. "Not permitted" and "does not
 * exist" look the same (D4).
 */

import { useEffect, useState } from "react";

/** Full-size photos come through here too; this is a memory cap, not a policy. */
export const DEFAULT_MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/** How long a loaded image outlives its last user (see above). */
export const KEEP_AFTER_RELEASE_MS = 60_000;

type Entry = {
  refs: number;
  controller: AbortController;
  objectUrl: string | null;
  promise: Promise<string | null>;
  /** Set while kept after its last release. */
  dropTimer?: ReturnType<typeof setTimeout>;
};

const entries = new Map<string, Entry>();
const revokeListeners = new Set<() => void>();

async function loadImage(url: string, signal: AbortSignal, maxBytes: number): Promise<Blob | null> {
  // Plain fetch, not cp(): a refused thumbnail shows nothing; it must not
  // send the whole screen to sign-in.
  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  const declaredLength = Number(res.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    void res.body?.cancel().catch(() => {});
    return null;
  }
  const declaredType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > maxBytes) return null;
  // An appliance without the WP-V3a inline route serves a photo as a plain
  // download (application/octet-stream). Show it only if the bytes really are
  // PNG or JPEG: the same magic-byte check the inline route makes server-side.
  // Any other declared type (text/html…) is refused, whatever the bytes.
  const type = declaredType.startsWith("image/")
    ? declaredType
    : declaredType === "" || declaredType === "application/octet-stream"
      ? sniffPhotoType(bytes)
      : null;
  return type ? new Blob([bytes], { type }) : null;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

function sniffPhotoType(bytes: Uint8Array): string | null {
  const starts = (magic: number[]) => magic.every((byte, i) => bytes[i] === byte);
  if (starts(PNG_MAGIC)) return "image/png";
  if (starts(JPEG_MAGIC)) return "image/jpeg";
  return null;
}

function acquire(url: string, maxBytes: number): Entry {
  const existing = entries.get(url);
  if (existing) {
    if (existing.dropTimer !== undefined) {
      clearTimeout(existing.dropTimer);
      existing.dropTimer = undefined;
    }
    existing.refs += 1;
    return existing;
  }
  const controller = new AbortController();
  const entry: Entry = { refs: 1, controller, objectUrl: null, promise: Promise.resolve(null) };
  entry.promise = loadImage(url, controller.signal, maxBytes)
    .then((blob) => {
      // Released (or swept on sign-out) while in flight: make nothing.
      if (!blob || entries.get(url) !== entry) return null;
      entry.objectUrl = URL.createObjectURL(blob);
      return entry.objectUrl;
    })
    .catch(() => null);
  entries.set(url, entry);
  return entry;
}

function drop(url: string, entry: Entry) {
  if (entry.dropTimer !== undefined) clearTimeout(entry.dropTimer);
  entry.dropTimer = undefined;
  if (entries.get(url) === entry) entries.delete(url);
  entry.controller.abort();
  if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
  entry.objectUrl = null;
}

function release(url: string, entry: Entry) {
  entry.refs -= 1;
  if (entry.refs > 0) return;
  // Not loaded (still in flight, or refused): nothing worth keeping.
  if (!entry.objectUrl) {
    drop(url, entry);
    return;
  }
  entry.dropTimer = setTimeout(() => {
    if (entry.refs === 0) drop(url, entry);
  }, KEEP_AFTER_RELEASE_MS);
}

/** Sign-out: abort every load and revoke every evidence blob URL now. */
export function revokeAllApplianceMedia() {
  for (const entry of entries.values()) {
    if (entry.dropTimer !== undefined) clearTimeout(entry.dropTimer);
    entry.controller.abort();
    if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
    entry.objectUrl = null;
  }
  entries.clear();
  for (const listener of revokeListeners) listener();
}

/** How many evidence images are held right now (tests and diagnostics). */
export function liveApplianceMediaCount(): number {
  return entries.size;
}

/**
 * The `blob:` URL for an appliance image, or `null` while loading, when
 * refused, or when `url` is null.
 */
export function useApplianceImage(
  url: string | null,
  maxBytes: number = DEFAULT_MAX_IMAGE_BYTES
): string | null {
  const [loaded, setLoaded] = useState<{ url: string; blobUrl: string | null } | null>(null);

  useEffect(() => {
    if (!url) return;
    let live = true;
    const entry = acquire(url, maxBytes);
    void entry.promise.then((blobUrl) => {
      if (live) setLoaded({ url, blobUrl });
    });
    const onRevoke = () => {
      if (live) setLoaded({ url, blobUrl: null });
    };
    revokeListeners.add(onRevoke);
    return () => {
      live = false;
      revokeListeners.delete(onRevoke);
      release(url, entry);
    };
  }, [url, maxBytes]);

  return loaded && loaded.url === url ? loaded.blobUrl : null;
}
