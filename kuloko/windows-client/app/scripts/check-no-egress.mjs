/**
 * No-egress guard. Fails the build if anything in the tree could open a
 * connection to somewhere that is not the configured appliance.
 *
 * Constraint 4 says the appliance is the only permitted network destination
 * and that any other outbound connection is a defect. That is not a promise
 * you keep by being careful — it is a promise you keep by making the other
 * thing impossible and then checking. This is the checking half.
 *
 * What it enforces:
 *
 *   1. The FRONTEND has no network capability at all. No `fetch(`, no
 *      `XMLHttpRequest`, no `WebSocket`, no `EventSource`, no `navigator.sendBeacon`,
 *      no `import()` from a URL. The CSP blocks these at runtime; this blocks
 *      them at build time, where the error is legible.
 *
 *   2. The BACKEND constructs an HTTP client in exactly one module.
 *      `appliance/client.rs` owns the only `reqwest::Client` in the tree.
 *
 *   3. Certificate validation is never disabled, anywhere, for any reason.
 *      `danger_accept_invalid_certs` is the single most likely way this
 *      product ends up trusting a proxy on a police network, and a
 *      "temporary" developer escape hatch is exactly the thing that ships.
 *
 *   4. Forbidden dependencies stay forbidden: `keyring` (constraint 3),
 *      `tauri-plugin-updater` and `tauri-plugin-http` (constraint 4), and the
 *      native parsers Docling replaces (constraint 1).
 *
 *   5. No CDN or remote asset references in the frontend or its styles.
 *
 * Run as `pnpm check:no-egress`. Wire it into CI ahead of `tauri build`.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

const SKIP_DIRS = new Set(["node_modules", "dist", "target", ".git", "gen"]);

/** The one module allowed to construct an HTTP client. */
const CLIENT_MODULE = join("src-tauri", "src", "appliance", "client.rs");

const violations = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full);
    } else {
      check(full);
    }
  }
}

/**
 * Remove comments so the checks see code only.
 *
 * Deliberately conservative: block comments go entirely, but LINE comments are
 * only stripped when the comment marker begins the line. A trailing `// ...`
 * after code survives, which is the right trade — stripping those would mean
 * cutting at a `//` that might be inside a string literal (`"https://…"`), and
 * silently discarding a real URL is exactly the failure this whole script
 * exists to prevent. False positives from a trailing comment are fixed by
 * rewording; a false negative is a shipped defect.
 */
function stripComments(source, file) {
  const withoutBlocks = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const lineMarker = /\.(toml)$/.test(file) ? /^\s*#/ : /^\s*\/\//;
  return withoutBlocks
    .split("\n")
    .filter((line) => !lineMarker.test(line))
    .join("\n");
}

