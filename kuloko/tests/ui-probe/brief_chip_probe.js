/* WP-B2 follow-up probe — the Amber "Unverified comparison" chip in a
 * generated research brief: present, carrying its TEXT LABEL (never
 * colour-only), and GEOMETRICALLY visible — unclipped, non-zero box — in
 * BOTH screen and print rendering (the citation-chip CSS-clip lesson,
 * 2026-07-18: present in the DOM but pushed out of view).
 *
 * Usage: node brief_chip_probe.js <path-to-brief.html>
 * The brief is a static self-contained file, so no login/network is needed.
 * Exits 0 on pass, 1 on any failure. */
const puppeteer = require("puppeteer");
const path = require("path");

(async () => {
  const file = process.argv[2];
  if (!file) { console.log("usage: node brief_chip_probe.js <brief.html>"); process.exit(2); }
  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  });
  let failed = false;
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 900 });
    await page.goto("file://" + path.resolve(file), { waitUntil: "load", timeout: 30000 });
    for (const media of ["screen", "print"]) {
      await page.emulateMediaType(media);
      const chips = await page.evaluate(() => {
        const doc = document.documentElement;
        return [...document.querySelectorAll(".unverified-chip")].map((c) => {
          const r = c.getBoundingClientRect();
          const cs = getComputedStyle(c);
          return {
            text: c.textContent.trim(),
            w: Math.round(r.width), h: Math.round(r.height),
            left: Math.round(r.left), right: Math.round(r.right),
            clippedRight: r.right > doc.clientWidth + 1,
            clippedLeft: r.left < -1,
            display: cs.display, visibility: cs.visibility,
            overflowHiddenAncestor: (() => {
              for (let el = c.parentElement; el; el = el.parentElement) {
                const s = getComputedStyle(el);
                if ((s.overflow === "hidden" || s.overflowX === "hidden") &&
                    el.getBoundingClientRect().right < r.right) return true;
              }
              return false;
            })(),
          };
        });
      });
      console.log(`[${media}] ${chips.length} chip(s):`, JSON.stringify(chips));
      if (!chips.length) { console.log(`FAIL[${media}]: no .unverified-chip in DOM`); failed = true; continue; }
      for (const c of chips) {
        if (c.w < 20 || c.h < 8) { console.log(`FAIL[${media}]: chip box too small`, c.w, "x", c.h); failed = true; }
        if (c.clippedRight || c.clippedLeft || c.overflowHiddenAncestor) { console.log(`FAIL[${media}]: chip clipped out of view`); failed = true; }
        if (c.display === "none" || c.visibility === "hidden") { console.log(`FAIL[${media}]: chip hidden`); failed = true; }
        if (!/unverified\s+comparison/i.test(c.text)) { console.log(`FAIL[${media}]: chip lacks its text label:`, c.text); failed = true; }
      }
    }
  } finally {
    await browser.close();
  }
  console.log(failed ? "PROBE FAILED" : "PROBE PASS: chip present, labelled, unclipped in screen AND print");
  process.exit(failed ? 1 : 0);
})();
