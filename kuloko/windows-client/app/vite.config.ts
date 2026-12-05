import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Loopback-only dev server. `strictPort` so a port collision fails loudly
// rather than silently moving the app somewhere tauri.conf.json is not
// pointing.
//
// Port 1421, not Tauri's default 1420. Every Tauri project uses 1420, so the
// default collides with any other one running on the same machine — and the
// failure arrives late and misleadingly: the Rust side compiles all the way
// through (460-odd crates) before `beforeDevCommand` reports "Port 1420 is
// already in use", which reads like a stale Kuloko process rather than a
// different project entirely. Keep this in step with `devUrl` in
// src-tauri/tauri.conf.json.
//
// THE PORTED WEB UI. The main window IS the appliance's web UI: its pages and
// components are imported straight from `ui/src`, not copied, so there is one
// copy of every screen and the two cannot drift. What makes that work:
//
//   * `@/` resolves into ui/src, exactly as in the Next.js build.
//   * `next/link`, `next/navigation`, `next/image` resolve to the small
//     stand-ins in src/shell/next/ — the only Next.js APIs the client
//     components use.
//   * ONE React: the UI is written against React 18 and its dependencies
//     (radix, recharts, tanstack) are installed against ui's copy, so every
//     `react`/`react-dom` import in the bundle — this app's included — is
//     pointed at ui/node_modules. Two Reacts in one tree breaks hooks.
//   * Tailwind runs with ui's config, scanning ui/src.
//   * Static assets (self-hosted fonts, logo, landing image) come from
//     ui/public, so nothing is fetched from anywhere but the app itself.
//
// Prep is part of the Documents screen (src/prep/), swapped in through the
// `workstationPrep` seam below; its styles are scoped .kp-* and built from
// the web UI's tokens.
const UI = path.resolve(__dirname, "../../ui");
const UI_SRC = path.join(UI, "src");
const UI_NM = path.join(UI, "node_modules");
const SHELL_NEXT = path.resolve(__dirname, "src/shell/next");
const uiRequire = createRequire(path.join(UI, "package.json"));
// ui's own Tailwind config, loaded by Tailwind's loader (it handles the TS
// and the config's CommonJS `require`s), with `content` re-pointed at ui/src:
// the config's globs are relative to the directory Tailwind runs in.
const uiTailwind = uiRequire("tailwindcss/loadConfig")(path.join(UI, "tailwind.config.ts"));
// UI-08: the same build stamp the web build carries (ui/build-stamp.cjs), plus
// this app's own version, so the About box can show both.
const stamp = uiRequire("./build-stamp.cjs").buildStamp() as { id: string; date: string };
const desktopVersion = (createRequire(import.meta.url)("./package.json") as { version: string }).version;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  publicDir: path.join(UI, "public"),
  resolve: {
    alias: [
      // The Documents screen's Prep seam: null in the web UI, the Prep panel
      // here. Must precede the generic `@/` alias (first match wins).
      {
        find: /^@\/components\/upload\/workstationPrep$/,
        replacement: path.resolve(__dirname, "src/prep/workstationPrep.ts"),
      },
      // A photo dropped on the search screen: the page gets the file itself in
      // a browser; here the window takes drops, so the app hands it over.
      {
        find: /^@\/lib\/faces\/desktopPhotoDrop$/,
        replacement: path.resolve(__dirname, "src/shell/desktopPhotoDrop.ts"),
      },
      // WP-OR1: the original where it lives. Null in a browser; here the
      // Windows dialog records each picked file's path, and an original is
      // opened from the location the appliance recorded (originals.rs).
      {
        find: /^@\/lib\/originals\/desktopOriginals$/,
        replacement: path.resolve(__dirname, "src/shell/desktopOriginals.ts"),
      },
      // Which appliance: the page's origin in the web UI, the installer's
      // configured address here.
      {
        find: /^@\/lib\/applianceAddress$/,
        replacement: path.resolve(__dirname, "src/shell/applianceAddress.ts"),
      },
      { find: /^@\//, replacement: `${UI_SRC}/` },
      { find: /^next\/link$/, replacement: path.join(SHELL_NEXT, "link.tsx") },
      { find: /^next\/navigation$/, replacement: path.join(SHELL_NEXT, "navigation.ts") },
      { find: /^next\/image$/, replacement: path.join(SHELL_NEXT, "image.tsx") },
      { find: /^react-dom(\/.*)?$/, replacement: `${UI_NM}/react-dom$1` },
      { find: /^react(\/.*)?$/, replacement: `${UI_NM}/react$1` },
    ],
  },
  define: {
    // The build stamp, inlined the way next.config.ts's `env` inlines it.
    "process.env.KULOKO_BUILD_ID": JSON.stringify(stamp.id),
    "process.env.KULOKO_BUILD_DATE": JSON.stringify(stamp.date),
    "process.env.KULOKO_DESKTOP_VERSION": JSON.stringify(desktopVersion),
    // A few ui modules read server-side env vars at module scope; in the
    // browser build Next inlines them as undefined. Same here.
    "process.env": "{}",
  },
  css: {
    postcss: {
      plugins: [
        uiRequire("tailwindcss")({
          ...uiTailwind,
          content: [`${UI_SRC}/**/*.{ts,tsx}`, path.resolve(__dirname, "src/shell/**/*.{ts,tsx}")],
        }),
        uiRequire("autoprefixer"),
      ],
    },
  },
  server: {
    host: "127.0.0.1",
    port: 1421,
    strictPort: true,
    fs: { allow: [__dirname, UI] },
  },
  build: {
    target: "chrome110",
    sourcemap: false,
    rollupOptions: {
      input: path.resolve(__dirname, "index.html"),
      onwarn(warning, warn) {
        // "use client" — meaningful to Next, inert here.
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        warn(warning);
      },
    },
  },
});
