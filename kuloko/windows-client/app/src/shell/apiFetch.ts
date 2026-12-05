/**
 * The web UI's network, inside the app.
 *
 * Every ui module talks to the appliance with `fetch("/api/...")` — relative,
 * same-origin, cookie-authenticated, exactly as a browser behind Caddy would.
 * Here the page's origin is the app, so this replaces `window.fetch` with a
 * version that sends `/api/*` through the Rust `api_fetch` command — the one
 * network chokepoint (src-tauri/src/api_proxy.rs) — and builds a real
 * `Response` from what comes back. The ui code cannot tell the difference,
 * which is the point: not one ui file changed to make this work.
 *
 * Anything that is NOT `/api/*` goes to the original fetch, which can only
 * reach the app's own bundled assets — the CSP permits nothing else.
 *
 * The body STREAMS: the chat answer is a server-sent stream read with
 * `response.body.getReader()`, so chunks are enqueued as they arrive.
 */

import { Channel, invoke } from "@tauri-apps/api/core";

type Frame =
  | { type: "head"; status: number; headers: [string, string][] }
  | { type: "end" }
  | { type: "error"; message: string };

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

function toBase64(bytes: Uint8Array): string {
  let s = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    s += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(s);
}

function apiPath(input: RequestInfo | URL): string | null {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let url: URL;
  try {
    url = new URL(raw, window.location.href);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  return url.pathname.startsWith("/api/") ? url.pathname + url.search : null;
}

/**
 * Bodies above this go to Rust in raw pieces (`api_upload_chunk`) and stream
 * to the appliance; below it, as one base64 argument, as always. One base64
 * string cannot carry a large file: the WebView's longest string is ~537
 * million characters, so a 707 MB runtime piece (943 million in base64)
 * failed in the page, before anything was sent, as "The upload failed."
 */
const STREAM_ABOVE = 16 * 1024 * 1024;
const PIECE = 4 * 1024 * 1024;

/** Feed a large body to Rust, piece by piece. Each call waits while the wire
 *  is behind, so the page never runs ahead of the appliance. Stops quietly
 *  when Rust says the request is over: its answer (or its error) arrives
 *  through `api_fetch`, not here. */
async function sendPieces(id: number, blob: Blob): Promise<void> {
  const headers = { "x-kuloko-upload": String(id) };
  try {
    for (let at = 0; at < blob.size; at += PIECE) {
      const bytes = new Uint8Array(await blob.slice(at, at + PIECE).arrayBuffer());
      await invoke("api_upload_chunk", bytes, { headers });
    }
    await invoke("api_upload_chunk", new Uint8Array(0), {
      headers: { ...headers, "x-kuloko-upload-end": "1" },
    });
  } catch {
    // The request ended first; make sure Rust drops its end too.
    await invoke("api_upload_chunk", new Uint8Array(0), {
      headers: { ...headers, "x-kuloko-upload-abort": "1" },
    }).catch(() => {});
  }
}

async function viaAppliance(path: string, request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  // `new Request(url, { body: formData })` has already serialised a FormData
  // body to multipart and set the boundary in Content-Type, so uploads need
  // no special case. As a Blob it is not read yet: the size is known without
  // holding the file, which decides how it travels.
  const blob = method === "GET" || method === "HEAD" ? null : await request.blob();
  const streamed = blob !== null && blob.size > STREAM_ABOVE;
  const body = blob && !streamed ? new Uint8Array(await blob.arrayBuffer()) : null;
  const upload = streamed ? await invoke<number>("api_upload_open") : null;
  const headers: [string, string][] = [];
  request.headers.forEach((value, name) => headers.push([name, value]));

  return new Promise<Response>((resolve, reject) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    let settled = false;
    let done = false;

    const onAbort = () => {
      if (done) return;
      done = true;
      const err = new DOMException("The operation was aborted.", "AbortError");
      if (!settled) {
        settled = true;
        reject(err);
      } else {
        try {
          controller.error(err);
        } catch {
          /* already closed */
        }
      }
    };
    if (request.signal.aborted) return onAbort();
    request.signal.addEventListener("abort", onAbort, { once: true });

    const channel = new Channel<Frame | ArrayBuffer | number[]>();
    channel.onmessage = (msg) => {
      if (done) return;
      if (msg instanceof ArrayBuffer || Array.isArray(msg)) {
        controller.enqueue(new Uint8Array(msg));
        return;
      }
      if (msg.type === "head") {
        settled = true;
        resolve(
          new Response(NULL_BODY.has(msg.status) || method === "HEAD" ? null : stream, {
            status: msg.status,
            headers: msg.headers,
          }),
        );
      } else if (msg.type === "end") {
        done = true;
        controller.close();
      } else {
        done = true;
        // The shape a browser gives a network failure: a TypeError.
        const err = new TypeError(msg.message);
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          controller.error(err);
        }
      }
    };

    invoke("api_fetch", {
      request: {
        method,
        path,
        headers,
        body_b64: body && body.length > 0 ? toBase64(body) : null,
        body_upload: upload,
        body_length: streamed ? blob.size : null,
      },
      onEvent: channel,
    }).catch((e) => {
      // The command never ran far enough to read the body: release the
      // pieces still waiting for it, or sendPieces would wait for ever.
      if (upload !== null) {
        void invoke("api_upload_chunk", new Uint8Array(0), {
          headers: { "x-kuloko-upload": String(upload), "x-kuloko-upload-abort": "1" },
        }).catch(() => {});
      }
      if (!settled) {
        settled = true;
        reject(new TypeError(String(e)));
      }
    });
    // After api_fetch is on its way: it takes the receiving end, and pieces
    // queue (a couple at most) until it does.
    if (upload !== null && blob) void sendPieces(upload, blob);
  });
}

/**
 * An appliance API request made by the app's OWN code (rather than by a ui
 * module calling `fetch`). Same chokepoint, named explicitly, so the app's
 * source never calls `fetch` itself — scripts/check-no-egress.mjs holds it to
 * that.
 */
export function applianceRequest(path: string, init?: RequestInit): Promise<Response> {
  if (!path.startsWith("/api/")) return Promise.reject(new TypeError("not an appliance API path"));
  return viaAppliance(path, new Request(new URL(path, window.location.origin), init));
}

export function installApiFetch() {
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = apiPath(input);
    if (path === null) return original(input, init);
    const request =
      input instanceof Request
        ? new Request(input, init)
        : new Request(new URL(path, window.location.origin), init);
    return viaAppliance(path, request);
  };
}
