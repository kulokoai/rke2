#!/usr/bin/env python3
"""Apply single-stack patches to appliance/ragtiny.json (same logic as patch-flows-single-stack.cjs)."""

from __future__ import annotations

import json
from pathlib import Path

FLOWS_PATH = Path(__file__).resolve().parent.parent / "appliance" / "ragtiny.json"
MARKER = "[single-stack]"


def find_node(flows: list, node_id: str):
    return next((n for n in flows if n.get("id") == node_id), None)


def patch_upload_route(node) -> bool:
    if not node or MARKER in node.get("func", ""):
        return False
    anchor = (
        "const targetIsCode = isCode || isCodeExt;\n\n"
        "const pendingDir = targetIsCode ? '/mnt/data/shared/rag-files/pending-code' "
        ": '/mnt/data/shared/rag-files/pending';"
    )
    if anchor not in node["func"]:
        return False
    node["func"] = node["func"].replace(
        anchor,
        "// [single-stack] all uploads use the general pending queue\n"
        "const targetIsCode = false;\n\n"
        "const pendingDir = '/mnt/data/shared/rag-files/pending';",
    )
    node["name"] = "route landing (general)"
    return True


def patch_extract_query(node) -> bool:
    if not node:
        return False
    if "[single-stack] general index + selected chat model" in node.get("func", ""):
        return False
    if MARKER in node.get("func", ""):
        current = (
            "  // [single-stack] general index + Qwen only\n"
            "  msg.query_opts.vector_store = 'general';\n"
            "  msg.query_opts.chat_model = '14b';"
        )
        selected = (
            "  // [single-stack] general index + selected chat model\n"
            "  msg.query_opts.vector_store = 'general';\n"
            "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString();\n"
            "  msg.query_opts.chat_model = cm || 'qwen2.5:14b-instruct-q4_K_M';"
        )
        if current not in node["func"]:
            return False
        node["func"] = node["func"].replace(current, selected)
        return True
    old = (
        "  const vs = (inPayload.vector_store || inPayload.vectorStore || 'general').toString().toLowerCase();\n"
        "  msg.query_opts.vector_store = (vs === 'code') ? 'code' : 'general';\n"
        "  if (vs === 'code') {\n"
        "    msg.query_opts.chat_model = 'deepseek-coder-v2';\n"
        "  } else {\n"
        "    msg.query_opts.chat_model = '14b';\n"
        "  }\n"
        "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString().toLowerCase();\n"
        "  if (cm === '14b' || cm === 'deepseek-coder-v2') msg.query_opts.chat_model = cm;"
    )
    replacement = (
        "  // [single-stack] general index + selected chat model\n"
        "  msg.query_opts.vector_store = 'general';\n"
        "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString();\n"
        "  msg.query_opts.chat_model = cm || 'qwen2.5:14b-instruct-q4_K_M';"
    )
    if old not in node["func"]:
        return False
    node["func"] = node["func"].replace(old, replacement)
    return True


def patch_qdrant_collection(node) -> bool:
    if not node or MARKER in node.get("func", ""):
        return False
    changed = False
    replacements = [
        (
            "msg.qdrant_collection = (opts.vector_store === 'code') ? 'rag-code' : 'rag-docs';",
            "// [single-stack]\nmsg.qdrant_collection = 'rag-docs';",
        ),
        (
            "const collection = msg.qdrant_collection || ((opts.vector_store === 'code') ? 'rag-code' : 'rag-docs');",
            "// [single-stack]\nconst collection = msg.qdrant_collection || 'rag-docs';",
        ),
    ]
    for old, new in replacements:
        if old in node["func"]:
            node["func"] = node["func"].replace(old, new)
            changed = True
    return changed


def patch_kick_poll(node) -> bool:
    if not node or MARKER in node.get("func", ""):
        return False
    if not node.get("wires") or not node["wires"][0]:
        return False
    before = json.dumps(node["wires"][0])
    node["wires"][0] = [w for w in node["wires"][0] if w != "code002ls"]
    return before != json.dumps(node["wires"][0])


def patch_code_poll(node) -> bool:
    if not node or MARKER in node.get("func", ""):
        return False
    if node.get("type") != "inject":
        return False
    node["repeat"] = ""
    node["crontab"] = ""
    node["once"] = False
    node["func"] = "// [single-stack] code ingest poll disabled\nreturn null;"
    node["name"] = "Poll pending-code/ (disabled)"
    return True


def main() -> None:
    flows = json.loads(FLOWS_PATH.read_text(encoding="utf-8"))
    changed: list[str] = []

    for fn, node_id in [
        (patch_upload_route, "ooo006postlanding"),
        (patch_extract_query, "fff002extractquery"),
        (patch_kick_poll, "ingest001kickpoll"),
        (patch_code_poll, "code001inject"),
    ]:
        node = find_node(flows, node_id)
        if node and fn(node):
            changed.append(node_id)

    for node_id in ("fff004buildqdrantsearch", "fff004cbuildhybridquery"):
        node = find_node(flows, node_id)
        if node and patch_qdrant_collection(node):
            changed.append(node_id)

    if not changed:
        print("[apply-single-stack-patch] already applied or anchors missing")
        return

    FLOWS_PATH.write_text(json.dumps(flows, indent=4) + "\n", encoding="utf-8")
    print(f"[apply-single-stack-patch] OK: {', '.join(changed)}")


if __name__ == "__main__":
    main()