function check(file) {
  const rel = relative(root, file);
  if (!/\.(ts|tsx|js|jsx|mjs|rs|css|html|json|toml)$/.test(file)) return;
  // This file necessarily contains every pattern it bans.
  if (rel.endsWith("check-no-egress.mjs")) return;

  const raw = readFileSync(file, "utf8");
  // Scan CODE, not prose. This codebase documents its constraints in comments,
  // which means the files that explain why `tauri-plugin-http` is banned all
  // contain the string `tauri-plugin-http`. Stripping comments first is what
  // keeps the check about what the code does rather than what it says.
  const source = file.endsWith(".json") ? raw : stripComments(raw, file);
  const isFrontend = rel.startsWith(`src${sep}`) || rel === "index.html";
  const isRust = file.endsWith(".rs");

  const report = (rule, hint) => violations.push({ rel, rule, hint });

  // --- 1. the frontend has no network capability -----------------------
  if (isFrontend) {
    const banned = [
      [/\bfetch\s*\(/, "fetch()"],
      [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
      [/\bnew\s+WebSocket\b/, "WebSocket"],
      [/\bnew\s+EventSource\b/, "EventSource"],
      [/navigator\.sendBeacon/, "navigator.sendBeacon"],
      [/@tauri-apps\/plugin-http/, "tauri-plugin-http"],
    ];
    for (const [pattern, name] of banned) {
      if (pattern.test(source)) {
        report(
          `frontend must have no network capability (${name})`,
          "every byte on the wire leaves from src-tauri/src/appliance/client.rs",
        );
      }
    }
    // Remote assets: a font, an image or a script from a CDN is egress the
    // moment the window opens, and on an air-gapped network it is also a
    // visible hang.
    if (/(?:src|href|url\()\s*=?\s*["'(]?https?:\/\//.test(source)) {
      const allowed = /https?:\/\/(127\.0\.0\.1|localhost|ipc\.localhost)/;
      for (const match of source.match(/https?:\/\/[^\s"')]+/g) ?? []) {
        if (!allowed.test(match)) {
          report(`remote asset reference (${match})`, "bundle it; nothing is fetched at runtime");
        }
      }
    }
  }

  // --- 2. one HTTP client, in one module -------------------------------
  //
  // Integration tests are exempt from this rule alone. `src-tauri/tests/`
  // compiles only under `cargo test`, links against dev-dependencies, and
  // never becomes part of the shipped binary — and the walking-skeleton test
  // legitimately needs its own client to drive the mock appliance's
  // control endpoints, which are not part of the contract and must not be
  // reachable from `ApplianceClient`.
  //
  // This is scoped deliberately: tests remain subject to every OTHER rule
  // here, including the ban on disabling certificate validation.
  const isIntegrationTest = rel.startsWith(join("src-tauri", "tests") + sep);
  if (isRust && rel !== CLIENT_MODULE && !isIntegrationTest) {
    if (/reqwest::(Client|ClientBuilder)\b/.test(source) || /\breqwest::get\b/.test(source)) {
      report(
        "constructs an HTTP client outside appliance/client.rs",
        "that module is the single chokepoint the no-egress proof depends on",
      );
    }
  }

  // --- 3. certificate validation is never disabled ---------------------
  if (/danger_accept_invalid_certs|danger_accept_invalid_hostnames/.test(source)) {
    report(
      "disables TLS certificate validation",
      "SR-2 forbids it; a developer-only escape hatch is what ships by accident",
    );
  }

  // --- 4. forbidden dependencies ---------------------------------------
  if (rel.endsWith("Cargo.toml") || rel.endsWith("package.json")) {
    const forbidden = [
      [/^\s*keyring\s*=/m, "keyring", "constraint 3 — nothing goes to the Credential Manager"],
      [/tauri-plugin-updater/, "tauri-plugin-updater", "constraint 4 — no update checks"],
      [/tauri-plugin-http/, "tauri-plugin-http", "constraint 4 — the frontend has no network"],
      [/^\s*pdf-extract\s*=/m, "pdf-extract", "constraint 1 — Docling is the only parser"],
      [/^\s*calamine\s*=/m, "calamine", "constraint 1 — Docling is the only parser"],
      [/^\s*docx-rs\s*=/m, "docx-rs", "constraint 1 — Docling is the only parser"],
      [/^\s*genpdf\s*=/m, "genpdf", "constraint 1 — Docling is the only parser"],
    ];
    for (const [pattern, name, why] of forbidden) {
      if (pattern.test(source)) report(`forbidden dependency: ${name}`, why);
    }
  }

  // --- 5. the updater must stay off ------------------------------------
  if (rel.endsWith("tauri.conf.json")) {
    const config = JSON.parse(source);
    if (config.plugins?.updater) {
      report("updater configured", "constraint 4 — distribution is served from the appliance");
    }
    if (config.bundle?.createUpdaterArtifacts) {
      report("createUpdaterArtifacts is true", "constraint 4");
    }
    // An air-gapped workstation cannot download the WebView2 bootstrapper,
    // so the install simply fails. This is the MyButler setting that must NOT
    // be carried over.
    const mode = config.bundle?.windows?.webviewInstallMode?.type;
    if (mode && mode !== "offlineInstaller" && mode !== "fixedRuntime") {
      report(
        `webviewInstallMode is "${mode}"`,
        "an air-gapped install cannot download WebView2; use offlineInstaller or fixedRuntime",
      );
    }
    const csp = config.app?.security?.csp ?? "";
    if (!csp) {
      report("no CSP configured", "connect-src is what blocks frontend egress at runtime");
    } else if (!/connect-src[^;]*/.test(csp)) {
      report("CSP has no connect-src", "without it the webview may connect anywhere");
    } else {
      const connect = csp.match(/connect-src([^;]*)/)[1];
      if (/https?:\/\/(?!127\.0\.0\.1|localhost|ipc\.localhost)/.test(connect)) {
        report(`CSP connect-src permits a remote origin:${connect}`, "constraint 4");
      }
    }
  }
}

walk(root);

if (violations.length > 0) {
  console.error("\nNo-egress check FAILED\n");
  for (const { rel, rule, hint } of violations) {
    console.error(`  ${rel}\n    ${rule}\n    → ${hint}\n`);
  }
  console.error(
    `${violations.length} violation${violations.length === 1 ? "" : "s"}.\n` +
      "This is a hard product constraint, not a lint preference. If you believe an\n" +
      "exception is warranted, it needs a decision from Michael, not a suppression.\n",
  );
  process.exit(1);
}

console.log("No-egress check passed.");
