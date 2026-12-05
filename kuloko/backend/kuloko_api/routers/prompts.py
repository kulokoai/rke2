"""/api/prompts — Phase 2 WP2a: the prompt library (docs/phase2-prompts-plan.md).

P1 (LOCKED): every prompt carries an ENFORCED classification composed with
a personal/org/system scope. Visibility = scope-visible AND rank <= the
caller's clearance, decided by prompt_visible() — the ONE access predicate
for prompt records. Above-clearance and foreign-personal prompts 404 (the
same no-existence-oracle discipline as documents). Classification default =
author's ceiling (D3); below ceiling needs classification.downgrade; above
ceiling never.

Uniform-enforcement constraint (D1 addendum 2026-07-12): this module gates
PROMPT RECORDS only, consuming effective clearance/permissions from the
shared rbac machinery (never its own group walk). Prompt-driven DATA access
(2c, Builder tests) goes through the gated /api/query path — prompts are
text templates, never executables (P3).

Slug activation (seeded since 0001, enforced here first):
  prompt.use              read/list org + system prompts
  prompt.create.personal  create/edit/delete own personal prompts
  prompt.create.org       create/edit/delete org prompts (shared property)
  prompt.create.system    create/edit/delete system prompts (admin-only)
(prompt.test activates in WP2b.)
"""

import json
import re
import uuid

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext, CurrentUser
from ..prompt_import import MAX_IMPORT_PROMPTS, validate_import_item
from ..levels import default_level, refusal_for
from ..rbac import effective_levels, effective_permissions

router = APIRouter(prefix="/api/prompts", tags=["prompts"])

_SCOPES = ("personal", "org", "system")
_CREATE_SLUG = {
    "personal": "prompt.create.personal",
    "org": "prompt.create.org",
    "system": "prompt.create.system",
}
# Same token syntax as the UI's extractPromptTokens (lib/prompts/template.ts).
_TOKEN_RE = re.compile(r"\{([a-zA-Z0-9_]+)\}")


def prompt_visible(row, *, user_id: str, levels, perms: set,
                   include_archived: bool = False) -> bool:
    """THE single access predicate for prompt records (P1).

    Level gate first (uniform with documents), then scope. Compartments
    (D1 addendum, locked future requirement) extend THIS function with an
    AND-clause — no other code path decides prompt visibility.

    PRM-06: an archived prompt is invisible everywhere (list, read, use,
    picker, gateway test) unless the caller asks for archived rows — which
    only the Archived view and restore do, and they additionally require
    _can_edit. Same level and scope rules either way.
    """
    if row.get("archived_at") is not None and not include_archived:
        return False
    if not levels.holds_rank(row["rank"]):
        return False
    # FUTURE (compartments): AND caller-compartments ∩ prompt-compartment here.
    if row["scope"] == "personal":
        return str(row["owner_user_id"]) == str(user_id)
    return "prompt.use" in perms


def _can_edit(row, *, user_id: str, perms: set) -> bool:
    """Edit/delete rights for a VISIBLE prompt. Personal prompts are
    owner-locked; org/system prompts are shared property of the slug (P6)."""
    if row["scope"] == "personal":
        return str(row["owner_user_id"]) == str(user_id) and \
            "prompt.create.personal" in perms
    return _CREATE_SLUG[row["scope"]] in perms


