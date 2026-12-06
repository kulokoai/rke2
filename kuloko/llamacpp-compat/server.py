#!/usr/bin/env python3
"""Ollama-shaped HTTP facade in front of llama.cpp server (OpenAI-compatible).

Keeps existing Kuloko RAG callers (/api/embed, /api/embeddings, /api/generate,
/api/chat, /api/tags) working while the GPU engine is llama.cpp 1.0+.
"""
from __future__ import annotations

import json
import os
import sys
import traceback
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urljoin

LLAMACPP_URL = os.environ.get("LLAMACPP_URL", "http://127.0.0.1:8080").rstrip("/") + "/"
LISTEN_HOST = os.environ.get("COMPAT_LISTEN_HOST", "0.0.0.0")
LISTEN_PORT = int(os.environ.get("COMPAT_LISTEN_PORT", "11434"))
UPSTREAM_TIMEOUT = float(os.environ.get("COMPAT_UPSTREAM_TIMEOUT", "600"))


def _read_json(handler: BaseHTTPRequestHandler) -> Any:
    length = int(handler.headers.get("Content-Length") or "0")
    raw = handler.rfile.read(length) if length else b"{}"
    if not raw:
        return {}
    return json.loads(raw.decode("utf-8"))


def _send(handler: BaseHTTPRequestHandler, status: int, body: Any) -> None:
    data = json.dumps(body).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(data)))
    handler.end_headers()
    handler.wfile.write(data)


def _upstream(method: str, path: str, payload: dict | None = None) -> tuple[int, Any]:
    url = urljoin(LLAMACPP_URL, path.lstrip("/"))
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=UPSTREAM_TIMEOUT) as resp:
            raw = resp.read()
            if not raw:
                return resp.status, {}
            return resp.status, json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {"error": str(exc)}
        except Exception:
            body = {"error": raw.decode("utf-8", errors="replace") or str(exc)}
        return exc.code, body


def _as_list(value: Any) -> list:
    if value is None:
        return []
    if isinstance(value, list):
        return value
    return [value]


def _openai_embeddings(model: str, inputs: list[str]) -> tuple[int, dict]:
    status, body = _upstream(
        "POST",
        "/v1/embeddings",
        {"model": model, "input": inputs if len(inputs) != 1 else inputs[0]},
    )
    if status >= 400:
        return status, body if isinstance(body, dict) else {"error": body}
    rows = body.get("data") if isinstance(body, dict) else None
    embeddings = []
    if isinstance(rows, list):
        for row in sorted(rows, key=lambda r: r.get("index", 0)):
            emb = row.get("embedding")
            if isinstance(emb, list):
                embeddings.append(emb)
    return status, {"model": model, "embeddings": embeddings, "embedding": embeddings[0] if embeddings else []}


def _chat_from_generate(payload: dict) -> dict:
    prompt = payload.get("prompt") or ""
    options = payload.get("options") or {}
    out: dict[str, Any] = {
        "model": payload.get("model"),
        "messages": [{"role": "user", "content": prompt}],
        "stream": bool(payload.get("stream", False)),
    }
    if "temperature" in options:
        out["temperature"] = options["temperature"]
    if "num_predict" in options:
        out["max_tokens"] = options["num_predict"]
    if "num_ctx" in options:
        # llama.cpp accepts this via llama.cpp-specific field / inherited ctx;
        # also pass as n_ctx when supported by server extras.
        out["n_ctx"] = options["num_ctx"]
    if payload.get("format") == "json":
        out["response_format"] = {"type": "json_object"}
    return out


def _chat_from_ollama_chat(payload: dict) -> dict:
    messages_in = payload.get("messages") or []
    messages = []
    for msg in messages_in:
        if not isinstance(msg, dict):
            continue
        content = msg.get("content")
        images = msg.get("images") or []
        if images:
            parts = []
            if content:
                parts.append({"type": "text", "text": content})
            for img in images:
                if not isinstance(img, str) or not img:
                    continue
                url = img if img.startswith("data:") else f"data:image/png;base64,{img}"
                parts.append({"type": "image_url", "image_url": {"url": url}})
            messages.append({"role": msg.get("role") or "user", "content": parts})
        else:
            messages.append({"role": msg.get("role") or "user", "content": content or ""})
    options = payload.get("options") or {}
    out: dict[str, Any] = {
        "model": payload.get("model"),
        "messages": messages,
        "stream": bool(payload.get("stream", False)),
    }
    if "temperature" in options:
        out["temperature"] = options["temperature"]
    if "num_predict" in options:
        out["max_tokens"] = options["num_predict"]
    if "num_ctx" in options:
        out["n_ctx"] = options["num_ctx"]
    return out


