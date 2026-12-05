/**
 * Is the installer on the appliance a newer Kuloko than this one? Pure, so
 * ui/src/__tests__/desktop-updates.test.ts can pin it down.
 *
 * The appliance reads the installer's build from its file name
 * (backend routers/installer.py: "..._b<commit>[-dirty].exe", written by
 * windows-client/build-qa-installer.ps1). This app carries the same id in its
 * build stamp (ui/build-stamp.cjs, set from the same script). Different
 * builds, and the installer uploaded after this app was built: newer.
 *
 * Nothing to compare (no build in the name, an unstamped development build,
 * a stamp that is not a commit) means no prompt. A wrong "update available"
 * that installs the same thing again is worse than none.
 */

export interface InstallerInfo {
  available: boolean;
  filename?: string | null;
  size?: number | null;
  build?: string | null;
  uploaded_at?: string | null;
}

export interface OwnBuild {
  id: string | null;
  date: string | null;
}

const COMMIT = /^([0-9a-f]{7,40})(-dirty)?$/;

function parse(id: string | null | undefined) {
  const m = COMMIT.exec((id ?? "").trim().toLowerCase());
  return m ? { sha: m[1], dirty: Boolean(m[2]) } : null;
}

/** Same commit, allowing for short ids of different lengths. */
export function sameBuild(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  return x.dirty === y.dirty && (x.sha.startsWith(y.sha) || y.sha.startsWith(x.sha));
}

export function newerInstaller(info: InstallerInfo | null | undefined, own: OwnBuild): boolean {
  if (!info?.available) return false;
  if (!parse(info.build) || !parse(own.id)) return false;
  if (sameBuild(info.build, own.id)) return false;
  const uploaded = Date.parse(info.uploaded_at ?? "");
  const built = Date.parse(own.date ?? "");
  // An installer uploaded before this app was built is older, or this is a
  // developer's own newer build: either way, nothing to install.
  if (!Number.isNaN(uploaded) && !Number.isNaN(built) && uploaded <= built) return false;
  return true;
}