def _record(row) -> dict:
    """Shape one row to the UI's PromptTemplateRecord (P2: the surviving
    promptClient/PromptPickerModal are reused, not rewritten)."""
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "description": row["description"],
        "body": row["body"],
        "scope": row["scope"],
        "classification": {
            "code": row["code"],
            "rank": row["rank"],
            "display_label": row["display_label"],
        },
        "category": row["category"],
        "tags": list(row["tags"] or []),
        "packLabel": row["pack_label"],
        "variables": row["variables"],
        "tokenKeys": list(dict.fromkeys(_TOKEN_RE.findall(row["body"]))),
        "createdById": str(row["owner_user_id"]) if row["owner_user_id"] else None,
        "createdByLabel": row["owner_label"] or "System",
        "createdAt": row["created_at"].isoformat(),
        "updatedAt": row["updated_at"].isoformat(),
        "usedCount": row["used_count"],
        "lastUsedAt": row["last_used_at"].isoformat() if row["last_used_at"] else None,
        "versionCount": row["version_count"],
        "archivedAt": (row["archived_at"].isoformat()
                       if row.get("archived_at") else None),
    }


_SELECT = """
    SELECT p.id, p.name, p.description, p.body, p.scope, p.owner_user_id,
           p.category, p.tags, p.pack_label, p.variables, p.used_count,
           p.last_used_at, p.created_at, p.updated_at, p.archived_at,
           c.code, c.rank, c.display_label,
           COALESCE(NULLIF(u.display_name, ''), u.username) AS owner_label,
           (SELECT count(*) FROM prompt_versions v WHERE v.prompt_id = p.id)
               AS version_count
    FROM prompts p
    JOIN classifications c ON c.id = p.classification_id
    LEFT JOIN users u ON u.id = p.owner_user_id
"""


async def _fetch_visible(
    ctx: AuthContext, *, archived: bool = False
) -> tuple[list[dict], dict, set]:
    """All rows the caller may see, via the predicate. The prompt table is
    small on a 5-user appliance — fetch-then-filter keeps enforcement in
    exactly one Python predicate instead of a parallel SQL restatement.

    PRM-06: archived=True returns ONLY archived rows the caller could
    restore (visible with archived included, AND editable)."""
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    perms = await effective_permissions(ctx.user["id"])
    async with get_engine().connect() as conn:
        rows = (await conn.execute(text(_SELECT))).mappings().all()
    visible = [
        dict(r) for r in rows
        if prompt_visible(
            r, user_id=ctx.user["id"],
            levels=levels, perms=perms,
            include_archived=archived,
        )
        and (not archived or (
            r["archived_at"] is not None
            and _can_edit(r, user_id=ctx.user["id"], perms=perms)))
    ]
    return visible, clearance, perms


async def _resolve_classification(
    ctx: AuthContext, requested_code: str | None, *,
    perms: set, prompt_name: str,
) -> dict:
    """D3 rules, mirrored from the upload gate: default = ceiling, above
    ceiling never, below ceiling needs classification.downgrade. Refusals
    audit as prompt.denied with the same detail shape as ingest.denied."""
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT id, code, rank, display_label FROM classifications")
            )
        ).mappings().all()
    by_code = {r["code"]: dict(r) for r in rows}
    by_rank = {r["rank"]: dict(r) for r in rows}

    async def deny(reason: str, status: int):
        await audit(
            "prompt.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="prompt", target_id=prompt_name,
            detail={"reason": reason,
                    "requested_classification": requested_code,
                    "clearance": clearance["code"]},
        )
        raise HTTPException(status_code=status, detail=reason)

    if not requested_code:
        # WP-AC3a (Q-25): the default is the most sensitive held level.
        chosen = by_code.get(default_level(levels))
        if chosen is None:
            await deny("classification unresolved", 500)
        return chosen
    chosen = by_code.get(requested_code)
    if chosen is None:
        await deny("unknown classification", 422)
    reason = refusal_for(levels, chosen, perms)
    if reason is not None:
        await deny(reason, 403)
    return chosen


async def _require_scope_slug(
    ctx: AuthContext, request: Request, scope: str, perms: set
) -> None:
    slug = _CREATE_SLUG[scope]
    if slug not in perms:
        await audit(
            "authz.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"required": slug, "path": request.url.path},
        )
        raise HTTPException(status_code=403, detail="forbidden")


class PromptCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=20000)
    scope: str
    description: str | None = Field(default=None, max_length=2000)
    classification: str | None = None
    category: str | None = Field(default=None, max_length=60)
    tags: list[str] = Field(default_factory=list, max_length=20)
    pack_label: str | None = Field(default=None, max_length=100)
    variables: list[dict] = Field(default_factory=list, max_length=40)


class PromptUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, min_length=1, max_length=20000)
    description: str | None = Field(default=None, max_length=2000)
    classification: str | None = None
    category: str | None = Field(default=None, max_length=60)
    tags: list[str] | None = Field(default=None, max_length=20)
    pack_label: str | None = Field(default=None, max_length=100)
    variables: list[dict] | None = Field(default=None, max_length=40)


class PromptImportBody(BaseModel):
    # PRM-03: replacing a same-named prompt is opt-in. It used to default on,
    # so re-importing a pack silently overwrote colleagues' edits.
    overwrite: bool = False
    prompts: list[dict] = Field(min_length=1, max_length=MAX_IMPORT_PROMPTS)


@router.get("")
async def list_prompts(
    ctx: CurrentUser,
    scope: str = "all",
    search: str = "",
    category: str = "",
    archived: bool = False,
):
    visible, clearance, perms = await _fetch_visible(ctx, archived=archived)
    if scope == "mine":
        visible = [r for r in visible
                   if str(r["owner_user_id"] or "") == str(ctx.user["id"])]
    elif scope in _SCOPES:
        visible = [r for r in visible if r["scope"] == scope]
    if category:
        visible = [r for r in visible if (r["category"] or "") == category]
    if search:
        needle = search.lower()
        visible = [
            r for r in visible
            if needle in r["name"].lower()
            or needle in (r["description"] or "").lower()
            or any(needle in t.lower() for t in (r["tags"] or []))
        ]
    visible.sort(key=lambda r: r["updated_at"], reverse=True)

    def rec(r):
        out = _record(r)
        out["isEditable"] = _can_edit(r, user_id=ctx.user["id"], perms=perms)
        return out

    return {
        "prompts": [rec(r) for r in visible],
        "ceiling": clearance,
        "can": {
            "use": "prompt.use" in perms,
            "create_personal": "prompt.create.personal" in perms,
            "create_org": "prompt.create.org" in perms,
            "create_system": "prompt.create.system" in perms,
        },
    }


def _match_import_target(
    *,
    name: str,
    scope: str,
    visible: list[dict],
    user_id: str,
    perms: set,
) -> dict | None:
    """Match only prompts the caller can already see and edit (no oracle)."""
    hits = [
        r for r in visible
        if r["name"] == name
        and r["scope"] == scope
        and _can_edit(r, user_id=user_id, perms=perms)
    ]
    if scope == "personal":
        hits = [r for r in hits if str(r["owner_user_id"]) == str(user_id)]
    if not hits:
        return None
    hits.sort(key=lambda r: str(r.get("updated_at") or ""), reverse=True)
    return hits[0]


async def _write_new_prompt(
    ctx: AuthContext,
    *,
    name: str,
    body: str,
    scope: str,
    description: str | None,
    classification_id,
    category: str | None,
    tags: list[str],
    pack_label: str | None,
    variables: list,
    classification_code: str,
    via: str | None = None,
) -> str:
    owner = ctx.user["id"]
    async with get_engine().begin() as conn:
        row = (
            await conn.execute(
                text(
                    "INSERT INTO prompts (name, description, body, scope, "
                    "owner_user_id, classification_id, category, tags, "
                    "pack_label, variables) VALUES (:n, :d, :b, :s, :o, :c, "
                    ":cat, :tags, :pl, CAST(:v AS jsonb)) RETURNING id"
                ),
                {
                    "n": name, "d": description, "b": body,
                    "s": scope, "o": owner, "c": classification_id,
                    "cat": category, "tags": tags,
                    "pl": pack_label, "v": json.dumps(variables),
                },
            )
        ).first()
        await conn.execute(
            text(
                "INSERT INTO prompt_versions (prompt_id, version_no, body, "
                "variables, saved_by) VALUES (:p, 1, :b, CAST(:v AS jsonb), :u)"
            ),
            {"p": row[0], "b": body, "v": json.dumps(variables), "u": ctx.user["id"]},
        )
    await audit(
        "prompt.create", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="prompt",
        target_id=str(row[0]),
        detail={"name": name, "scope": scope,
                "classification": classification_code,
                **({"via": via} if via else {})},
    )
    return str(row[0])


