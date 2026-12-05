"""Remove dashboard inline pie/bar fast path from appliance/ragtiny.json (one-time strip)."""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
FLOWS_PATH = ROOT / "appliance" / "ragtiny.json"

EMBED_ANCHOR = (
    'msg.payload = { model: (env.get("OLLAMA_EMBED_MODEL") || '
    '"nomic-embed-text:137m-v1.5-fp16").toString(), prompt: msg.query };\n'
    "return [msg, null];"
)

INLINE_FN_RE = re.compile(
    r"function buildInlinePieFromQuery\(queryText\) \{ // \[dashboard-inline-pie\][\s\S]*?\n\}\n"
)

EXTRACT_BLOCK_RE = re.compile(
    r"if \(msg\.output_format === 'dashboard'\) \{\n"
    r"  const inlinePie = buildInlinePieFromQuery\(msg\.query\); // \[dashboard-inline-pie\] extract\n"
    r"[\s\S]*?"
    r"  \}\n"
    r"\}\n",
    re.MULTILINE,
)

EARLY_BLOCK_RE = re.compile(
    r"if \(isDashboard\) \{\n"
    r"  const inlinePie = buildInlinePieFromQuery\(msg\.query\); // \[dashboard-inline-pie\] early\n"
    r"[\s\S]*?"
    r"  \}\n"
    r"\}\n",
    re.MULTILINE,
)


def strip_inline_pie(func: str) -> str:
    next_func = func
    next_func = EXTRACT_BLOCK_RE.sub("", next_func)
    next_func = EARLY_BLOCK_RE.sub("", next_func)
    next_func = INLINE_FN_RE.sub("", next_func)
    return next_func


def generalize_billing_source(func: str) -> str:
    return func.replace(
        "/(invoice|inv|remittance|statement|microzen|msi)/i",
        "/(invoice|inv|remittance|statement)/i",
    )


def main() -> None:
    flows = json.loads(FLOWS_PATH.read_text(encoding="utf-8"))
    changed = False

    extract = next(n for n in flows if n.get("id") == "fff002extractquery")
    build = next(n for n in flows if n.get("id") == "fff006buildprompt")

    for node in (extract, build):
        stripped = strip_inline_pie(node["func"])
        if stripped != node["func"]:
            node["func"] = stripped
            changed = True
            print(f"  stripped inline pie from {node['id']}")

    generalized = generalize_billing_source(build["func"])
    if generalized != build["func"]:
        build["func"] = generalized
        changed = True
        print("  generalized billing invoiceLike source filter")

    if "[dashboard-inline-pie]" in json.dumps(flows):
        raise SystemExit("ERROR: [dashboard-inline-pie] marker still present after strip")

    if not changed:
        print("no inline pie / billing changes needed")
        return

    FLOWS_PATH.write_text(json.dumps(flows, indent=4) + "\n", encoding="utf-8")
    print("updated appliance/ragtiny.json")


if __name__ == "__main__":
    main()
