"use client";

/**
 * Paste an Ask full_path list, grant the folder once, match files, stage them
 * for the normal Documents upload review. The browser cannot open D:\ from
 * text alone — the folder grant supplies the File bytes.
 */

import { useState } from "react";
import { matchFilesToPathList, parsePathList } from "@/lib/inventory/pathListMatch";

type Props = {
  onStage: (files: File[]) => void;
  disabled?: boolean;
};

export function PathListIngest({ onStage, disabled }: Props) {
  const [text, setText] = useState("");
  const [shareRoot, setShareRoot] = useState("d:");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const paths = parsePathList(text);

  function openFolderAndMatch() {
    if (!paths.length) {
      setErr("Paste full paths first (one per line, or a full_path column).");
      return;
    }
    setErr(null);
    setMsg(null);
    setBusy(true);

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
      if (!list?.length) {
        setBusy(false);
        setErr("No folder selected.");
        return;
      }
      const { matched, missing } = matchFilesToPathList(list, paths, shareRoot);
      setBusy(false);
      if (!matched.length) {
        setErr(
          `None of ${paths.length} paths matched files under that folder. ` +
            `Check the share path label (e.g. d:) matches how Ask stored full_path.`
        );
        return;
      }
      onStage(matched);
      setMsg(
        `Staged ${matched.length} of ${paths.length} listed files` +
          (missing.length ? ` (${missing.length} not found in the folder you granted).` : ".")
      );
    });

    document.body.appendChild(input);
    input.click();
  }

  function onDropList(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    const f = e.dataTransfer.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      const body = String(reader.result || "");
      setText(body);
      setOpen(true);
    };
    reader.readAsText(f);
  }

  return (
    <div
      style={{
        marginTop: 12,
        paddingTop: 12,
        borderTop: "1px solid var(--k-border, #ddd)"
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDropList}
    >
      <button
        type="button"
        className="k-btn"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        style={{ marginBottom: open ? 8 : 0 }}
      >
        {open ? "Hide path-list ingest" : "Ingest from Ask path list…"}
      </button>
      {open ? (
        <div style={{ display: "grid", gap: 8 }}>
          <p className="mutedText" style={{ fontSize: 12, margin: 0 }}>
            Paste <code>full_path</code> lines from a Data → Ask export (or drop a .txt/.csv).
            Then choose the folder that contains them — the browser reads those files and stages
            them for Upload below (same review as choose files).
          </p>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
            Share path label (must match Ask)
            <input
              className="k-input"
              value={shareRoot}
              disabled={disabled || busy}
              onChange={(e) => setShareRoot(e.target.value)}
              placeholder="d:"
            />
          </label>
          <textarea
            className="k-input"
            rows={6}
            disabled={disabled || busy}
            placeholder={"d:/SPS/foo/a.py\nd:/Documents/bar.py"}
            value={text}
            onChange={(e) => setText(e.target.value)}
            style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
          />
          <p className="mutedText" style={{ fontSize: 12, margin: 0 }}>
            {paths.length
              ? `${paths.length} path${paths.length === 1 ? "" : "s"} parsed`
              : "No paths yet"}
          </p>
          <button
            type="button"
            className="k-btn k-btn-primary"
            disabled={disabled || busy || !paths.length}
            onClick={openFolderAndMatch}
          >
            {busy ? "Matching…" : "Choose folder & stage matches"}
          </button>
          {err ? <p className="k-chip k-chip-red">{err}</p> : null}
          {msg ? <p className="k-muted">{msg}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