@router.post("/import")
async def import_prompts(body: PromptImportBody, ctx: CurrentUser, request: Request):
    """Gbox2 Upload parity: JSON pack → create/update via the same slugs
    and D3 classification rules as POST /api/prompts. ownerUsername in the
    pack is ignored. Per-item failures do not abort the batch."""
    perms = await effective_permissions(ctx.user["id"])
    if not any(_CREATE_SLUG[s] in perms for s in _SCOPES):
        await audit(
            "authz.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"required": "prompt.create.*", "path": request.url.path},
        )
        raise HTTPException(status_code=403, detail="forbidden")

    visible, _clearance, _perms = await _fetch_visible(ctx)
    created = updated = skipped = 0
    errors: list[dict] = []
    # PRM-03: one line per item, so the UI can say what happened to each.
    items: list[dict] = []

    for index, raw in enumerate(body.prompts):
        normalized, err = validate_import_item(raw)
        if err or normalized is None:
            errors.append({"index": index, "name": None, "error": err or "invalid item"})
            items.append({"index": index, "name": None, "result": "failed",
                          "error": err or "invalid item"})
            continue
        slug = _CREATE_SLUG[normalized["scope"]]
        if slug not in perms:
            errors.append({
                "index": index,
                "name": normalized["name"],
                "error": "forbidden",
            })
            items.append({"index": index, "name": normalized["name"],
                          "result": "failed", "error": "forbidden"})
            continue

        match = _match_import_target(
            name=normalized["name"],
            scope=normalized["scope"],
            visible=visible,
            user_id=str(ctx.user["id"]),
            perms=perms,
        )
        if match is not None and not body.overwrite:
            skipped += 1
            items.append({"index": index, "name": normalized["name"], "result": "skipped"})
            continue
        # PRM-03: a replaced prompt keeps its classification unless the item
        # names one. Defaulting to the importer's ceiling re-stamped every
        # replaced prompt upward and hid it from lower-cleared colleagues.
        chosen = None
        if match is None or normalized["classification"]:
            try:
                chosen = await _resolve_classification(
                    ctx, normalized["classification"],
                    perms=perms, prompt_name=normalized["name"],
                )
            except HTTPException as exc:
                detail = exc.detail if isinstance(exc.detail, str) else "classification refused"
                errors.append({"index": index, "name": normalized["name"], "error": detail})
                items.append({"index": index, "name": normalized["name"],
                              "result": "failed", "error": detail})
                continue

        if match is not None:
            async with get_engine().begin() as conn:
                await conn.execute(
                    text(
                        "UPDATE prompts SET name = :n, description = :d, body = :b, "
                        "category = :cat, tags = :tags, pack_label = :pl, "
                        "variables = CAST(:v AS jsonb), "
                        "classification_id = COALESCE(:cls, classification_id), "
                        "updated_at = now() WHERE id = :id"
                    ),
                    {
                        "id": match["id"],
                        "n": normalized["name"],
                        "d": normalized["description"],
                        "b": normalized["body"],
                        "cat": normalized["category"],
                        "tags": normalized["tags"],
                        "pl": normalized["pack_label"],
                        "v": json.dumps(normalized["variables"]),
                        "cls": chosen["id"] if chosen else None,
                    },
                )
                await conn.execute(
                    text(
                        "INSERT INTO prompt_versions (prompt_id, version_no, body, "
                        "variables, saved_by) SELECT :p, "
                        "COALESCE(MAX(version_no), 0) + 1, :b, CAST(:v AS jsonb), :u "
                        "FROM prompt_versions WHERE prompt_id = :p"
                    ),
                    {
                        "p": match["id"],
                        "b": normalized["body"],
                        "v": json.dumps(normalized["variables"]),
                        "u": ctx.user["id"],
                    },
                )
            await audit(
                "prompt.update", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, target_type="prompt",
                target_id=str(match["id"]),
                detail={"name": normalized["name"], "scope": normalized["scope"],
                        "classification": chosen["code"] if chosen else "unchanged",
                        "via": "import"},
            )
            match["name"] = normalized["name"]
            match["body"] = normalized["body"]
            match["updated_at"] = match["updated_at"]
            updated += 1
            items.append({"index": index, "name": normalized["name"], "result": "replaced"})
            continue

        new_id = await _write_new_prompt(
            ctx,
            name=normalized["name"],
            body=normalized["body"],
            scope=normalized["scope"],
            description=normalized["description"],
            classification_id=chosen["id"],
            category=normalized["category"],
            tags=normalized["tags"],
            pack_label=normalized["pack_label"],
            variables=normalized["variables"],
            classification_code=chosen["code"],
            via="import",
        )
        visible.append({
            "id": new_id,
            "name": normalized["name"],
            "scope": normalized["scope"],
            "owner_user_id": ctx.user["id"],
            "updated_at": "9999",
        })
        created += 1
        items.append({"index": index, "name": normalized["name"], "result": "created"})

    await audit(
        "prompt.import", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="prompt_import",
        success=len(errors) == 0,
        detail={"created": created, "updated": updated, "skipped": skipped,
                "errors": len(errors)},
    )
    return {
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "items": items,
    }


