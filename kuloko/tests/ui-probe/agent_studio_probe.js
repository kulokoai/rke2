/* WP-B3 probe — the Agent Studio in-app brief render (the LOCKED no-clip
 * nuance): the brief iframe must SIZE TO CONTENT (never scroll/clip
 * internally), and every trust chip inside it — classification chips,
 * freshness badges, the amber unverified-comparison chip — plus the tail
 * of the sources list must be geometrically visible, in screen AND print
 * rendering.
 *
 * Preconditions (the runner provides): PROBE_USER/PROBE_PASS hold
 * agent.run, and the user owns at least one completed run WITH a brief
 * (ideally comparative, so .unverified-chip exists). Drives the REAL
 * deployed UI: login -> /agents -> Read -> measure inside the iframe. */
const puppeteer = require("puppeteer");

const BASE = "https://query.rag.local";
const USER = process.env.PROBE_USER;
const PASS = process.env.PROBE_PASS;

(async () => {
  const browser = await puppeteer.launch({
    headless: "new",
    acceptInsecureCerts: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-certificate-errors"]
  });
  let failed = false;
  const fail = (msg) => { console.log("FAIL:", msg); failed = true; };
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    await page.goto(`${BASE}/login`, { waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForSelector("#username", { timeout: 30000 });
    await page.type("#username", USER);
    await page.type("#password", PASS);
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle2", timeout: 60000 }),
      page.click("button[type=submit]")
    ]);
    console.log("[probe] logged in, at", page.url());

    await page.goto(`${BASE}/agents`, { waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForFunction(
      () => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Read"),
      { timeout: 30000 }
    );
    await page.evaluate(() => {
      [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Read").click();
    });
    await page.waitForSelector('iframe[title="Research brief"]', { timeout: 30000 });
    // srcdoc + onLoad sizing: give the resize a moment
    await new Promise((r) => setTimeout(r, 1500));

    for (const media of ["screen", "print"]) {
      await page.emulateMediaType(media);
      const result = await page.evaluate(() => {
        const frame = document.querySelector('iframe[title="Research brief"]');
        const doc = frame?.contentDocument;
        if (!frame || !doc) return { error: "iframe or contentDocument missing" };
        const frameBox = frame.getBoundingClientRect();
        const contentH = doc.documentElement.scrollHeight;
        const items = [];
        for (const sel of [".unverified-chip", ".chip", ".fresh", "ol.sources li"]) {
          for (const el of doc.querySelectorAll(sel)) {
            const r = el.getBoundingClientRect(); // iframe-viewport coords
            items.push({
              sel,
              text: el.textContent.trim().slice(0, 40),
              w: Math.round(r.width), h: Math.round(r.height),
              clippedX: r.right > doc.documentElement.clientWidth + 1 || r.left < -1
            });
          }
        }
        const lastSource = doc.querySelector("ol.sources li:last-child");
        const lastBottom = lastSource ? lastSource.getBoundingClientRect().bottom : 0;
        return {
          frameH: Math.round(frameBox.height),
          contentH,
          sizedToContent: frameBox.height + 2 >= contentH,
          lastSourceWithinFrame: lastBottom <= frameBox.height + 2,
          chipCount: doc.querySelectorAll(".unverified-chip").length,
          items
        };
      });
      if (result.error) { fail(`[${media}] ${result.error}`); continue; }
      console.log(`[${media}] frame ${result.frameH}px, content ${result.contentH}px, ` +
        `sizedToContent=${result.sizedToContent}, unverified chips=${result.chipCount}, ` +
        `elements measured=${result.items.length}`);
      if (!result.sizedToContent) fail(`[${media}] iframe smaller than content — internal clipping possible`);
      if (!result.lastSourceWithinFrame) fail(`[${media}] sources-list tail extends past the iframe`);
      if (!result.chipCount) fail(`[${media}] no unverified-comparison chip in the rendered brief`);
      for (const item of result.items) {
        if (item.w < 6 || item.h < 6) fail(`[${media}] zero-size element ${item.sel} "${item.text}"`);
        if (item.clippedX) fail(`[${media}] horizontally clipped ${item.sel} "${item.text}"`);
      }
    }
  } finally {
    await browser.close();
  }
  console.log(failed ? "PROBE FAILED" : "PROBE PASS: in-app iframe sized to content; chips + sources visible in screen AND print");
  process.exit(failed ? 1 : 0);
})();
