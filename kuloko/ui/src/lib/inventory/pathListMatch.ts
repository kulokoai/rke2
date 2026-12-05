/** Match a pasted Ask full_path list to File objects from a granted folder. */

export function parsePathList(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    // CSV: take first column if it looks like a path
    if (line.includes(",") && !line.startsWith('"')) {
      const first = line.split(",")[0]?.trim() ?? line;
      line = first;
    }
    line = line.replace(/^"|"$/g, "").trim();
    if (!line) continue;
    // Skip header
    if (/^(full_path|path|filename|file_name)$/i.test(line)) continue;
    const key = normalizePath(line);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line.replace(/\\/g, "/"));
  }
  return out;
}

export function normalizePath(p: string): string {
  return p
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^([A-Za-z]):/, (_, d: string) => `${d.toLowerCase()}:`)
    .toLowerCase();
}

function relativeFromWebkit(file: File): string {
  const relRaw =
    (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
  const parts = relRaw.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length > 1) return parts.slice(1).join("/");
  return parts[0] || file.name;
}

/** True if this file is one of the wanted full paths under the granted folder. */
export function fileMatchesWanted(
  file: File,
  wantedNorm: Set<string>,
  shareRootLabel: string
): boolean {
  const rel = relativeFromWebkit(file).replace(/\\/g, "/");
  const relNorm = rel.toLowerCase();
  const root = shareRootLabel.trim().replace(/[\\/]+$/, "").replace(/\\/g, "/");
  const candidates = new Set<string>();
  if (root) {
    candidates.add(normalizePath(`${root}/${rel}`));
  }
  candidates.add(normalizePath(rel));
  // webkit keeps ChosenFolder/… — also try with that prefix as absolute-ish
  const webkit = (
    (file as File & { webkitRelativePath?: string }).webkitRelativePath || ""
  ).replace(/\\/g, "/");
  if (webkit) {
    candidates.add(normalizePath(webkit));
    if (root) candidates.add(normalizePath(`${root}/${webkit}`));
    // d: + / + SPS/... when label is d: and webkit is SPS/...
    const drive = root.match(/^([a-z]:)$/i);
    if (drive) candidates.add(normalizePath(`${drive[1]}/${webkit}`));
  }

  for (const c of candidates) {
    if (wantedNorm.has(c)) return true;
  }
  // Suffix match: wanted d:/sps/foo/bar.py, file relative foo/bar.py
  for (const w of wantedNorm) {
    if (w.endsWith(`/${relNorm}`) || w === relNorm) return true;
  }
  return false;
}

export function matchFilesToPathList(
  files: FileList | File[],
  pathList: string[],
  shareRootLabel: string
): { matched: File[]; missing: string[]; skipped: number } {
  const wanted = pathList.map((p) => p.replace(/\\/g, "/"));
  const wantedNorm = new Set(wanted.map(normalizePath));
  const matched: File[] = [];
  const matchedNorm = new Set<string>();

  for (const file of Array.from(files)) {
    if (!fileMatchesWanted(file, wantedNorm, shareRootLabel)) continue;
    matched.push(file);
    // mark which wanted paths we hit (suffix)
    const rel = relativeFromWebkit(file).replace(/\\/g, "/").toLowerCase();
    for (const w of wantedNorm) {
      if (w.endsWith(`/${rel}`) || w === rel || fileMatchesWanted(file, new Set([w]), shareRootLabel)) {
        matchedNorm.add(w);
      }
    }
  }

  const missing = wanted.filter((p) => !matchedNorm.has(normalizePath(p)));
  return {
    matched,
    missing,
    skipped: Array.from(files).length - matched.length
  };
}
