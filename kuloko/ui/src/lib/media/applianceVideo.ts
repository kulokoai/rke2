"use client";

/**
 * A video shown in place, at the moment a search found (Tery, 2026-11-02).
 *
 * Loaded the way evidence images are (lib/media/applianceImage.ts): FETCHED
 * through the appliance's own gate - in the desktop app only fetch() reaches
 * the appliance - and played from a `blob:` URL. One request, one audited
 * `document.download` row (marked inline), the same refusals as a download.
 *
 * Only when someone opens the viewer: a result list never fetches a video.
 * A refused, missing, non-video or too-large response is `unavailable`, and
 * "not permitted" looks the same as "does not exist" (D4).
 */

import { useEffect, useState } from "react";

import { documentInlineUrl } from "@/lib/api/documentsClient";

/** Memory cap for playing in place; a bigger video is downloaded instead. */
export const MAX_INLINE_VIDEO_BYTES = 512 * 1024 * 1024;

export type ApplianceVideo =
  | { state: "loading" }
  | { state: "ready"; url: string }
  | { state: "unavailable" };

async function loadVideo(url: string, signal: AbortSignal): Promise<Blob | null> {
  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_INLINE_VIDEO_BYTES) {
    void res.body?.cancel().catch(() => {});
    return null;
  }
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("video/")) {
    void res.body?.cancel().catch(() => {});
    return null;
  }
  const blob = await res.blob();
  if (blob.size > MAX_INLINE_VIDEO_BYTES) return null;
  return new Blob([blob], { type });
}

/** The video `filename`, ready to play, while the caller is mounted. */
export function useApplianceVideo(filename: string | null): ApplianceVideo {
  const [video, setVideo] = useState<ApplianceVideo>({ state: "loading" });
  useEffect(() => {
    if (!filename) {
      setVideo({ state: "unavailable" });
      return;
    }
    setVideo({ state: "loading" });
    const controller = new AbortController();
    let objectUrl: string | null = null;
    loadVideo(documentInlineUrl(filename), controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!blob) {
          setVideo({ state: "unavailable" });
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setVideo({ state: "ready", url: objectUrl });
      })
      .catch(() => {
        if (!controller.signal.aborted) setVideo({ state: "unavailable" });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [filename]);
  return video;
}

/** "0:39", "1:02:05": a moment as people read it. */
export function formatMoment(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
