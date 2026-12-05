# Prompt Library JSON Import Schema

## Purpose

JSON packs accepted by **`POST /api/prompts/import`** on **kuloko-api** (Caddy
`/api/*`). This is not a Next.js BFF route. The seed/sample file at
`/prompt-library.sample.json` is the same shape.

Gbox2 `visibility` / `system` / `[square]` tokens are accepted and mapped onto
this appliance’s `scope` + `{curly}` library. Soft-archive is still out of
scope (Phase 2 hard-delete remains).

## Endpoint

`POST /api/prompts/import`

- Session cookie + `X-Kuloko-CSRF` (same as other writes).
- **403 `forbidden`** if the caller holds none of `prompt.create.personal`,
  `prompt.create.org`, `prompt.create.system`.
- Each item is then gated by **that item’s target scope slug**. Missing slug
  → that item is recorded in `errors` with `"forbidden"`; the rest of the
  batch continues.
- Classification follows **D3** via the same helper as `POST /api/prompts`:
  omitted code → author’s clearance ceiling; above ceiling refused; below
  ceiling needs `classification.downgrade`.
- **`ownerUsername` is ignored.** Import always attributes the prompt to the
  caller. Looking up another account would be an existence oracle.

## Top-level shape

```json
{
  "overwrite": true,
  "prompts": []
}
```

- `overwrite` (optional, boolean, default `true`):
  - `true`: update an existing **visible and editable** match.
  - `false`: skip that item (`skipped`).
- `prompts` (required, array, 1–50 items).

## Prompt item schema

```json
{
  "name": "Morning Briefing Digest",
  "description": "Generate a structured morning briefing from overnight logs.",
  "body": "You are an experienced analyst... [division] ... [date]",
  "visibility": "shared",
  "scope": "system",
  "tags": ["Operations", "Briefing"],
  "system": true,
  "classification": "protected-a",
  "category": "Summarisation"
}
```

- `name` (required), `body` (required).
- `description`, `tags`, `category`, `pack_label` / `packLabel` optional.
- `classification` optional classification **code**. Omitted → ceiling.
- **Scope resolution** (first match wins):
  1. `scope`: `personal` | `org` | `system`
  2. else `system: true` → `system`
  3. else `visibility: shared` or `org` → `org`
  4. else `visibility: private` or `personal` → `personal`
  5. else `personal`
- Body `[token]` markers matching `{curly}` token rules are converted to
  `{token}` on ingest.

## Matching for overwrite

A match is a prompt the caller **can already see and edit** with the same
`name` + `scope` (personal also requires the caller is owner). Above-clearance
or foreign-personal rows are invisible, so they cannot match — import creates a
new row rather than revealing them (D4).

## Response

```json
{
  "created": 1,
  "updated": 0,
  "skipped": 0,
  "errors": [{ "index": 1, "name": "Secret pack", "error": "forbidden" }]
}
```

## RBAC notes

- Not “admin/superuser only”. This appliance uses **create slugs**.
- A personal-only user may import private items; org/system items in the same
  file are `forbidden` and do not leak whether a same-named system prompt exists.
