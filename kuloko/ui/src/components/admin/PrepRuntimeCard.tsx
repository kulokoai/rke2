"use client";

/**
 * WP-RT1 — the workstation runtime the desktop app downloads (Python +
 * Docling + models, in three pieces, four with the optional vision piece).
 * An administrator (models.manage)
 * publishes it here, beside the desktop installer: the pieces from
 * tools/build-prep-runtime.ps1 -Pieces first, manifest.json last. The
 * appliance checks every piece against the manifest before it serves any.
 */

import { useCallback, useEffect, useState } from "react";
import { ApiError, cp } from "@/lib/api/controlPlane";

interface RuntimeInfo {
  available: boolean;
  reason?: string;
  runtime_id?: string;
  docling_version?: string;
  pieces?: { role: string; name: string; bytes: number }[];
}

// The same names routers/prep_runtime.py accepts. vision is optional (video
// profile v3: frames described on the workstation).
const PIECE = /^(python|docling|media|vision)-[0-9a-f]{16}\.zip$/;
const mb = (n: number) => `${(n / 1048576).toFixed(0)} MB`;

export function PrepRuntimeCard() {
  const [info, setInfo] = useState<RuntimeInfo | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    cp<RuntimeInfo>("/api/prep/runtime/manifest").then(setInfo, () => setInfo(null));
  }, []);
  useEffect(load, [load]);

  const pieces = files.filter((f) => PIECE.test(f.name));
  const manifest = files.find((f) => f.name === "manifest.json");
  const stray = files.filter((f) => f !== manifest && !PIECE.test(f.name));

  async function publish(e: React.FormEvent) {
    e.preventDefault();
    if (!manifest || pieces.length === 0) return;
    setError(null);
    // Which file was in flight, so a failure names it.
    let current = manifest.name;
    try {
      for (const [i, f] of pieces.entries()) {
        current = f.name;
        setBusy(`Uploading ${f.name} (${i + 1} of ${pieces.length}, ${mb(f.size)})…`);
        await cp(`/api/prep/runtime/files/${encodeURIComponent(f.name)}`, {
          method: "PUT",
          rawBody: f,
          headers: { "Content-Type": "application/zip" },
        });
      }
      current = manifest.name;
      setBusy("Publishing…");
      setInfo(
        await cp<RuntimeInfo>("/api/prep/runtime/manifest", {
          method: "PUT",
          rawBody: await manifest.text(),
          headers: { "Content-Type": "application/json" },
        }),
      );
      setFiles([]);
    } catch (err) {
      // Never a bare "The upload failed.": that hid a failure that happened
      // inside the desktop app before anything was sent, and nothing in any
      // log said why. Whatever the error says, the admin sees.
      const why = err instanceof Error && err.message ? err.message : String(err);
      setError(
        err instanceof ApiError
          ? `${current}: ${err.message}`
          : current === manifest.name
            ? `${current} did not upload: ${why}. The line above shows which runtime is published now.`
            : `${current} did not upload: ${why}. Nothing was published; the current runtime is unchanged.`,
      );
      load();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="k-card-sm k-admin-panel" data-testid="prep-runtime-upload">
      <p className="k-admin-note">
        <strong>Workstation runtime.</strong> Downloaded by the desktop app for document preparation, and
        kept matched to this appliance.{" "}
        {info?.available
          ? `Current: Docling ${info.docling_version} · ${info.runtime_id} · ${mb(
              (info.pieces ?? []).reduce((s, p) => s + p.bytes, 0),
            )}.`
          : (info?.reason ?? "Not published yet.")}
      </p>
      <form onSubmit={publish} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input
          type="file"
          multiple
          accept=".zip,.json"
          className="k-input"
          disabled={busy !== null}
          onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
        />
        <button
          className="k-btn k-btn-primary"
          type="submit"
          disabled={busy !== null || !manifest || pieces.length === 0 || stray.length > 0}
        >
          {busy ? "Publishing…" : "Publish runtime"}
        </button>
      </form>
      <span className="k-admin-note">
        {busy ??
          (files.length === 0
            ? "Select the .zip pieces and manifest.json from build\\prep-runtime-pieces."
            : stray.length > 0
              ? `Not a runtime file: ${stray.map((f) => f.name).join(", ")}`
              : !manifest
                ? "Add manifest.json too: it is uploaded last and switches workstations over."
                : `${pieces.length} piece${pieces.length === 1 ? "" : "s"} + manifest.json selected.`)}
      </span>
      {error ? <span className="gap-sys-sub" role="alert">{error}</span> : null}
    </div>
  );
}
