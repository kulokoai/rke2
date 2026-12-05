/*
 UI-08 — which build of the UI this is, fixed at build time.

 ui/version.json is a release number and moves rarely, so on its own it cannot
 tell two deployments apart. Every build is stamped with:
   id   — RAG_UI_BUILD_ID when the deploy passes one (auto/deploy.sh sends the
          commit + a -dirty flag), else this checkout's commit, else a hash of
          ui/src (a Docker build context has no .git).
   date — when the bundle was built (UTC, ISO 8601).

 Used by next.config.ts (web) and windows-client/app/vite.config.ts (desktop),
 so both builds of the same source carry the same kind of stamp.
*/

const { execSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function gitId(cwd) {
  try {
    const sha = execSync("git rev-parse --short HEAD", {
      cwd,
      stdio: ["ignore", "pipe", "ignore"]
    })
      .toString()
      .trim();
    if (!sha) return null;
    let dirty = "";
    try {
      execSync("git diff --quiet", { cwd, stdio: "ignore" });
    } catch {
      dirty = "-dirty";
    }
    return sha + dirty;
  } catch {
    return null;
  }
}

function sourceHash(dir) {
  const hash = crypto.createHash("sha256");
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        hash.update(path.relative(dir, full));
        hash.update(fs.readFileSync(full));
      }
    }
  };
  try {
    walk(dir);
    return "src-" + hash.digest("hex").slice(0, 10);
  } catch {
    return "unknown";
  }
}

function buildStamp() {
  const fromEnv = (process.env.RAG_UI_BUILD_ID || "").trim();
  const id =
    fromEnv && fromEnv !== "unknown"
      ? fromEnv
      : gitId(__dirname) || sourceHash(path.join(__dirname, "src"));
  return { id, date: new Date().toISOString() };
}

module.exports = { buildStamp };
