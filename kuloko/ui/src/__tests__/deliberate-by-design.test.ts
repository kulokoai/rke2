/**
 * WP-UX6-ζ — THE DELIBERATE-BY-DESIGN REGISTER, asserted byte-identical.
 *
 * `docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ lists eight behaviours that read
 * as usability defects and are load-bearing anti-oracles. WP-UX6 is a
 * COHERENCE PASS over the interface, and a coherence pass is the single most
 * likely thing to quietly tidy one of them away — that is precisely why this
 * file exists and why it names each item by its register number.
 *
 * WHAT MAKES THESE DIFFERENT FROM STYLE: each one is the ABSENCE of
 * information, or a wording chosen so that a refusal is indistinguishable
 * from a thing not existing (D4). "Improving" any of them turns the interface
 * into an oracle: a way to learn that a document, compartment or clearance
 * exists without being entitled to it.
 *
 * IF YOU ARE HERE BECAUSE THIS FILE WENT RED: do not adjust the assertion.
 * The assertion is the specification. Something in a UI pass changed a
 * security property, and the change is the bug.
 *
 * Items 6 and 7 are also covered by `honest-copy.test.ts` (WP-UX2.1a δ).
 * That duplication is deliberate — the register is worth stating in one
 * place, whole, rather than scattered across the WP that happened to touch
 * each item.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const API = resolve(__dirname, "../../../backend/kuloko_api");

const read = (p: string) => readFileSync(resolve(SRC, p), "utf8");
const readApi = (p: string) => readFileSync(resolve(API, p), "utf8");

/** Strip comments: a comment EXPLAINING an anti-oracle must not satisfy an
 *  assertion about the rendered behaviour, and must not trip a prohibition
 *  either. Every check below runs against code only. */
