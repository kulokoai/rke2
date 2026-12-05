import { afterEach, describe, expect, it } from "vitest";
import {
  formatNodeRedFetchError,
  NODE_RED_CONNECT_TIMEOUT_MS,
  NODE_RED_PROXY_TIMEOUT_MS,
  getNodeRedBaseUrl,
  nodeRedUrl
} from "@/lib/api/nodeRedProxy";

describe("nodeRedProxy", () => {
  const prev = process.env.NEXT_PUBLIC_API_BASE_URL;

  afterEach(() => {
    if (prev === undefined) {
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_API_BASE_URL = prev;
    }
  });

  it("builds query URLs from NEXT_PUBLIC_API_BASE_URL", () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = "http://node-red:1880/";
    expect(getNodeRedBaseUrl()).toBe("http://node-red:1880");
    expect(nodeRedUrl("/query")).toBe("http://node-red:1880/query");
  });

  it("uses a proxy timeout above Node-RED Ollama generate (600s)", () => {
    expect(NODE_RED_PROXY_TIMEOUT_MS).toBeGreaterThan(600_000);
  });

  it("uses a connect timeout below the headers timeout", () => {
    expect(NODE_RED_CONNECT_TIMEOUT_MS).toBeLessThan(NODE_RED_PROXY_TIMEOUT_MS);
  });

  it("formats nested fetch errors with cause and code", () => {
    const inner = Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" });
    const outer = new Error("fetch failed", { cause: inner });
    expect(formatNodeRedFetchError(outer)).toContain("fetch failed");
    expect(formatNodeRedFetchError(outer)).toContain("Headers Timeout Error");
    expect(formatNodeRedFetchError(outer)).toContain("UND_ERR_HEADERS_TIMEOUT");
  });
});
