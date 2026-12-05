#!/usr/bin/env python3
"""Apply patch-flows-dashboard-output.cjs logic without Node (dev/CI helper)."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAGTINY_PATH = ROOT / "appliance" / "ragtiny.json"
FLOWS_PATH = ROOT / "flows.json"
MARKER = "[dashboard-output]"


def find_node(flows, node_id):
    return next((n for n in flows if n and n.get("id") == node_id), None)


def extract_dashboard_format_prefix(flows_func: str) -> str:
    start = flows_func.find("const isDashboard = msg.output_format === 'dashboard';")
    end = flows_func.find("\n\nlet answer = '';")
    if start < 0 or end < 0 or end <= start:
        raise RuntimeError("Could not extract dashboard format-response block from flows.json")
    return flows_func[start:end]


def sanitize_dashboard_generate_block(block: str) -> str:
    return (
        block.replace(
            "msg.payload = { model: MODEL, stream: false, format: 'json', options: genOpts, prompt: dashboardPrompt };",
            "msg.payload = { model: MODEL, stream: false, options: genOpts, prompt: dashboardPrompt };",
        ).replace(
            "msg.requestTimeout = 120000;",
            "msg.requestTimeout = parseInt((env.get('QUERY_TIMEOUT_GENERATE_MS') || '600000').toString(), 10);",
        )
    )


def patch_extract_query(func: str) -> str | None:
    if MARKER in func:
        return None
    if "msg.query_opts = {};" not in func:
        return None
    next_func = func.replace(
        "msg.query_opts = {};",
        f"msg.query_opts = {{}};\nmsg.output_format = 'default'; // {MARKER}",
    )
    next_func = next_func.replace(
        "  msg.query_opts.vector_store = 'general';\n  msg.query_opts.chat_model = '14b';\n} else {",
        "  const of = (inPayload.output_format || inPayload.outputFormat || '').toString().toLowerCase();\n"
        "  if (of === 'dashboard') msg.output_format = 'dashboard';\n"
        "  msg.query_opts.vector_store = 'general';\n  msg.query_opts.chat_model = '14b';\n} else {",
    )
    next_func = next_func.replace(
        "  msg.query_opts.vector_store = 'general';\n  msg.query_opts.chat_model = '14b';\n}\n\nmsg.query = (msg.query || '').toString().trim()",
        "  msg.output_format = 'default';\n  msg.query_opts.vector_store = 'general';\n  msg.query_opts.chat_model = '14b';\n}\n\n"
        "if (msg.output_format === 'dashboard') {\n"
        "  const preStrip = (msg.query || '').toString();\n"
        "  const stripped = preStrip.replace(/\\n+You are a dashboard generator\\.[\\s\\S]*$/i, '').trim();\n"
        f"  if (stripped !== preStrip.trim()) node.warn('{MARKER} stripped legacy dashboard schema block before embedding');\n"
        "  msg.query = stripped;\n}\n\nmsg.query = (msg.query || '').toString().trim()",
    )
    return next_func


def patch_hybrid_top_k(func: str) -> str | None:
    if f"{MARKER} isDashboard" in func:
        return None
    if "const opts = msg.query_opts || {};" not in func:
        return None
    next_func = func.replace(
        "const opts = msg.query_opts || {};\n// [single-stack]",
        f"const opts = msg.query_opts || {{}};\nconst isDashboard = msg.output_format === 'dashboard'; // {MARKER}\n// [single-stack]",
    )
    next_func = next_func.replace(
        "const topK = reqTopK || envTopK;",
        "let topK = reqTopK || envTopK;\nif (isDashboard && topK < 60) topK = 60;",
    )
    return next_func


def patch_build_prompt(func: str, flows_build_func: str) -> str | None:
    if f"{MARKER} dashboard branch" in func:
        return None
    next_func = func.replace(
        "const isBillingTotal = /(how much|total|sum|overall|combined|grand total)/.test(qLower) && /(bill|billed|billing|invoice|amount|due)/.test(qLower);",
        f"const isDashboard = msg.output_format === 'dashboard'; // {MARKER}\n"
        "const isBillingTotal = !isDashboard && /(how much|total|sum|overall|combined|grand total)/.test(qLower) && /(bill|billed|billing|invoice|amount|due)/.test(qLower);",
    )
    if f"{MARKER} genOpts" not in next_func:
        next_func = next_func.replace(
            "if (cm === '14b') {\n  genOpts.num_predict = Math.max(numPredict, 360);\n  genOpts.temperature = 0.25;\n  genOpts.top_p = 0.9;\n  genOpts.repeat_penalty = 1.05;\n}\n\nif (isBillingTotal) {",
            "if (cm === '14b') {\n  genOpts.num_predict = Math.max(numPredict, 360);\n  genOpts.temperature = 0.25;\n  genOpts.top_p = 0.9;\n  genOpts.repeat_penalty = 1.05;\n}\n\n"
            f"if (isDashboard) {{ // {MARKER} genOpts\n  maxCtxChars = Math.min(maxCtxChars, 10000);\n  genOpts.temperature = 0.2;\n  genOpts.num_predict = 1500;\n  genOpts.num_ctx = Math.max(genOpts.num_ctx || 0, 6144);\n}}\n\nif (isBillingTotal) {{",
        )
    if "if (isDashboard && results.length === 0)" not in next_func:
        next_func = next_func.replace(
            "if (!isBillingTotal && results.length === 0) {",
            "if (!isBillingTotal && !isDashboard && results.length === 0) {\n  msg.direct_answer = 'No matching documents.';\n  return [null, msg];\n}\n"
            f"if (isDashboard && results.length === 0) {{ // {MARKER}\n"
            "  msg.direct_answer = JSON.stringify({ type: 'dashboard', id: 'dash-empty', title: 'No matching documents', executiveSummary: 'No documents in the index matched this question.', widgets: [{ id: 'w-empty', type: 'text', title: 'No data', content: 'No matching documents were found for this dashboard request.' }], layout: { type: 'grid', columns: 1 } });\n"
            "  msg.dashboard_id = 'dash-empty';\n  return [null, msg];\n}\nif (!isBillingTotal && results.length === 0) {",
        )
    next_func = next_func.replace(
        "if (!msg._hybridSparseQuery && !isBillingTotal && results.length > 0) {",
        "if (!msg._hybridSparseQuery && !isDashboard && !isBillingTotal && results.length > 0) {",
    )
    rag_prompt_idx = flows_build_func.find("let ragPrompt;")
    search_region = flows_build_func[:rag_prompt_idx] if rag_prompt_idx >= 0 else flows_build_func
    dash_start = search_region.rfind("if (isDashboard) {")
    if dash_start < 0:
        return None
    dash_end = flows_build_func.find("return [msg, null];", dash_start)
    if dash_end < 0:
        return None
    dash_branch = sanitize_dashboard_generate_block(
        flows_build_func[dash_start : dash_end + len("return [msg, null];")]
    )
    if not dash_branch.rstrip().endswith("}"):
        dash_branch += "\n}"
    next_func = next_func.replace(
        "\nlet ragPrompt;\nif (cm === 'deepseek-coder-v2') {",
        "\n" + dash_branch + "\n\nlet ragPrompt;\nif (cm === 'deepseek-coder-v2') {",
    )
    return next_func


def patch_format_response(func: str, flows_format_func: str) -> str | None:
    if "const isDashboard = msg.output_format === 'dashboard';" in func:
        return None
    return extract_dashboard_format_prefix(flows_format_func) + "\n\n" + func


def main() -> None:
    flows = json.loads(FLOWS_PATH.read_text(encoding="utf-8"))
    ragtiny = json.loads(RAGTINY_PATH.read_text(encoding="utf-8"))
    changed = 0

    flows_build = find_node(flows, "fff006buildprompt")
    flows_format = find_node(flows, "fff008formatresponse")
    if not flows_build or not flows_format:
        raise SystemExit("flows.json missing query nodes")

    extract = find_node(ragtiny, "fff002extractquery")
    if extract:
        patched = patch_extract_query(extract["func"])
        if patched:
            extract["func"] = patched
            changed += 1
            print("  updated fff002extractquery")

    for node_id in ["fff004cbuildhybridquery", "fff004buildqdrantsearch"]:
        node = find_node(ragtiny, node_id)
        if not node:
            continue
        patched = patch_hybrid_top_k(node["func"])
        if patched:
            node["func"] = patched
            changed += 1
            print(f"  updated {node_id}")
            break

    build = find_node(ragtiny, "fff006buildprompt")
    if build:
        patched = patch_build_prompt(build["func"], flows_build["func"])
        if patched:
            build["func"] = patched
            changed += 1
            print("  updated fff006buildprompt")

    fmt = find_node(ragtiny, "fff008formatresponse")
    if fmt:
        patched = patch_format_response(fmt["func"], flows_format["func"])
        if patched:
            fmt["func"] = patched
            changed += 1
            print("  updated fff008formatresponse")

    if changed == 0:
        print("patch-flows-dashboard-output: already patched, no changes")
        return

    RAGTINY_PATH.write_text(json.dumps(ragtiny, indent=4) + "\n", encoding="utf-8")
    print(f"patch-flows-dashboard-output: updated ragtiny.json ({changed} change(s))")


if __name__ == "__main__":
    main()
