/* WPA-3 citation-chip probe — drives the REAL deployed UI headlessly:
 * login -> ask the falcon question -> open the source drawer -> dump the
 * citation row's actual DOM + a screenshot. Read-only apart from the query
 * (normal audited query.run). */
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
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.on("console", (m) => {
      const t = m.type();
      if (t === "error" || t === "warning") console.log(`[console.${t}]`, m.text().slice(0, 300));
    });
    page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 300)));

    await page.goto(`${BASE}/login`, { waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForSelector("#username", { timeout: 30000 });
    await page.type("#username", USER);
    await page.type("#password", PASS);
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle2", timeout: 60000 }),
      page.click("button[type=submit]")
    ]);
    console.log("[probe] logged in, at", page.url());

    const composer = 'textarea[placeholder="What would you like to ask?"]';
    await page.waitForSelector(composer, { timeout: 30000 });
    await page.type(composer, "What is the amber falcon relay code?");
    await page.click(".chatComposer button[type=submit]");
    console.log("[probe] question submitted, waiting for sources pill...");

    try {
      await page.waitForSelector(".sourcesCountPill", { timeout: 180000 });
    } catch (e) {
      await page.screenshot({ path: "/work/timeout.png" });
      const body = await page.$eval("main, body", (el) => el.innerText.slice(0, 1500));
      console.log("[probe] TIMEOUT page text:", body);
      throw e;
    }
    await page.click(".sourcesCountPill");
    await page.waitForSelector(".sourceDrawer .sourceRow", { timeout: 30000 });

    const rows = await page.$$eval(".sourceDrawer .sourceRow", (els) =>
      els.map((el) => el.outerHTML)
    );
    console.log("[probe] drawer rows:");
    for (const r of rows) console.log(r);

    const chip = await page.$$eval(".sourceDrawer .sourceRow .k-chip", (els) =>
      els.map((el) => ({ cls: el.className, text: el.textContent, title: el.title }))
    );
    console.log("[probe] chips:", JSON.stringify(chip, null, 1));

    // THE assertion: every chip must sit fully inside the drawer AND the
    // viewport. This is what jsdom cannot test — the 2026-07-18 bug was
    // chips present in the DOM but clipped out of view by a non-shrinking
    // flex row (grid min-width:auto trap).
    const geo = await page.evaluate(() => {
      const drawer = document.querySelector(".sourceDrawer").getBoundingClientRect();
      return Array.from(document.querySelectorAll(".sourceDrawer .k-chip")).map((el) => {
        const r = el.getBoundingClientRect();
        return {
          text: el.textContent,
          visible: r.width > 0 && r.right <= drawer.right + 1 && r.right <= window.innerWidth
        };
      });
    });
    console.log("[probe] chip geometry:", JSON.stringify(geo));
    if (geo.length === 0 || geo.some((c) => !c.visible)) {
      throw new Error("CLIPPED OR MISSING CHIPS: " + JSON.stringify(geo));
    }
    const red = geo.find((c) => c.text === "expired/stale");
    if (!red) throw new Error("Red freshness chip absent from drawer chips: " + JSON.stringify(geo));
    console.log("[probe] PASS: freshness chip present AND fully visible");
    await page.screenshot({ path: "/work/drawer.png" });
    console.log("[probe] screenshot saved");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error("[probe] FAILED:", e);
  process.exit(1);
});
