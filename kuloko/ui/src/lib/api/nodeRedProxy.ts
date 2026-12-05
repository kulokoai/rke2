import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { URL } from "node:url";

const DEFAULT_NODE_RED_URL = "http://localhost:1880";

/**
 * Node-RED does not send response headers until the full pipeline finishes
 * unless the flows streaming patch is active (Accept: text/event-stream).
 * Ollama generate is configured for up to 600s; Traefik uses 660s. Node's
 * built-in fetch uses undici with a default headersTimeout of 300s, which
 * surfaces as "fetch failed" / 502 from the BFF after ~5 minutes.
 *
 * This module uses node:http(s) directly so timeouts are reliable in the
 * Next.js production bundle (undici Agent dispatchers are not always honored
 * when webpack bundles route handlers).
 */
export const NODE_RED_PROXY_TIMEOUT_MS = 660_000;
export const NODE_RED_CONNECT_TIMEOUT_MS = 60_000;

export interface NodeRedFetchInit {
  method?: string;
  headers?: HeadersInit;
  body?: string | Buffer | Uint8Array | null;
  cache?: RequestCache;
  signal?: AbortSignal | null;
}

type SystemError = Error & {
  code?: string;
  errno?: number;
  syscall?: string;
  address?: string;
  port?: number;
  cause?: unknown;
};

export function getNodeRedBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_API_BASE_URL || DEFAULT_NODE_RED_URL).replace(/\/$/, "");
}

export function nodeRedUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${getNodeRedBaseUrl()}${normalized}`;
}

/** Flatten fetch/undici/system errors into a single diagnostic string. */
export function formatNodeRedFetchError(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }

  const parts: string[] = [];
  let current: unknown = error;
  let depth = 0;

  while (current instanceof Error && depth < 6) {
    const sys = current as SystemError;
    const detail = [sys.message];
    if (sys.code) detail.push(`code=${sys.code}`);
    if (sys.errno !== undefined) detail.push(`errno=${sys.errno}`);
    if (sys.syscall) detail.push(`syscall=${sys.syscall}`);
    if (sys.address) detail.push(`address=${sys.address}`);
    if (sys.port !== undefined) detail.push(`port=${sys.port}`);
    parts.push(detail.join(" "));
    current = sys.cause;
    depth += 1;
  }

  return parts.join(" | cause: ");
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;

  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }

  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      out[key] = value;
    }
    return out;
  }

  return { ...headers };
}

function normalizeBody(body: NodeRedFetchInit["body"]): Buffer | undefined {
  if (body == null) return undefined;
  if (typeof body === "string") return Buffer.from(body);
  return Buffer.from(body);
}

/** Server-side fetch to Node-RED with timeouts aligned to the RAG query pipeline. */
export function fetchNodeRed(path: string, init: NodeRedFetchInit = {}): Promise<Response> {
  const targetUrl = nodeRedUrl(path);
  const url = new URL(targetUrl);
  const transport = url.protocol === "https:" ? https : http;
  const headers = normalizeHeaders(init.headers);
  const body = normalizeBody(init.body);

  if (body && !headers["Content-Length"] && !headers["content-length"]) {
    headers["Content-Length"] = String(body.length);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let headersTimer: NodeJS.Timeout | undefined;
    let connectTimer: NodeJS.Timeout | undefined;
    let abortListener: (() => void) | undefined;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      if (headersTimer) clearTimeout(headersTimer);
      if (connectTimer) clearTimeout(connectTimer);
      if (abortListener && init.signal) {
        init.signal.removeEventListener("abort", abortListener);
      }
      reject(error);
    };

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: init.method ?? "GET",
        headers
      },
      (res) => {
        if (headersTimer) clearTimeout(headersTimer);

        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value == null) continue;
          if (Array.isArray(value)) {
            for (const entry of value) responseHeaders.append(key, entry);
          } else {
            responseHeaders.set(key, value);
          }
        }

        res.setTimeout(NODE_RED_PROXY_TIMEOUT_MS, () => {
          req.destroy(
            new Error(`Node-RED body timeout after ${NODE_RED_PROXY_TIMEOUT_MS}ms (${targetUrl})`)
          );
        });

        const webBody = Readable.toWeb(res) as ReadableStream<Uint8Array>;
        settled = true;
        if (connectTimer) clearTimeout(connectTimer);
        if (abortListener && init.signal) {
          init.signal.removeEventListener("abort", abortListener);
        }

        resolve(
          new Response(webBody, {
            status: res.statusCode ?? 502,
            statusText: res.statusMessage,
            headers: responseHeaders
          })
        );
      }
    );

    headersTimer = setTimeout(() => {
      req.destroy(
        new Error(`Node-RED headers timeout after ${NODE_RED_PROXY_TIMEOUT_MS}ms (${targetUrl})`)
      );
    }, NODE_RED_PROXY_TIMEOUT_MS);

    connectTimer = setTimeout(() => {
      req.destroy(
        new Error(`Node-RED connect timeout after ${NODE_RED_CONNECT_TIMEOUT_MS}ms (${targetUrl})`)
      );
    }, NODE_RED_CONNECT_TIMEOUT_MS);

    req.setTimeout(NODE_RED_PROXY_TIMEOUT_MS, () => {
      req.destroy(
        new Error(`Node-RED socket timeout after ${NODE_RED_PROXY_TIMEOUT_MS}ms (${targetUrl})`)
      );
    });

    req.on("socket", (socket) => {
      socket.once("connect", () => {
        if (connectTimer) clearTimeout(connectTimer);
      });
    });

    req.on("error", (error) => {
      fail(error instanceof Error ? error : new Error(String(error)));
    });

    if (init.signal) {
      if (init.signal.aborted) {
        fail(new Error("Aborted"));
        return;
      }
      abortListener = () => {
        req.destroy(new Error("Aborted"));
      };
      init.signal.addEventListener("abort", abortListener, { once: true });
    }

    req.on("close", () => {
      if (!settled) {
        fail(new Error(`Node-RED connection closed before response headers (${targetUrl})`));
      }
    });

    if (body) req.write(body);
    req.end();
  });
}
