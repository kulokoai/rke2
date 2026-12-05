#!/usr/bin/env python3
"""Apply patch-flows-ingest-finalize.cjs to appliance/ragtiny.json (no Node required)."""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FLOWS_PATH = ROOT / "appliance" / "ragtiny.json"
PATCH_PATH = ROOT / "scripts" / "patch-flows-ingest-finalize.cjs"
MARKER = "[ingest-finalize]"


def extract_const(name: str, text: str) -> str:
    match = re.search(rf"const {name} = `(.*?)`;\n", text, re.S)
    if not match:
        raise RuntimeError(f"Could not extract {name} from patch script")
    return match.group(1)


def main() -> None:
    patch_text = PATCH_PATH.read_text(encoding="utf-8")
    finalize_func = extract_const("FINALIZE_FUNC", patch_text)
    verify_append = extract_const("VERIFY_APPEND", patch_text).lstrip("\n")

    flows = json.loads(FLOWS_PATH.read_text(encoding="utf-8"))
    by_id = {n["id"]: n for n in flows if n.get("id")}
    changed = []

    checklast = by_id.get("eee001checklast")
    if checklast and MARKER not in checklast.get("func", ""):
        checklast["func"] = finalize_func
        checklast["name"] = "finalize ingest (batch-aware)"
        changed.append("eee001checklast")

    verify = by_id.get("aaa005bverifyupsert")
    if verify and MARKER not in verify.get("func", "") and "_upsertVerified" not in verify.get("func", ""):
        verify["func"] = re.sub(r"\nreturn msg;\s*$", verify_append + "\nreturn msg;", verify["func"])
        changed.append("aaa005bverifyupsert")

    flush_anchor = (
        "function flushBatch(batch) {\n  if (!batch || !batch.length) return null;\n  const out = RED.util.cloneMessage(msg);"
    )
    flush_repl = (
        "function flushBatch(batch) {\n  if (!batch || !batch.length) return null;\n  const baseMsg = context.get('flushMsg') || msg;\n  const out = RED.util.cloneMessage(baseMsg);"
    )
    store_anchor = 'let buf = context.get("buf") || [];\nbuf.push(item);\ncontext.set("buf", buf);'
    store_repl = (
        "context.set('flushMsg', msg);\nlet buf = context.get(\"buf\") || [];\nbuf.push(item);\ncontext.set(\"buf\", buf);"
    )

    for node_id in ("aaa001embedbatch", "code010embedbatch"):
        node = by_id.get(node_id)
        if not node or MARKER in node.get("func", ""):
            continue
        func = node["func"]
        updated = False
        if flush_anchor in func:
            func = func.replace(flush_anchor, flush_repl)
            updated = True
        if store_anchor in func:
            func = func.replace(store_anchor, store_repl)
            updated = True
        if updated:
            node["func"] = "// " + MARKER + "\n" + func
            changed.append(node_id)

    if not changed:
        print("[apply-ingest-finalize-patch] already applied or anchors missing")
        return

    FLOWS_PATH.write_text(json.dumps(flows, indent=4) + "\n", encoding="utf-8")
    print("[apply-ingest-finalize-patch] OK: " + ", ".join(changed))


if __name__ == "__main__":
    main()
