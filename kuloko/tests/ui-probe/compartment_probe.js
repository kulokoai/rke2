/* WP-C2 probe — the compartment surfaces on /documents, at rendered-pixel
 * level (jsdom cannot prove visibility or absence-of-pixels):
 *
 *   PROBE_MODE=tagger   documents.compartment, member of ia-case-kestrel ONLY
 *     -> upload selector VISIBLE (real geometry), options exactly
 *        None + Kestrel; Compartment editor column present; editor opens and
 *        shows Current/set/clear; the string "Heron" appears NOWHERE on the
 *        page (C2-beta no-oracle: a name you're not entitled to must not
 *        reach the pixels).
 *   PROBE_MODE=manager  documents.compartment + compartments.manage
 *     -> selector lists BOTH Kestrel and Heron (managers see all active).
 *   PROBE_MODE=none     no documents.compartment
 *     -> no selector, no Compartment column, and NEITHER compartment name
 *        anywhere in the rendered page.
 *
 * Run per README with PROBE_USER/PROBE_PASS from tests/wpc2_compartment_setup.py.
 * Writes compartment_<mode>.png beside the script. */
const puppeteer = require("puppeteer");

const BASE = "https://query.rag.local";
const USER = process.env.PROBE_USER;
const PASS = process.env.PROBE_PASS;
const MODE = process.env.PROBE_MODE || "tagger";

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
    console.log("[probe] logged in as", USER, "mode", MODE);

    await page.goto(`${BASE}/documents`, { waitUntil: "networkidle2", timeout: 60000 });
    // register + pickers load async; settle
    await new Promise((r) => setTimeout(r, 2500));

    const state = await page.evaluate(() => {
      const sel = document.querySelector("#ingest-compartment");
      const box = sel ? sel.getBoundingClientRect() : null;
      const options = sel ? [...sel.querySelectorAll("option")].map((o) => o.textContent.trim()) : [];
      const headers = [...document.querySelectorAll("th")].map((t) => t.textContent.trim());
      const body = document.body.innerText;
      // The no-oracle contract is about COMPARTMENT names — the label and
      // key strings the C2 surfaces emit. Document FILENAMES that happen to
      // contain the same word (IA_Case_Kestrel_Brief.txt in the register)
      // are register content, out of C2 scope (register surfacing is C5).
      const kestrelName = body.includes("IA Case — Kestrel") || body.includes("ia-case-kestrel");
      const heronName = body.includes("IA Case — Heron") || body.includes("ia-case-heron");
      return {
        selectorPresent: !!sel,
        selectorVisible: !!box && box.width > 40 && box.height > 10,
        options,
        hasCompartmentColumn: headers.includes("Compartment"),
        mentionsKestrel: kestrelName,
        mentionsHeron: heronName,
        // WP-C2.1: the FILENAME is the enumeration leak the first probe
        // missed — after the register filter, a non-member page must not
        // contain it anywhere (row, events feed, count); a member's must.
        fixtureFilename: body.includes("IA_Case_Kestrel_Brief"),
      };
    });
    console.log("[probe] state:", JSON.stringify(state));

    if (MODE === "tagger") {
      if (!state.selectorVisible) fail("upload compartment selector missing/zero-size for a slug-holder");
      if (!state.options.some((o) => o.includes("Kestrel"))) fail("member compartment (Kestrel) not offered");
      if (!state.options.some((o) => o.startsWith("None"))) fail("default None option missing (D8)");
      if (state.options.length !== 2) fail(`expected exactly None+Kestrel, got: ${state.options.join(" | ")}`);
      if (state.mentionsHeron) fail("NO-ORACLE BREACH: non-membership compartment name 'Heron' rendered");
      if (!state.hasCompartmentColumn) fail("Compartment editor column missing for a slug-holder");
      // open the editor on the Blue File row and check its pieces render
      const opened = await page.evaluate(() => {
        const row = [...document.querySelectorAll("tbody tr")]
          .find((tr) => tr.textContent.includes("Blue File.txt"));
        if (!row) return "no Blue File.txt row";
        const btn = [...row.querySelectorAll("button")]
          .find((b) => b.textContent.trim() === "Compartment");
        if (!btn) return "no Compartment button on the row";
        btn.click();
        return null;
      });
      if (opened) fail(opened);
      else {
        await new Promise((r) => setTimeout(r, 1200));
        const editor = await page.evaluate(() => {
          const cell = [...document.querySelectorAll("td")]
            .find((td) => td.textContent.includes("Current:"));
          if (!cell) return { error: "editor row did not open" };
          const r = cell.getBoundingClientRect();
          const select = cell.querySelector("select");
          return {
            visible: r.width > 100 && r.height > 20,
            hasSelect: !!select,
            options: select ? [...select.querySelectorAll("option")].map((o) => o.textContent.trim()) : [],
            text: cell.textContent.slice(0, 120),
          };
        });
        if (editor.error) fail(editor.error);
        else {
          console.log("[probe] editor:", JSON.stringify(editor));
          if (!editor.visible) fail("editor row present but zero-size");
          if (!editor.hasSelect) fail("editor has no set/clear select");
          if (!editor.options.some((o) => o.includes("None"))) fail("editor missing None (clear) option");
          if (editor.options.some((o) => o.includes("Heron"))) fail("NO-ORACLE BREACH: Heron in editor options");
        }
      }
    } else if (MODE === "manager") {
      if (!state.selectorVisible) fail("upload compartment selector missing for manager");
      if (!state.options.some((o) => o.includes("Kestrel")) ||
          !state.options.some((o) => o.includes("Heron")))
        fail(`manager should see all active compartments, got: ${state.options.join(" | ")}`);
    } else { // none
      if (state.selectorPresent) fail("selector rendered for a user without documents.compartment");
      if (state.hasCompartmentColumn) fail("Compartment column rendered without the slug");
      if (state.mentionsKestrel || state.mentionsHeron)
        fail("NO-ORACLE BREACH: compartment name rendered for non-holder");
      if (state.fixtureFilename)
        fail("ENUMERATION LEAK (WP-C2.1): compartmented doc's FILENAME rendered for a non-member");
    }
    if (MODE === "tagger" && !state.fixtureFilename)
      fail("member's register is missing the fixture row (over-block, D3-adjacent)");

    await page.screenshot({ path: `/work/compartment_${MODE}.png`, fullPage: true });
  } finally {
    await browser.close();
  }
  console.log(failed ? "PROBE FAILED" : `PROBE PASS (${MODE})`);
  process.exit(failed ? 1 : 0);
})();