async def _get_visible_or_404(
    ctx: AuthContext, prompt_id: str, *, include_archived: bool = False
) -> tuple[dict, set]:
    try:
        uuid.UUID(prompt_id)
    except ValueError:  # malformed id: same 404 as absent (no oracle, no 500)
        raise HTTPException(status_code=404, detail="prompt not found")
    perms = await effective_permissions(ctx.user["id"])
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(_SELECT + " WHERE p.id = :id"), {"id": prompt_id}
            )
        ).mappings().first()
    # Clearance/scope checked BEFORE existence is revealed: absent and
    # invisible are the same 404 (no oracle).
    if row is None or not prompt_visible(
        row, user_id=ctx.user["id"],
        levels=levels, perms=perms,
        include_archived=include_archived,
    ):
        raise HTTPException(status_code=404, detail="prompt not found")
    return dict(row), perms


async def _record_by_id(prompt_id: str, ctx: AuthContext, perms: set) -> dict:
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(_SELECT + " WHERE p.id = :id"), {"id": prompt_id}
            )
        ).mappings().first()
    rec = _record(row)
    rec["isEditable"] = _can_edit(row, user_id=ctx.user["id"], perms=perms)
    return rec


@router.get("/{prompt_id}")
async def get_prompt(prompt_id: str, ctx: CurrentUser):
    row, _ = await _get_visible_or_404(ctx, prompt_id)
    rec = _record(row)
    rec["isEditable"] = _can_edit(
        row, user_id=ctx.user["id"],
        perms=await effective_permissions(ctx.user["id"]),
    )
    return rec


