"""Prompt JSON import helpers (Gbox2 pack shape → kuloko-api).

Pure functions so tests do not need Postgres. The router still enforces
create slugs, D3 classification, and prompt_visible() on every write.
"""

from __future__ import annotations

import re

# Same token shape as ui/src/lib/prompts/template.ts.
_TOKEN_RE = re.compile(r"\{([A-Za-z][A-Za-z0-9_]{0,62})\}")
_SQUARE_TOKEN_RE = re.compile(r"\[([A-Za-z][A-Za-z0-9_]{0,62})\]")

MAX_IMPORT_PROMPTS = 50
_SCOPES = ("personal", "org", "system")


def convert_square_tokens(body: str) -> str:
    """Gbox2 used [square] markers; this library uses {curly}."""
    return _SQUARE_TOKEN_RE.sub(r"{\1}", body)


def token_keys(body: str) -> list[str]:
    return list(dict.fromkeys(_TOKEN_RE.findall(body)))


def default_variables(body: str, provided: list | None = None) -> list[dict]:
    if provided:
        return list(provided)[:40]
    return [
        {"name": key, "type": "text", "required": True}
        for key in token_keys(body)
    ]


def normalize_tags(raw) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        label = " ".join(item.split())
        if not label:
            continue
        key = label.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(label[:60])
        if len(out) >= 20:
            break
    return out


def resolve_import_scope(item: dict) -> str:
    """TARGET scopes win. Gbox2 visibility/system still map.

    ownerUsername is ignored — import always attributes to the caller
    (looking up another account would be an existence oracle).
    """
    if not isinstance(item, dict):
        return "personal"
    explicit = item.get("scope")
    if isinstance(explicit, str) and explicit in _SCOPES:
        return explicit
    if item.get("system") is True:
        return "system"
    visibility = item.get("visibility")
    if visibility in ("shared", "org"):
        return "org"
    if visibility in ("private", "personal"):
        return "personal"
    return "personal"


def validate_import_item(item: dict) -> tuple[dict | None, str | None]:
    """Return (normalized, error). Normalized is ready for insert/update."""
    if not isinstance(item, dict):
        return None, "item must be an object"
    name = item.get("name")
    body = item.get("body")
    if not isinstance(name, str) or not name.strip():
        return None, "name is required"
    if not isinstance(body, str) or not body.strip():
        return None, "body is required"
    name = name.strip()[:200]
    converted = convert_square_tokens(body)
    if len(converted) > 20000:
        return None, "body is too long"
    description = item.get("description")
    if description is not None and not isinstance(description, str):
        return None, "description must be a string"
    category = item.get("category")
    if category is not None and not isinstance(category, str):
        return None, "category must be a string"
    classification = item.get("classification")
    if classification is not None and not isinstance(classification, str):
        return None, "classification must be a string"
    pack_label = item.get("pack_label") or item.get("packLabel")
    if pack_label is not None and not isinstance(pack_label, str):
        return None, "pack_label must be a string"
    variables = item.get("variables")
    if variables is not None and not isinstance(variables, list):
        return None, "variables must be an array"
    return {
        "name": name,
        "body": converted,
        "description": (description.strip()[:2000] if isinstance(description, str) else None) or None,
        "scope": resolve_import_scope(item),
        "classification": (classification.strip() if isinstance(classification, str) and classification.strip() else None),
        "category": (category.strip()[:60] if isinstance(category, str) else None) or None,
        "tags": normalize_tags(item.get("tags")),
        "pack_label": (pack_label.strip()[:100] if isinstance(pack_label, str) else None) or None,
        "variables": default_variables(converted, variables if isinstance(variables, list) else None),
    }, None
