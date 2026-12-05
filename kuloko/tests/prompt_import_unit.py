"""Pure unit tests for prompt JSON import mapping (no DB).

    python tests/prompt_import_unit.py
    docker exec -i kuloko-api python - < tests/prompt_import_unit.py
"""

from __future__ import annotations

import sys
from pathlib import Path

try:
    from kuloko_api.prompt_import import (
        convert_square_tokens,
        default_variables,
        resolve_import_scope,
        validate_import_item,
    )
except ImportError:
    ROOT = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(ROOT / "backend"))
    from kuloko_api.prompt_import import (  # noqa: E402
        convert_square_tokens,
        default_variables,
        resolve_import_scope,
        validate_import_item,
    )


def fail(msg: str) -> None:
    raise SystemExit(f"FAIL: {msg}")


def main() -> None:
    body = convert_square_tokens("Brief [division] on [date]. Keep [1] as-is.")
    if body != "Brief {division} on {date}. Keep [1] as-is.":
        fail(f"square convert: {body}")

    already = convert_square_tokens("Keep {unit} and [topic].")
    if already != "Keep {unit} and {topic}.":
        fail(f"mixed convert: {already}")

    if resolve_import_scope({"system": True, "visibility": "private"}) != "system":
        fail("system flag wins")
    if resolve_import_scope({"visibility": "shared"}) != "org":
        fail("shared -> org")
    if resolve_import_scope({"visibility": "private"}) != "personal":
        fail("private -> personal")
    if resolve_import_scope({"scope": "org", "system": True}) != "org":
        fail("explicit scope wins")
    if resolve_import_scope({"ownerUsername": "alba"}) != "personal":
        fail("ownerUsername ignored")

    normalized, err = validate_import_item({
        "name": " Morning Briefing ",
        "body": "Hello [division]",
        "visibility": "shared",
        "system": True,
        "ownerUsername": "alba",
        "tags": ["Ops", "ops", ""],
    })
    if err:
        fail(err)
    assert normalized is not None
    if normalized["scope"] != "system":
        fail(f"scope {normalized['scope']}")
    if normalized["body"] != "Hello {division}":
        fail(normalized["body"])
    if normalized["variables"] != [{"name": "division", "type": "text", "required": True}]:
        fail(str(normalized["variables"]))
    if normalized["tags"] != ["Ops"]:
        fail(str(normalized["tags"]))

    _n, err = validate_import_item({"name": "x"})
    if err != "body is required":
        fail(f"missing body: {err}")

    vars_ = default_variables("{a} and {b} and {a}", None)
    if vars_ != [
        {"name": "a", "type": "text", "required": True},
        {"name": "b", "type": "text", "required": True},
    ]:
        fail(str(vars_))

    print("prompt_import_unit: PASS")


if __name__ == "__main__":
    main()
