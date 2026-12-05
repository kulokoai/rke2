import versionJson from "../../version.json";

export interface AppVersion {
  major: number;
  minor: number;
  build: number;
  label: string;
}

export const appVersion: AppVersion = {
  major: versionJson.major,
  minor: versionJson.minor,
  build: versionJson.build,
  label: typeof versionJson.label === "string" ? versionJson.label : ""
};

export function formatVersionCore(v: AppVersion = appVersion): string {
  return `v${v.major}.${v.minor}.${v.build}`;
}

export function formatVersion(v: AppVersion = appVersion): string {
  const core = formatVersionCore(v);
  return v.label ? `${core}-${v.label}` : core;
}

export function isPreRelease(v: AppVersion = appVersion): boolean {
  return v.major < 1;
}

/**
 * UI-08: which build this is. version.json is a release number and moves
 * rarely; the stamp (ui/build-stamp.cjs, inlined at build time by
 * next.config.ts / the desktop's vite.config.ts) changes with every build, so
 * two deployments can always be told apart. Null under tests and any build
 * that did not stamp — shown as a development build, never invented.
 */
export interface BuildStamp {
  id: string | null;
  date: string | null;
}

export const uiBuild: BuildStamp = {
  id: process.env.KULOKO_BUILD_ID || null,
  date: process.env.KULOKO_BUILD_DATE || null
};

/** The Windows app's own version — set only in the desktop build. */
export const desktopVersion: string | null = process.env.KULOKO_DESKTOP_VERSION || null;

/** "Oct 26, 2026, 17:29 UTC" — UTC so support and QA read the same time. */
export function formatBuildDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return (
    d.toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "UTC"
    }) + " UTC"
  );
}