def _ollama_generate_response(model: str, body: dict) -> dict:
    choices = body.get("choices") if isinstance(body, dict) else None
    text = ""
    if isinstance(choices, list) and choices:
        msg = choices[0].get("message") or {}
        text = msg.get("content") or choices[0].get("text") or ""
    usage = body.get("usage") if isinstance(body, dict) else {}
    return {
        "model": model,
        "response": text,
        "done": True,
        "prompt_eval_count": (usage or {}).get("prompt_tokens"),
        "eval_count": (usage or {}).get("completion_tokens"),
    }


def _ollama_chat_response(model: str, body: dict) -> dict:
    choices = body.get("choices") if isinstance(body, dict) else None
    content = ""
    if isinstance(choices, list) and choices:
        msg = choices[0].get("message") or {}
        content = msg.get("content") or ""
    usage = body.get("usage") if isinstance(body, dict) else {}
    return {
        "model": model,
        "message": {"role": "assistant", "content": content},
        "done": True,
        "prompt_eval_count": (usage or {}).get("prompt_tokens"),
        "eval_count": (usage or {}).get("completion_tokens"),
    }


def _tags() -> tuple[int, dict]:
    status, body = _upstream("GET", "/v1/models")
    if status >= 400:
        return status, body if isinstance(body, dict) else {"error": body}
    models = []
    for row in (body.get("data") or []) if isinstance(body, dict) else []:
        name = row.get("id") or row.get("name")
        if name:
            models.append({"name": name, "model": name})
    return status, {"models": models}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            if path in ("/", "/health", "/api/version"):
                _send(self, 200, {"status": "ok", "engine": "llama.cpp", "compat": "ollama"})
                return
            if path == "/api/tags":
                status, body = _tags()
                _send(self, status, body)
                return
            _send(self, 404, {"error": f"unsupported GET {path}"})
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            _send(self, 500, {"error": str(exc)})

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            payload = _read_json(self)
            if not isinstance(payload, dict):
                _send(self, 400, {"error": "JSON object required"})
                return

            if path in ("/api/embed", "/api/embeddings"):
                model = (payload.get("model") or "").strip()
                if path == "/api/embeddings":
                    inputs = _as_list(payload.get("prompt") or payload.get("input"))
                else:
                    inputs = _as_list(payload.get("input") or payload.get("prompt"))
                inputs = [str(x) for x in inputs]
                if not model or not inputs:
                    _send(self, 400, {"error": "model and input/prompt required"})
                    return
                status, body = _openai_embeddings(model, inputs)
                if path == "/api/embeddings" and status < 400:
                    # Single-vector Ollama shape preferred by query flow.
                    emb = body.get("embedding") or []
                    body = {
                        "embedding": emb,
                        "model": model,
                        "prompt_eval_count": max(1, sum(len(t) for t in inputs) // 4),
                    }
                _send(self, status, body)
                return

            if path == "/api/generate":
                model = (payload.get("model") or "").strip()
                if not model:
                    _send(self, 400, {"error": "model required"})
                    return
                status, body = _upstream("POST", "/v1/chat/completions", _chat_from_generate(payload))
                if status >= 400:
                    _send(self, status, body if isinstance(body, dict) else {"error": body})
                    return
                _send(self, 200, _ollama_generate_response(model, body))
                return

            if path == "/api/chat":
                model = (payload.get("model") or "").strip()
                if not model:
                    _send(self, 400, {"error": "model required"})
                    return
                status, body = _upstream("POST", "/v1/chat/completions", _chat_from_ollama_chat(payload))
                if status >= 400:
                    _send(self, status, body if isinstance(body, dict) else {"error": body})
                    return
                _send(self, 200, _ollama_chat_response(model, body))
                return

            _send(self, 404, {"error": f"unsupported POST {path}"})
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            _send(self, 500, {"error": str(exc)})


def main() -> None:
    server = ThreadingHTTPServer((LISTEN_HOST, LISTEN_PORT), Handler)
    print(
        f"llamacpp-compat listening on {LISTEN_HOST}:{LISTEN_PORT} -> {LLAMACPP_URL}",
        flush=True,
    )
    server.serve_forever()


if __name__ == "__main__":
    main()