@router.get("/{prompt_id}/versions")
async def list_versions(prompt_id: str, ctx: CurrentUser):
    """WP2b: immutable version history (P2). Read access = the same single
    predicate as the prompt itself; restore is client-side (PATCH an old
    body back, which appends a NEW version — history never rewrites)."""
    await _get_visible_or_404(ctx, prompt_id)
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT v.version_no, v.body, v.variables, v.saved_at, "
                    "COALESCE(NULLIF(u.display_name, ''), u.username) AS saved_by_label "
                    "FROM prompt_versions v LEFT JOIN users u ON u.id = v.saved_by "
                    "WHERE v.prompt_id = :p ORDER BY v.version_no DESC"
                ),
                {"p": prompt_id},
            )
        ).mappings().all()
    return {
        "versions": [
            {
                "versionNo": r["version_no"],
                "body": r["body"],
                "variables": r["variables"],
                "savedAt": r["saved_at"].isoformat(),
                "savedByLabel": r["saved_by_label"] or "—",
            }
            for r in rows
        ]
    }


@router.post("/{prompt_id}/use")
async def use_prompt(prompt_id: str, ctx: CurrentUser):
    """WP2c: bookkeeping when a prompt is applied into the composer (P5 —
    used_count/last_used_at are two columns, not telemetry). Access = the
    same single predicate as reading the prompt; this endpoint grants
    NOTHING — the composed query still goes through the gated /api/query
    like any other (P3: a prompt is inert text, never an access token)."""
    row, perms = await _get_visible_or_404(ctx, prompt_id)
    async with get_engine().begin() as conn:
        await conn.execute(
            text(
                "UPDATE prompts SET used_count = used_count + 1, "
                "last_used_at = now() WHERE id = :id"
            ),
            {"id": prompt_id},
        )
    await audit(
        "prompt.use", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="prompt", target_id=prompt_id,
        detail={"name": row["name"], "scope": row["scope"],
                "classification": row["code"]},
    )
    return await _record_by_id(prompt_id, ctx, perms)


@router.post("", status_code=201)
async def create_prompt(body: PromptCreate, ctx: CurrentUser, request: Request):
    if body.scope not in _SCOPES:
        raise HTTPException(status_code=422, detail="invalid scope")
    perms = await effective_permissions(ctx.user["id"])
    await _require_scope_slug(ctx, request, body.scope, perms)
    chosen = await _resolve_classification(
        ctx, body.classification, perms=perms, prompt_name=body.name
    )
    new_id = await _write_new_prompt(
        ctx,
        name=body.name,
        body=body.body,
        scope=body.scope,
        description=body.description,
        classification_id=chosen["id"],
        category=body.category,
        tags=body.tags,
        pack_label=body.pack_label,
        variables=body.variables,
        classification_code=chosen["code"],
    )
    # Respond from the row directly, NOT via the read predicate: a user
    # holding prompt.create.org but not prompt.use may create an org prompt
    # they cannot subsequently list (P6 gates reads on prompt.use) — the
    # create response itself must still confirm what was created.
    return await _record_by_id(new_id, ctx, perms)


