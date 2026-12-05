import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const ROOT = resolve(__dirname, "../../..");

const read = (p: string) => readFileSync(resolve(SRC, p), "utf8");
const readRoot = (p: string) => readFileSync(resolve(ROOT, p), "utf8");

describe("advanced filters wiring (regression pins)", () => {
  it("chat submit includes filters when the Advanced panel has values", () => {
    const shell = read("components/chat/KulokoChatShell.tsx");
    expect(shell).toContain("advancedFiltersToRequest");
    expect(shell).toContain("filters: requestFilters");
    expect(shell).toContain("AdvancedQueryPanel");
    expect(shell).toContain("advancedToggleButton");
    // Model + top-k stay always visible; they are not hidden inside Advanced.
    expect(shell).toContain("QueryModelSelector");
    expect(shell).toContain("TopKSelector");
  });

  it("gateway accepts filters and applies them after classified_retrieve", () => {
    const gw = readRoot("backend/kuloko_api/routers/gateway.py");
    expect(gw).toContain("filters: QueryFiltersBody | None = None");
    expect(gw).toContain("apply_filters_to_points");
    expect(gw).toContain("resolve_allowed_sources");
    expect(gw).toContain("handoff[\"filters\"]");
  });

  it("date allow-list uses hidden_document_names (D4)", () => {
    const qf = readRoot("backend/kuloko_api/query_filters.py");
    expect(qf).toContain("hidden_document_names");
    expect(qf).toContain("name_hidden");
    // WP-AC3a: mechanism changed on purpose — the clearance check is "a held
    // rank" (= ANY(:ranks)), not "at or below one rank" (<= :rank).
    expect(qf).toContain("c.rank = ANY(:ranks)");
    expect(qf).not.toContain("c.rank <= :rank");
  });

  it("empty filters are omitted from the Node-RED handoff", () => {
    const gw = readRoot("backend/kuloko_api/routers/gateway.py");
    expect(gw).toContain("if has_any_filter_input(raw_filters)");
    expect(gw).toContain('handoff["filters"] = upstream_filters');
    const qf = readRoot("backend/kuloko_api/query_filters.py");
    expect(qf).toContain("def has_any_filter_input");
  });

  it("classified flow patch is idempotent and marked", () => {
    const patch = readRoot("scripts/patch-flows-advanced-filters.cjs");
    expect(patch).toContain("[advanced-filters]");
    expect(patch).toContain("clsq002adapter");
    expect(patch).toContain("fff006buildprompt");
    expect(patch).toContain("already patched");
  });
});
