#!/usr/bin/env node
/*
 Bump the appliance version stored in ui/version.json.

 Usage:
   node scripts/bump-version.cjs build           # +1 to build
   node scripts/bump-version.cjs minor           # +1 minor, build = 0
   node scripts/bump-version.cjs major           # +1 major, minor = 0, build = 0
   node scripts/bump-version.cjs set 0.2.0       # explicit set (label preserved)
   node scripts/bump-version.cjs label alpha     # set the label string
   node scripts/bump-version.cjs label ""        # clear the label

 Exits non-zero with a message on bad input. Writes version.json with a
 trailing newline so it stays a clean diff target.
*/

const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..");
const VERSION_PATH = path.join(REPO_ROOT, "ui", "version.json");

function readVersion() {
  const raw = fs.readFileSync(VERSION_PATH, "utf8");
  const parsed = JSON.parse(raw);
  if (
    typeof parsed.major !== "number" ||
    typeof parsed.minor !== "number" ||
    typeof parsed.build !== "number"
  ) {
    throw new Error(
      "version.json must have numeric major, minor, build (got " + raw + ")"
    );
  }
  return {
    major: parsed.major,
    minor: parsed.minor,
    build: parsed.build,
    label: typeof parsed.label === "string" ? parsed.label : ""
  };
}

function writeVersion(v) {
  const out = {
    major: v.major,
    minor: v.minor,
    build: v.build,
    label: v.label || ""
  };
  fs.writeFileSync(VERSION_PATH, JSON.stringify(out, null, 2) + "\n");
  return out;
}

function format(v) {
  const core = `v${v.major}.${v.minor}.${v.build}`;
  return v.label ? `${core}-${v.label}` : core;
}

function bumpBuild(v) {
  return { ...v, build: v.build + 1 };
}

function bumpMinor(v) {
  return { ...v, minor: v.minor + 1, build: 0 };
}

function bumpMajor(v) {
  return { major: v.major + 1, minor: 0, build: 0, label: v.label };
}

function setExplicit(v, value) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(value || "");
  if (!m) {
    throw new Error("set expects MAJOR.MINOR.BUILD (e.g. 0.2.0 or 0.2.0-beta)");
  }
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    build: Number(m[3]),
    label: m[4] || v.label
  };
}

function setLabel(v, value) {
  return { ...v, label: value || "" };
}

function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd) {
    const current = readVersion();
    console.log(format(current));
    return;
  }

  const before = readVersion();
  let after;
  switch (cmd) {
    case "build":
      after = bumpBuild(before);
      break;
    case "minor":
      after = bumpMinor(before);
      break;
    case "major":
      after = bumpMajor(before);
      break;
    case "set":
      after = setExplicit(before, arg);
      break;
    case "label":
      if (typeof arg !== "string") {
        console.error("label requires a value (use \"\" to clear)");
        process.exit(2);
      }
      after = setLabel(before, arg);
      break;
    case "show":
    case "current":
      console.log(format(before));
      return;
    default:
      console.error(
        "Unknown command: " + cmd + ". Use build|minor|major|set|label|show."
      );
      process.exit(2);
  }

  const written = writeVersion(after);
  console.log(format(before) + " -> " + format(written));
}

main();
