#!/usr/bin/env node
/*
 Set a product's version in every file that carries it, so they can't disagree
 (RELEASING.md §3).

 Usage:
   node scripts/set-version.mjs appliance 0.2.0-rc.1
   node scripts/set-version.mjs desktop 0.2.1
   node scripts/set-version.mjs show      # every file's version, both products
   node scripts/set-version.mjs check     # exit 1 if a product's files disagree

 Options: --dry-run (print, write nothing) · --root <dir> (default: repo root)

 Versions are semver, MAJOR.MINOR.PATCH with an optional -prerelease suffix.
 Each file is edited as text — only the version string changes, so the diff
 is one line per file and line endings are kept.

 ui/version.json holds {major, minor, build, label}: build takes PATCH and
 label the prerelease suffix ("" for a final release). The older
 scripts/bump-version.cjs edits only that file; prefer this one.

 Doesn't touch CHANGELOG.md, git tags or API_LEVEL — see RELEASING.md §5.
*/

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** A file's version: where it is, how to read it, how to write it. */
function textField(file, pattern) {
  return {
    file,
    read(text) {
      const m = pattern.exec(text);
      return m ? m[2] : null;
    },
    write(text, version) {
      if (!pattern.test(text)) throw new Error(`${file}: version field not found`);
      return text.replace(pattern, (_, pre, _old, post) => `${pre}${version}${post}`);
    },
  };
}

// First "version" key in the file, which in each of these is the top-level one.
const jsonVersion = (file) => textField(file, /^(\s*"version"\s*:\s*")([^"]*)(")/m);

const uiVersionJson = {
  file: "ui/version.json",
  read(text) {
    const v = JSON.parse(text);
    const core = `${v.major}.${v.minor}.${v.build}`;
    return v.label ? `${core}-${v.label}` : core;
  },
  write(text, version) {
    const [, major, minor, patch, label] = SEMVER.exec(version);
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const out = { major: Number(major), minor: Number(minor), build: Number(patch), label: label ?? "" };
    return JSON.stringify(out, null, 2).replace(/\n/g, eol) + eol;
  },
};

const PRODUCTS = {
  appliance: [
    uiVersionJson,
    jsonVersion("ui/package.json"),
    textField("backend/kuloko_api/__init__.py", /^(__version__ = ")([^"]*)(")/m),
  ],
  desktop: [
    jsonVersion("windows-client/app/package.json"),
    jsonVersion("windows-client/app/src-tauri/tauri.conf.json"),
    // [package] is the first table, so its version is the first bare one.
    textField("windows-client/app/src-tauri/Cargo.toml", /^(version = ")([^"]*)(")/m),
    textField(
      "windows-client/app/src-tauri/Cargo.lock",
      /^(name = "kuloko-prep"\r?\nversion = ")([^"]*)(")/m,
    ),
  ],
};

function parseArgs(argv) {
  const opts = { dryRun: false, root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") opts.dryRun = true;
    else if (argv[i] === "--root") opts.root = path.resolve(argv[++i] ?? "");
    else rest.push(argv[i]);
  }
  return { opts, rest };
}

function readAll(root, product) {
  return PRODUCTS[product].map((f) => {
    const text = fs.readFileSync(path.join(root, f.file), "utf8");
    return { f, text, version: f.read(text) };
  });
}

function report(root, product) {
  const rows = readAll(root, product);
  const versions = new Set(rows.map((r) => r.version));
  console.log(`${product}${versions.size === 1 ? ` ${[...versions][0]}` : ": FILES DISAGREE"}`);
  for (const r of rows) console.log(`  ${(r.version ?? "(not found)").padEnd(22)} ${r.f.file}`);
  return versions.size === 1 && !versions.has(null);
}

function setVersion(root, product, version, dryRun) {
  if (!SEMVER.test(version)) {
    throw new Error(`"${version}" is not MAJOR.MINOR.PATCH[-prerelease] (e.g. 0.2.0 or 0.2.0-rc.1)`);
  }
  // Write nothing unless every file can be written.
  const updates = readAll(root, product).map((r) => ({ ...r, next: r.f.write(r.text, version) }));
  for (const u of updates) {
    console.log(`  ${(u.version ?? "?").padEnd(22)} -> ${version}  ${u.f.file}`);
    if (!dryRun && u.next !== u.text) fs.writeFileSync(path.join(root, u.f.file), u.next);
  }
  console.log(dryRun ? "(dry run: nothing written)" : `${product} is now ${version}`);
}

function main() {
  const { opts, rest } = parseArgs(process.argv.slice(2));
  const [cmd, version] = rest;
  if (cmd === "show" || cmd === "check") {
    const consistent = Object.keys(PRODUCTS).map((p) => report(opts.root, p)).every(Boolean);
    if (cmd === "check" && !consistent) process.exit(1);
    return;
  }
  if (PRODUCTS[cmd] && version) {
    setVersion(opts.root, cmd, version, opts.dryRun);
    return;
  }
  console.error("Usage: set-version.mjs <appliance|desktop> <version> [--dry-run] | show | check");
  process.exit(2);
}

try {
  main();
} catch (e) {
  console.error(`set-version: ${e.message}`);
  process.exit(1);
}
