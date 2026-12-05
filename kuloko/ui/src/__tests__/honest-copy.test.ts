/**
 * WP-UX2.1a acceptance lines 6 (γ) and 7 (δ), as permanent greps.
 *
 * These are cheap and they never stop being worth running:
 *
 *   γ — no `kubectl` / `deploy.sh` / `namespace rag` / `-n rag` in a
 *       user-facing string, and the replacement copy names no internal
 *       infrastructure at all (not `docker compose` either — swapping one
 *       stale runbook line for another was the explicit trap in the brief).
 *
 *   δ — the locked wordings from WP-UX1 are byte-identical. Several of the
 *       entries in `WP-UX2_DesignAudit_Kickoff.md` §3-δ look like defects and a
 *       tidy-up pass will want to normalise them. They are load-bearing
 *       anti-oracles. This test is what stops that.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__" || entry === "node_modules") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const FILES = walk(SRC);
const rel = (f: string) => f.slice(SRC.length + 1);

/**
 * Strip comments so a note ABOUT the old copy is not mistaken for the copy.
 * `lib/chat/historyLimits.ts` legitimately mentions `deploy.sh` in a header
 * comment describing where a build-time constant comes from — that is a
 * developer note, not something a records officer ever sees.
 */
function codeOnly(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/**
 * WP-UX5 (UX5-ε) EMPTIED THIS. It used to hold
 * `lib/api/queryStreamClient.ts`, whose two user-facing stream-failure strings
 * named `./auto/deploy.sh`, told the user to read "node-red and ollama **pod**
 * logs" (`pod` being K3s vocabulary for a stack where K3s is disabled), and
 * were escalated rather than fixed because the file is on
 * `WP-UX2_DesignAudit_Kickoff.md` §3-β's OUT-OF-SCOPE list.
 *
 * Mub ruled on that escalation for WP-UX5: the exclusion protects the **401
 * interceptor's logic** (UX1-ε's single choke point), not error copy that
 * happens to live in the same file. The two strings are gone; the operational
 * detail moved to `console.warn`, as `3100f75` does on the dashboard.
 *
 * THE SET IS NOW EMPTY, AND THE SPEC BELOW IS INVERTED to assert that no file
 * matches at all. Re-adding an entry here is re-opening a hole: an allowlist
 * that is invisible is how "we grepped and it was clean" becomes untrue.
 */
const ESCALATED = new Set<string>([]);

describe("WP-UX2.1a γ — no infrastructure detail in user-facing copy", () => {
  const OPS = /kubectl|deploy\.sh|namespace rag|-n rag/i;

  it("acceptance line 6: no kubectl / deploy.sh / rag-namespace strings", () => {
    const offenders = FILES.filter((f) => !ESCALATED.has(rel(f)))
      .filter((f) => OPS.test(codeOnly(readFileSync(f, "utf8"))))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("WP-UX5 ε: the allowlist is EMPTY and no file matches at all", () => {
    // Inverted from "the escalated file is still exactly one file". The
    // previous form asserted hits === [...ESCALATED]; with the set emptied it
    // asserts the honest thing: the grep returns nothing, anywhere.
    expect([...ESCALATED]).toEqual([]);
    const hits = FILES.filter((f) => OPS.test(codeOnly(readFileSync(f, "utf8")))).map(rel);
    expect(hits).toEqual([]);
  });

  it("WP-UX5 ε: the stream-failure replacement copy names no infrastructure", () => {
    const src = readFileSync(resolve(SRC, "lib/api/queryStreamClient.ts"), "utf8");
    const rendered = codeOnly(src);
    for (const infra of [
      "kubectl", "docker compose", "deploy.sh", "git pull",
      "Node-RED", "node-red", "ollama", "Ollama", "pod logs"
    ]) {
      expect(rendered).not.toContain(infra);
    }
    // ...and it still tells the user something useful.
    expect(rendered).toContain("contact your Kuloko administrator");
  });

  it("the dashboard replacement copy names no infrastructure of any kind", () => {
    const src = readFileSync(resolve(SRC, "components/chat/KulokoChatShell.tsx"), "utf8");
    // Only the rendered strings — the code comments deliberately record what
    // the old copy said and why it went.
    const rendered = src
      .split("\n")
      .filter((l) => /dashboardWarning|Dashboard output is unavailable/.test(l) || /contact your Kuloko administrator/.test(l))
      .join("\n");
    expect(rendered).toContain("Dashboard output is unavailable");
    expect(rendered).toContain("contact your Kuloko administrator");
    for (const infra of ["kubectl", "docker compose", "Node-RED", "Ollama", "deploy.sh", "git pull"]) {
      expect(rendered).not.toContain(infra);
    }
  });
});

describe("WP-UX2.1a δ — the locked wordings are byte-identical", () => {
  const ingest = () =>
    readFileSync(resolve(SRC, "components/upload/IngestPanel.tsx"), "utf8");

  it("UX1-β: the no-extractable-text wording is verbatim", () => {
    expect(ingest()).toContain(
      "No extractable text — this document won't be searchable."
    );
  });

  it("UX1-δ: \"No compartment change\" is verbatim", () => {
    expect(ingest()).toContain("No compartment change");
  });

  it("UX2.1a changed nothing in the carved-out upload surfaces", () => {
    // §3-β puts UploadCue and IngestPanel out of scope entirely: the ABSENT
    // upload cue for a non-entitled inherited tag is the security property.
    // If β ever grows into these files, this is the tripwire.
    for (const f of ["components/upload/IngestPanel.tsx", "components/upload/UploadCue.tsx"]) {
      expect(readFileSync(resolve(SRC, f), "utf8")).not.toContain("useDirtyState");
    }
  });
});
