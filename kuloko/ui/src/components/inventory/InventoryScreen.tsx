"use client";

/**
 * Inventory tool — pick a folder in the browser, send metadata only to the
 * appliance `inventory` database (no file bytes). Ask via Data + Connections.
 *
 * Note: http://192.168.x.x is NOT a secure context — showDirectoryPicker is
 * unavailable there. Folder pick uses a one-shot <input webkitdirectory>.
 */

import { useEffect, useRef, useState } from "react";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { formatApiDetail } from "@/components/upload/documentCopy";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import { ApiError, cp } from "@/lib/api/controlPlane";
import {
  buildInventoryRowsAsync,
  buildRowsFromDirectoryHandle,
  canShowDirectoryPicker,
  chunkRows,
  relabelRows,
  type InventoryRowPayload
} from "@/lib/inventory/buildRows";

type Status = {
  enabled: boolean;
  configured?: boolean;
  reachable?: boolean;
  row_count?: number | null;
  max_rows_per_request?: number;
  error?: string;
};

const CLIENT_WARN = 50_000;
const CLIENT_HARD_CAP = 200_000;

export function InventoryScreen() {
  const { hasPerm } = useAuth();
  const canUpload = hasPerm("source.upload");
  const pickGen = useRef(0);

  const [status, setStatus] = useState<Status | null>(null);
  const [shareRoot, setShareRoot] = useState("");
  const [tags, setTags] = useState("");
  const [replace, setReplace] = useState(true);
  const [rows, setRows] = useState<InventoryRowPayload[]>([]);
  const [folderHint, setFolderHint] = useState("");
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [secureCtx, setSecureCtx] = useState(true);

  useEffect(() => {
    setSecureCtx(typeof window !== "undefined" && window.isSecureContext === true);
  }, []);

  useEffect(() => {
    if (!canUpload) return;
    cp<Status>("/api/inventory/status")
      .then(setStatus)
      .catch((e) =>
        setError(e instanceof ApiError ? formatApiDetail(e.detail) : "Could not load status.")
      );
  }, [canUpload]);

  if (!canUpload) {
    return (
      <div className="k-admin-page">
        <AdminPageHeader
          title="Inventory"
          subtitle="You need the source.upload permission to catalog a folder."
        />
      </div>
    );
  }

  function finishPick(built: { rows: InventoryRowPayload[]; folderName: string }, gen: number) {
    if (pickGen.current !== gen) return;
    setRows(built.rows);
    setFolderHint(built.folderName);
    setProgress("");
    setScanning(false);
    if (!built.rows.length) {
      setError("No files found in that folder (empty, or only empty placeholders).");
      return;
    }
    if (built.rows.length >= CLIENT_WARN) {
      setNotice(
        `Large folder (${built.rows.length.toLocaleString()} files). Upload may take several minutes.`
      );
    }
  }

  /** One-shot input — more reliable than a React-managed webkitdirectory field. */
  function openLegacyFolderPicker(gen: number) {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.style.display = "none";
    const anyInput = input as HTMLInputElement & {
      webkitdirectory?: boolean;
      directory?: boolean;
    };
    anyInput.webkitdirectory = true;
    anyInput.directory = true;
    input.setAttribute("webkitdirectory", "true");
    input.setAttribute("directory", "true");

    input.addEventListener("change", () => {
      const list = input.files;
      input.remove();
      void (async () => {
        if (!list?.length) {
          if (pickGen.current !== gen) return;
          setScanning(false);
          setProgress("");
          setError(
            "No files came back from the folder dialog. Pick a folder (not a single file), or try a smaller directory."
          );
          return;
        }
        const total = list.length;
        setScanning(true);
        setProgress(`Reading folder… 0 / ${total.toLocaleString()}`);
        if (total > CLIENT_HARD_CAP) {
          setScanning(false);
          setProgress("");
          setError(
            `This folder has ${total.toLocaleString()} files — too many for the browser tool.`
          );
          return;
        }
        try {
          const built = await buildInventoryRowsAsync(list, shareRoot, (done, n) => {
            if (pickGen.current !== gen) return;
            setProgress(`Reading folder… ${done.toLocaleString()} / ${n.toLocaleString()}`);
          });
          finishPick(built, gen);
        } catch (e) {
          if (pickGen.current !== gen) return;
          setScanning(false);
          setProgress("");
          setError(e instanceof Error ? e.message : "Could not read that folder.");
        }
      })();
    });

    document.body.appendChild(input);
    input.click();
  }

  async function chooseFolder() {
    const gen = ++pickGen.current;

    setError(null);
    setNotice(null);
    setRows([]);
    setFolderHint("");
    setScanning(true);
    setProgress("Opening folder picker…");

    if (canShowDirectoryPicker()) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const dirHandle = await (window as any).showDirectoryPicker({ mode: "read" });
        setProgress("Reading folder… 0");
        const built = await buildRowsFromDirectoryHandle(
          dirHandle,
          shareRoot,
          (found) => {
            if (pickGen.current !== gen) return;
            setProgress(`Reading folder… ${found.toLocaleString()} files`);
          },
          CLIENT_HARD_CAP
        );
        finishPick(built, gen);
        return;
      } catch (e) {
        const name = e instanceof DOMException ? e.name : "";
        if (name === "AbortError") {
          setScanning(false);
          setProgress("");
          setNotice("Folder selection cancelled.");
          return;
        }
        // Fall through to legacy input (common on http://LAN-IP).
      }
    }

    openLegacyFolderPicker(gen);
  }

  async function runInventory() {
    if (!rows.length) {
      setError("Choose a folder first and wait until the file count appears.");
      return;
    }
    if (!status?.enabled) {
      setError("Inventory is not available on this appliance yet (redeploy required).");
      return;
    }

    const payload = relabelRows(rows, shareRoot);
    const root = payload[0].share_root;
    const chunkSize = Math.min(status.max_rows_per_request || 5_000, 5_000);
    const chunks = chunkRows(payload, chunkSize);

    setBusy(true);
    setError(null);
    setNotice(null);
    let loaded = 0;
    try {
      for (let i = 0; i < chunks.length; i++) {
        setProgress(
          `Uploading metadata ${i + 1}/${chunks.length} (${loaded.toLocaleString()} so far)…`
        );
        const res = await cp<{ loaded: number }>("/api/inventory/load", {
          method: "POST",
          body: JSON.stringify({
            rows: chunks[i],
            replace: replace && i === 0,
            share_root: root,
            tags: tags.trim()
          })
        });
        loaded += res.loaded;
      }
      const tagNote = tags.trim() ? ` tags “${tags.trim()}”.` : ".";
      setNotice(
        `Catalogued ${loaded.toLocaleString()} files under “${root}”${tagNote} ` +
          `Ask from Data (filter with tags ILIKE '%label%').`
      );
      setProgress("");
      const s = await cp<Status>("/api/inventory/status");
      setStatus(s);
    } catch (e) {
      setError(e instanceof ApiError ? formatApiDetail(e.detail) : "Inventory load failed.");
      setProgress("");
    } finally {
      setBusy(false);
    }
  }

  const locked = busy || scanning;
  const fileCount = rows.length;
  const inventoryReady = Boolean(status?.enabled);

  return (
    <div className="k-admin-page">
      <AdminPageHeader
        title="Inventory"
        subtitle="Catalog a folder’s file names, types, sizes and dates — not contents. Use Data → Ask to explore the catalog."
        error={error}
        notice={notice}
      />

      {!secureCtx ? (
        <p className="k-muted" style={{ marginBottom: 12, fontSize: 13 }}>
          You are on <code>http://</code> (LAN IP). Folder pick still works via the file dialog;
          prefer the appliance HTTPS URL when you have one.
        </p>
      ) : null}

      {status && !status.enabled ? (
        <p className="k-chip k-chip-red" style={{ marginBottom: 16 }}>
          Inventory database is not ready
          {status.error ? `: ${status.error}` : " (redeploy so kuloko-db has database inventory)."}.
        </p>
      ) : null}

      <div className="k-card" style={{ maxWidth: 640, padding: 20, display: "grid", gap: 16 }}>
        <label style={{ display: "grid", gap: 6 }}>
          <span>Share path label (for Ask / Prep)</span>
          <input
            className="k-input"
            type="text"
            placeholder="e.g. D:\shares\records or \\server\share"
            value={shareRoot}
            onChange={(e) => setShareRoot(e.target.value)}
            disabled={locked}
          />
          <span className="k-muted" style={{ fontSize: 12 }}>
            Optional prefix for full_path (e.g. <code>D:</code> or <code>D:\shares</code>).
            If blank, the chosen folder name is used.
          </span>
        </label>

        <label style={{ display: "grid", gap: 6 }}>
          <span>Tags</span>
          <input
            className="k-input"
            type="text"
            placeholder="e.g. q1-audit, sps, legal-hold"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            disabled={locked}
          />
          <span className="k-muted" style={{ fontSize: 12 }}>
            Applied to every file in this scan. Stored as column <code>tags</code> for Ask filters
            (comma-separated).
          </span>
        </label>

        <div>
          <button
            type="button"
            className="k-btn k-btn-primary"
            disabled={locked || !inventoryReady}
            onClick={() => void chooseFolder()}
          >
            Choose folder…
          </button>
          {scanning || progress ? (
            <p className="k-muted" style={{ marginTop: 8, marginBottom: 0 }}>
              {progress || "Working…"}
            </p>
          ) : fileCount > 0 ? (
            <p className="k-muted" style={{ marginTop: 8, marginBottom: 0 }}>
              {fileCount.toLocaleString()} file{fileCount === 1 ? "" : "s"}
              {folderHint ? ` in “${folderHint}”` : ""} ready — click <strong>Run inventory</strong>.
            </p>
          ) : (
            <p className="k-muted" style={{ marginTop: 8, marginBottom: 0 }}>
              Click Choose folder, select a directory in the dialog, then wait for a file count.
              Run inventory stays disabled until that count appears.
            </p>
          )}
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="checkbox"
            checked={replace}
            onChange={(e) => setReplace(e.target.checked)}
            disabled={locked}
          />
          Replace existing rows for this share path label
        </label>

        <button
          type="button"
          className="k-btn"
          disabled={locked || !fileCount || !inventoryReady}
          title={
            !fileCount
              ? "Choose a folder and wait for the file count first"
              : !inventoryReady
                ? "Inventory database not ready"
                : undefined
          }
          onClick={() => void runInventory()}
        >
          {busy ? progress || "Working…" : "Run inventory"}
        </button>

        {typeof status?.row_count === "number" ? (
          <p className="k-muted" style={{ margin: 0, fontSize: 12 }}>
            Appliance catalog currently holds {status.row_count.toLocaleString()} file rows.
          </p>
        ) : null}
      </div>
    </div>
  );
}
