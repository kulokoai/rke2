/**
 * UI gap audit — DOC-07. A grantable slug either does something or says it
 * doesn't. source.upload.reindex is now enforced by the Retry route;
 * source.upload.delete still has no route, so the Groups picker marks it.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, p), "utf8");

describe("DOC-07 — upload slugs", () => {
  it("source.upload.reindex is required by a route (the Retry endpoint)", () => {
    const api = read("../../../backend/kuloko_api/routers/documents.py");
    expect(api).toContain('Depends(require("source.upload.reindex"))');
  });

  it("source.upload.delete is marked as not yet available, and only it", () => {
    const groups = read("../components/admin/GroupsScreen.tsx");
    expect(groups).toContain('const NOT_YET_ENFORCED = new Set(["source.upload.delete"]);');
    expect(groups).toContain("(not yet available — grants nothing today)");
    // positive control: no backend route claims the delete slug
    const routers = ["documents.py", "purge.py", "gateway.py"].map((f) =>
      read(`../../../backend/kuloko_api/routers/${f}`)
    );
    for (const src of routers) expect(src).not.toContain('require("source.upload.delete")');
  });
});
