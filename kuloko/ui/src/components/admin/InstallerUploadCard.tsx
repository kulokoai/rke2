"use client";

/**
 * The Windows desktop installer offered on the appliance's install page
 * (/install). An administrator (models.manage) replaces the file here.
 */

import { useCallback, useEffect, useState } from "react";
import { ApiError, cp } from "@/lib/api/controlPlane";

interface InstallerInfo {
  available: boolean;
  filename?: string;
  size?: number;
  uploaded_at?: string;
  /** The commit in the file name ("..._b<commit>.exe", build-qa-installer.ps1).
   *  Running desktop apps compare it with their own to offer the update. */
  build?: string | null;
}

export function InstallerUploadCard() {
  const [info, setInfo] = useState<InstallerInfo | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    cp<InstallerInfo>("/api/installer").then(setInfo, () => setInfo(null));
  }, []);
  useEffect(load, [load]);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      setInfo(await cp<InstallerInfo>("/api/installer", { method: "POST", rawBody: form }));
      setFile(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The upload failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="k-card-sm k-admin-panel" data-testid="installer-upload">
      <p className="k-admin-note">
        <strong>Desktop installer.</strong> Offered for download at <span className="k-mono">/install</span>.{" "}
        {info?.available
          ? `Current: ${info.filename} · ${((info.size ?? 0) / 1048576).toFixed(1)} MB · uploaded ${info.uploaded_at?.slice(0, 10)}.`
          : "No installer has been uploaded yet."}
      </p>
      {info?.available ? (
        <p className="k-admin-note" data-testid="installer-build">
          {info.build
            ? `Build ${info.build}. Desktop apps on another build offer their users this update while they run.`
            : "No build in this file's name, so desktop apps can't tell it is new and won't offer it. Upload the installer under the name the build script gave it (…_b<commit>.exe)."}
        </p>
      ) : null}
      <form onSubmit={upload} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input
          type="file"
          accept=".exe,.msi"
          className="k-input"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <button className="k-btn k-btn-primary" type="submit" disabled={busy || !file}>
          {busy ? "Uploading…" : "Upload installer"}
        </button>
      </form>
      {error ? <span className="gap-sys-sub" role="alert">{error}</span> : null}
    </div>
  );
}
