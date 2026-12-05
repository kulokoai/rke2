"use client";

/**
 * WP-OR1 — where a document's original lives, and the way to it.
 *
 * The appliance may not keep originals ("Keep original files" off), so a
 * result shows its preview and, on request, the location the uploader's
 * computer recorded:
 *   - everywhere: the path and "Copy path";
 *   - in the Windows app, for a recorded file path: "Open original", which
 *     plays a video from that moment or shows the photo full size, straight
 *     from the file (lib/originals/desktopOriginals.ts). The app checks the
 *     file's fingerprint while it reads and says so if the file has changed.
 *
 * The location is asked for only when wanted (`eager` in a viewer the person
 * has already opened, or a click in a list), because every read is audited.
 * Asked of the same gate as the download: a document the caller cannot see
 * answers like one that does not exist, and this shows nothing (D4).
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { cp } from "@/lib/api/controlPlane";
import { documentOriginPath, type DocumentOrigin } from "@/lib/api/documentsClient";
import { formatMoment } from "@/lib/media/applianceVideo";
import { desktopOriginals, type OpenedOriginal } from "@/lib/originals/desktopOriginals";

const KIND_NOTE: Record<string, string> = {
  local: "On the uploader's own computer.",
  network: "On a network share.",
  typed: "Typed by the uploader."
};

async function report(document: string, outcome: string, at: number | null | undefined) {
  try {
    await cp(`/api/documents/${encodeURIComponent(document)}/original-opened`, {
      method: "POST",
      body: JSON.stringify({ outcome, ...(typeof at === "number" ? { at } : {}) })
    });
  } catch {
    /* advisory: the file server's own log is the record */
  }
}

export function OriginActions({
  document,
  at,
  eager = false,
  onOrigin
}: {
  document: string;
  /** Seconds into a video to start the original at. */
  at?: number | null;
  /** Ask for the location at once (a viewer the person has opened). */
  eager?: boolean;
  /** The origin, once known (a viewer hides Download when it is gone). */
  onOrigin?: (origin: DocumentOrigin | null) => void;
}) {
  const [origin, setOrigin] = useState<DocumentOrigin | null | "loading" | "none">(
    eager ? "loading" : null
  );
  const [opened, setOpened] = useState<OpenedOriginal | "opening" | null>(null);
  const [copied, setCopied] = useState(false);
  const told = useRef(onOrigin);
  told.current = onOrigin;

  const load = useCallback(() => {
    setOrigin("loading");
    cp<DocumentOrigin>(documentOriginPath(document))
      .then((o) => {
        setOrigin(o);
        told.current?.(o);
      })
      .catch(() => {
        setOrigin("none");
        told.current?.(null);
      });
  }, [document]);

  useEffect(() => {
    if (eager) load();
  }, [eager, load]);

  // A blob: URL from the app is released when this goes away.
  useEffect(() => {
    return () => {
      if (opened && typeof opened === "object" && opened.state === "ready") {
        URL.revokeObjectURL(opened.url);
      }
    };
  }, [opened]);

  if (origin === null) {
    return (
      <button type="button" className="k-origin-ask" onClick={load}>
        Where is the original?
      </button>
    );
  }
  if (origin === "loading") {
    return (
      <span className="k-origin k-origin-muted" role="status">
        Looking up the original…
      </span>
    );
  }
  // Refused or unknown: nothing, exactly as for a document that isn't there.
  if (origin === "none") return null;
  // Ingested before originals could be left at home: the appliance has it.
  if (!origin.recorded) return null;

  if (!origin.location) {
    return (
      <p className="k-origin k-origin-muted" data-testid="origin-unrecorded">
        {origin.on_appliance
          ? "Where the original came from wasn't recorded. The appliance keeps a copy."
          : "Where the original is kept wasn't recorded, and the appliance doesn't keep it."}
      </p>
    );
  }

  const location = origin.location;
  const canOpen =
    desktopOriginals !== null &&
    (origin.location_kind === "local" || origin.location_kind === "network");

  async function copy() {
    try {
      await navigator.clipboard.writeText(location);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  async function open() {
    if (!desktopOriginals) return;
    setOpened("opening");
    const result = await desktopOriginals.open(document);
    setOpened(result);
    const outcome =
      result.state === "ready" || result.state === "external"
        ? result.changed
          ? "changed"
          : "opened"
        : result.state;
    void report(document, outcome, at);
  }

  return (
    <div className="k-origin" data-testid="origin">
      <span className="k-origin-label">Original:</span>{" "}
      <code className="k-origin-path">{location}</code>
      <span className="k-origin-note">
        {" "}
        {KIND_NOTE[origin.location_kind] ?? ""}
        {origin.on_appliance ? " The appliance also keeps a copy." : ""}
      </span>
      <span className="k-origin-actions">
        <button type="button" className="k-btn k-btn-sm" onClick={copy}>
          {copied ? "Copied" : "Copy path"}
        </button>
        {canOpen ? (
          <button
            type="button"
            className="k-btn k-btn-sm k-btn-primary"
            onClick={open}
            disabled={opened === "opening"}
          >
            {opened === "opening"
              ? "Opening…"
              : typeof at === "number"
                ? `Open original at ${formatMoment(at)}`
                : "Open original"}
          </button>
        ) : null}
      </span>
      {opened && typeof opened === "object" ? <Opened opened={opened} at={at} /> : null}
    </div>
  );
}

function Opened({ opened, at }: { opened: OpenedOriginal; at?: number | null }) {
  if (opened.state === "missing") {
    return (
      <p className="k-origin-warn" role="status">
        The original isn&apos;t at this location any more.
      </p>
    );
  }
  if (opened.state === "refused") {
    return (
      <p className="k-origin-warn" role="status">
        {opened.message}
      </p>
    );
  }
  const changed = opened.changed ? (
    <p className="k-origin-warn" role="alert" data-testid="origin-changed">
      This file has changed since it was indexed. It is not the file the appliance searched.
    </p>
  ) : null;
  if (opened.state === "external") {
    return (
      <>
        {changed}
        <p className="k-origin k-origin-muted" role="status">
          Opened in its Windows program.
        </p>
      </>
    );
  }
  return (
    <div className="k-origin-player">
      {changed}
      {opened.kind === "video" ? (
        <video
          className="k-video-player"
          src={opened.url}
          controls
          autoPlay
          controlsList="nodownload"
          disablePictureInPicture
          onContextMenu={(event) => event.preventDefault()}
          onLoadedMetadata={(event) => {
            if (typeof at === "number") event.currentTarget.currentTime = at;
          }}
        />
      ) : (
        <img
          className="lightboxImage"
          src={opened.url}
          alt="The original"
          draggable={false}
          onContextMenu={(event) => event.preventDefault()}
        />
      )}
    </div>
  );
}