function codeOnly(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("WP-UX6-ζ — register item 1: the absent upload cue", () => {
  it("renders NOTHING when the server sent no cue data", () => {
    // UX1-γ. A re-upload that inherited a compartment the actor may not name
    // arrives byte-identical to a fresh uncompartmented upload: the server
    // sends no decoration, and this component must render nothing for it. A
    // "some detail is hidden" cue would be a filename-probe oracle.
    const src = codeOnly(read("components/upload/UploadCue.tsx"));
    expect(src).toContain("if (!cue) return null;");
  });

  it("never explains that something was withheld", () => {
    const src = codeOnly(read("components/upload/UploadCue.tsx"));
    for (const leak of [
      "not entitled",
      "hidden",
      "cannot see",
      "can't see",
      "no access",
      "restricted"
    ]) {
      expect(src.toLowerCase()).not.toContain(leak);
    }
  });
});

describe("WP-UX6-ζ — register item 2: the compartment picker omits without explanation", () => {
  it("offers no count, no hint, and no 'some options hidden' text", () => {
    // C2-β: the picker lists only assignable compartments. Saying that
    // others exist is the leak — the omission IS the security property.
    const src = codeOnly(read("components/upload/IngestPanel.tsx")).toLowerCase();
    for (const leak of [
      "options hidden",
      "some compartments",
      "not shown",
      "more compartments",
      "hidden from you",
      "you cannot assign"
    ]) {
      expect(src).not.toContain(leak);
    }
  });
});

describe("WP-UX6-ζ — register item 3: the register's silent empty state", () => {
  it("never says how many documents were withheld", () => {
    // C2.1: absence only. A count of hidden rows is a count oracle, and the
    // WP-UX6 dashboard is the newest place that could have introduced one.
    const files = [
      "components/data/DocumentRegister.tsx",
      "components/dashboard/ApplianceDashboard.tsx"
    ];
    for (const f of files) {
      let src: string;
      try {
        src = codeOnly(read(f)).toLowerCase();
      } catch {
        continue; // register component may live elsewhere; dashboard is the point
      }
      for (const leak of [
        "documents hidden",
        "hidden from you",
        "not visible to you",
        "withheld",
        "filtered out"
      ]) {
        expect(src).not.toContain(leak);
      }
    }
  });

  it("the dashboard's corpus figures come from the register, never a raw count", () => {
    // The guarded totals are the ONLY honest source: they sit behind the
    // clearance guard and the C2.1 compartment guard. A dashboard-specific
    // count(*) would report the whole corpus to a partially-entitled caller.
    const src = codeOnly(read("components/dashboard/ApplianceDashboard.tsx"));
    expect(src).toContain("getRegisterTotals");
    const api = codeOnly(readApi("routers/dashboard.py"));
    // The dashboard endpoint must not learn to count documents or vectors.
    expect(api).not.toMatch(/FROM\s+ingest_files/i);
    expect(api).not.toMatch(/FROM\s+ingest_file_chunks/i);
    expect(api).not.toMatch(/FROM\s+document_classifications/i);
  });
});

describe("WP-UX6-ζ — register item 4: identical refusal bodies", () => {
  it("every document refusal is the same 404 body", () => {
    // WP1a-5 / C6.1 / C6.2. A distinguishable refusal IS the oracle: 403
    // says 'it exists and you may not', 404 says nothing at all. Purge,
    // download, provenance and governance must be indistinguishable.
    for (const f of ["routers/documents.py", "routers/purge.py"]) {
      const src = readApi(f);
      const refusals = src.match(/status_code=404, detail="[^"]*"/g) ?? [];
      expect(refusals.length).toBeGreaterThan(0);
      for (const r of refusals) {
        // Only two bodies exist, and neither reveals why.
        expect(r).toMatch(/detail="(document not found|compartment not found)"/);
      }
    }
  });

  it("the COMPARTMENT gate answers 404, never 403", () => {
    // The distinction that matters, and it is not "no 403 anywhere":
    //
    //   403 "document above clearance"  is CORRECT. The classification
    //       ladder is public and hierarchical; telling someone a document
    //       sits above their clearance reveals nothing they could not infer.
    //
    //   the compartment gate must answer 404, because compartment
    //       membership is orthogonal and EXISTENCE is the secret (WP-C1 D4).
    //       A 403 there would confirm the document exists.
    //
    // So: assert that every refusal citing a compartment is a 404, and that
    // no 403 anywhere cites a compartment.
    for (const f of ["routers/documents.py", "routers/purge.py"]) {
      const src = readApi(f);
      expect(src).not.toMatch(/status_code=403,\s*detail="[^"]*compartment[^"]*"/i);
    }
    // And the download handler's compartment branch specifically resolves to
    // the same body as a genuine miss.
    const dl = readApi("routers/documents.py");
    expect(dl).toContain('"compartment not covered"');
    const afterCompartmentAudit = dl.slice(dl.indexOf('"compartment not covered"'));
    expect(afterCompartmentAudit).toMatch(
      /raise HTTPException\(status_code=404, detail="document not found"\)/
    );
  });
});

describe("WP-UX6-ζ — register item 5: Deploy is visible but disabled", () => {
  it("is present, disabled, and says execution is not yet available", () => {
    // W1's honest stub. Hiding it (pretending the feature is absent) and
    // faking success are both worse than an honest disabled control.
    const src = read("components/workflows/WorkflowBuilderScreen.tsx");
    expect(src).toContain("execution not yet available");
    expect(src).toContain(
      "Workflow execution is not yet available — definitions can be authored and saved, but nothing runs yet."
    );
  });
});

describe("WP-UX6-ζ — register items 6 and 7: the locked wordings", () => {
  const ingest = () => read("components/upload/IngestPanel.tsx");

  it("item 6 — UX1-β, byte-identical, and specifically never 'failed'", () => {
    expect(ingest()).toContain(
      "No extractable text — this document won't be searchable."
    );
    // The wording must not drift toward an error: nothing failed. The
    // document simply has no text layer.
    expect(ingest()).not.toContain("No extractable text — this document failed");
  });

  it("item 7 — UX1-δ, 'No compartment change' and deliberately not 'None'", () => {
    const src = ingest();
    expect(src).toContain('<option value="">No compartment change</option>');
    expect(src).not.toContain('<option value="">None</option>');
  });
});

describe("WP-UX6-ζ — register item 8: no contextual help explaining compartments", () => {
  it("no compartment control carries an explanation of the access model", () => {
    // Explaining the model to someone outside it is an oracle by another
    // route. Copy may explain what the CONTROL does; it must never explain
    // what compartments ARE, who is in one, or why one is missing.
    const src = codeOnly(read("components/upload/IngestPanel.tsx")).toLowerCase();
    for (const leak of [
      "a compartment is a",
      "compartments are groups",
      "need-to-know",
      "who can see",
      "members of this compartment are",
      "learn more about compartments"
    ]) {
      expect(src).not.toContain(leak);
    }
  });
});

describe("WP-UX6-ζ — the register is complete", () => {
  it("all eight items are asserted in this file", () => {
    // A guard against the register being silently shortened: if an item is
    // removed from the suite, this count is what notices.
    const self = readFileSync(__filename, "utf8");
    const items = new Set(self.match(/register items? (\d)(?: and (\d))?/g) ?? []);
    const numbers = new Set<string>();
    for (const m of items) for (const d of m.match(/\d/g) ?? []) numbers.add(d);
    expect([...numbers].sort()).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
  });
});
