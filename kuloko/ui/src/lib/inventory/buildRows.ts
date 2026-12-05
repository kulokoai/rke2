/** Browser folder → inventory row payloads (metadata only). */

export type InventoryRowPayload = {
  share_root: string;
  relative_path: string;
  file_name: string;
  full_path: string;
  extension: string;
  file_type: string;
  size_bytes: number;
  modified_at: string | null;
  created_at: string | null;
  folder: string;
  depth: number;
  scanned_at: string;
};

const TYPE_MAP: Record<string, string> = {
  pdf: "pdf",
  doc: "word",
  docx: "word",
  xls: "excel",
  xlsx: "excel",
  xlsm: "excel",
  csv: "excel",
  ppt: "powerpoint",
  pptx: "powerpoint",
  txt: "text",
  rtf: "text",
  md: "text",
  py: "text",
  jpg: "image",
  jpeg: "image",
  png: "image",
  gif: "image",
  tif: "image",
  tiff: "image",
  mp4: "video",
  mov: "video",
  avi: "video",
  zip: "archive",
  "7z": "archive",
  rar: "archive",
  msg: "email",
  eml: "email"
};

const YIELD_EVERY = 200;

function fileType(ext: string): string {
  return TYPE_MAP[ext.toLowerCase()] || "other";
}

function toIso(ms: number): string | null {
  if (!ms || !Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function normalizeShareRoot(shareRootLabel: string, folderName: string): string {
  const label = shareRootLabel.trim().replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return label || folderName || "browser-folder";
}

function makeRow(
  relativePath: string,
  fileName: string,
  sizeBytes: number,
  lastModified: number,
  shareRoot: string,
  scannedAt: string
): InventoryRowPayload {
  const relative = relativePath.replace(/\\/g, "/");
  const dot = fileName.lastIndexOf(".");
  const extension = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  const folder = relative.includes("/")
    ? relative.slice(0, relative.lastIndexOf("/"))
    : "";
  return {
    share_root: shareRoot,
    relative_path: relative,
    file_name: fileName,
    full_path: `${shareRoot}/${relative}`.replace(/\/+/g, "/"),
    extension,
    file_type: fileType(extension),
    size_bytes: sizeBytes,
    modified_at: toIso(lastModified),
    created_at: null,
    folder,
    depth: Math.max(0, relative.split("/").length - 1),
    scanned_at: scannedAt
  };
}

type DirHandle = {
  name: string;
  entries: () => AsyncIterableIterator<[string, FileSystemHandle]>;
};

/** Chromium File System Access API — preferred (real folder walk + progress). */
export async function buildRowsFromDirectoryHandle(
  dirHandle: DirHandle,
  shareRootLabel: string,
  onProgress?: (found: number) => void,
  hardCap = 200_000
): Promise<{ rows: InventoryRowPayload[]; folderName: string }> {
  const scannedAt = new Date().toISOString();
  const folderName = dirHandle.name || "folder";
  const shareRoot = normalizeShareRoot(shareRootLabel, folderName);
  const rows: InventoryRowPayload[] = [];
  let seen = 0;

  async function walk(handle: DirHandle, prefix: string): Promise<void> {
    for await (const [name, entry] of handle.entries()) {
      if (entry.kind === "file") {
        const file = await (entry as FileSystemFileHandle).getFile();
        const relative = prefix ? `${prefix}/${name}` : name;
        rows.push(makeRow(relative, name, file.size, file.lastModified, shareRoot, scannedAt));
        seen += 1;
        if (seen > hardCap) {
          throw new Error(
            `This folder has more than ${hardCap.toLocaleString()} files — too many for the browser tool. Use the crawl script instead.`
          );
        }
        if (seen % YIELD_EVERY === 0) {
          onProgress?.(seen);
          await yieldToUi();
        }
      } else if (entry.kind === "directory") {
        await walk(entry as unknown as DirHandle, prefix ? `${prefix}/${name}` : name);
      }
    }
  }

  await walk(dirHandle, "");
  onProgress?.(rows.length);
  return { rows, folderName };
}

/**
 * Legacy `<input webkitdirectory>` FileList.
 * Paths look like `ChosenFolder/sub/file.pdf` — strip the chosen folder name.
 */
export async function buildInventoryRowsAsync(
  files: FileList | File[],
  shareRootLabel: string,
  onProgress?: (done: number, total: number) => void
): Promise<{ rows: InventoryRowPayload[]; folderName: string }> {
  const list = Array.from(files);
  const scannedAt = new Date().toISOString();
  let folderName = "";
  const rows: InventoryRowPayload[] = [];
  const total = list.length;

  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    if (file.size === 0 && file.type === "" && !file.name.includes(".")) {
      continue;
    }
    const relRaw =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const parts = relRaw.replace(/\\/g, "/").split("/").filter(Boolean);
    if (!parts.length) continue;
    if (!folderName && parts.length > 1) folderName = parts[0];
    const relative = parts.length > 1 ? parts.slice(1).join("/") : parts[0];
    const fileName = parts[parts.length - 1];
    const shareRoot = normalizeShareRoot(shareRootLabel, folderName);
    rows.push(
      makeRow(relative, fileName, file.size, file.lastModified, shareRoot, scannedAt)
    );
    if (i > 0 && i % YIELD_EVERY === 0) {
      onProgress?.(i, total);
      await yieldToUi();
    }
  }
  onProgress?.(total, total);
  return { rows, folderName };
}

/** Re-apply share path label without re-reading files. */
export function relabelRows(
  rows: InventoryRowPayload[],
  shareRootLabel: string
): InventoryRowPayload[] {
  const label = shareRootLabel.trim().replace(/[\\/]+$/, "").replace(/\\/g, "/");
  if (!label) return rows;
  return rows.map((r) => ({
    ...r,
    share_root: label,
    full_path: `${label}/${r.relative_path}`.replace(/\/+/g, "/")
  }));
}

export function chunkRows<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

export function canShowDirectoryPicker(): boolean {
  // showDirectoryPicker requires a secure context. Appliance UIs opened as
  // http://192.168.x.x are NOT secure — only https:// or http://localhost.
  return (
    typeof window !== "undefined" &&
    window.isSecureContext === true &&
    "showDirectoryPicker" in window
  );
}