@router.patch("/{prompt_id}")
async def update_prompt(
    prompt_id: str, body: PromptUpdate, ctx: CurrentUser, request: Request
):
    row, perms = await _get_visible_or_404(ctx, prompt_id)
    if not _can_edit(row, user_id=ctx.user["id"], perms=perms):
        await audit(
            "authz.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"required": _CREATE_SLUG[row["scope"]],
                    "path": request.url.path},
        )
        raise HTTPException(status_code=403, detail="forbidden")

    classification_id = None
    new_code = None
    if body.classification and body.classification != row["code"]:
        chosen = await _resolve_classification(
            ctx, body.classification, perms=perms, prompt_name=row["name"]
        )
        classification_id, new_code = chosen["id"], chosen["code"]

    fields = {
        "name": body.name, "description": body.description,
        "body": body.body, "category": body.category,
        "pack_label": body.pack_label,
    }
    sets, params = [], {"id": prompt_id}
    for col, val in fields.items():
        if val is not None:
            sets.append(f"{col} = :{col}")
            params[col] = val
    if body.tags is not None:
        sets.append("tags = :tags")
        params["tags"] = body.tags
    if body.variables is not None:
        sets.append("variables = CAST(:variables AS jsonb)")
        params["variables"] = json.dumps(body.variables)
    if classification_id is not None:
        sets.append("classification_id = :cls")
        params["cls"] = classification_id
    if not sets:
        return await _record_by_id(prompt_id, ctx, perms)
    sets.append("updated_at = now()")

    version_bump = body.body is not None or body.variables is not None
    async with get_engine().begin() as conn:
        await conn.execute(
            text(f"UPDATE prompts SET {', '.join(sets)} WHERE id = :id"), params
        )
        if version_bump:
            await conn.execute(
                text(
                    "INSERT INTO prompt_versions (prompt_id, version_no, body, "
                    "variables, saved_by) SELECT :p, "
                    "COALESCE(MAX(version_no), 0) + 1, :b, CAST(:v AS jsonb), :u "
                    "FROM prompt_versions WHERE prompt_id = :p"
                ),
                {
                    "p": prompt_id,
                    "b": body.body if body.body is not None else row["body"],
                    "v": json.dumps(
                        body.variables if body.variables is not None
                        else row["variables"]
                    ),
                    "u": ctx.user["id"],
                },
            )
    await audit(
        "prompt.update", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="prompt", target_id=prompt_id,
        detail={"name": body.name or row["name"], "scope": row["scope"],
                "fields": sorted(k for k in params if k != "id"),
                **({"classification": new_code} if new_code else {})},
    )
    return await _record_by_id(prompt_id, ctx, perms)


@router.delete("/{prompt_id}")
async def delete_prompt(prompt_id: str, ctx: CurrentUser, request: Request):
    row, perms = await _get_visible_or_404(ctx, prompt_id)
    if not _can_edit(row, user_id=ctx.user["id"], perms=perms):
        await audit(
            "authz.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"required": _CREATE_SLUG[row["scope"]],
                    "path": request.url.path},
        )
        raise HTTPException(status_code=403, detail="forbidden")
    # PRM-06: archive, never hard-delete. The row and its version history
    # stay; prompt_visible hides it, and a prompt manager can restore it.
    # The audit action keeps its name so existing audit queries still match.
    async with get_engine().begin() as conn:
        await conn.execute(
            text("UPDATE prompts SET archived_at = now(), "
                 "archived_by = :u WHERE id = :id AND archived_at IS NULL"),
            {"id": prompt_id, "u": ctx.user["id"]},
        )
    await audit(
        "prompt.delete", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="prompt", target_id=prompt_id,
        detail={"name": row["name"], "scope": row["scope"],
                "classification": row["code"], "archived": True},
    )
    return {"ok": True, "archived": True}


@router.post("/{prompt_id}/restore")
async def restore_prompt(prompt_id: str, ctx: CurrentUser, request: Request):
    """PRM-06: bring an archived prompt back. Same predicate (archived rows
    included) and the same edit rule as delete; a caller who could not
    have archived it gets the same 404/403 as for any other prompt.
    Idempotent: restoring a live prompt changes nothing."""
    row, perms = await _get_visible_or_404(ctx, prompt_id, include_archived=True)
    if not _can_edit(row, user_id=ctx.user["id"], perms=perms):
        await audit(
            "authz.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"required": _CREATE_SLUG[row["scope"]],
                    "path": request.url.path},
        )
        raise HTTPException(status_code=403, detail="forbidden")
    if row["archived_at"] is not None:
        async with get_engine().begin() as conn:
            await conn.execute(
                text("UPDATE prompts SET archived_at = NULL, archived_by = NULL "
                     "WHERE id = :id"),
                {"id": prompt_id},
            )
        await audit(
            "prompt.restore", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, target_type="prompt",
            target_id=prompt_id,
            detail={"name": row["name"], "scope": row["scope"],
                    "classification": row["code"]},
        )
    return await _record_by_id(prompt_id, ctx, perms)
