# Prompt Library QA Checklist

## Access and visibility

- [ ] Authenticated user can open `/prompts`.
- [ ] User sees shared prompts plus their own private prompts.
- [ ] User does not see other users' private prompts.

## Prompt builder

- [ ] User can create private prompt with name, description, tags, and body.
- [ ] Token insertion flow adds placeholders in `[variable_name]` format.
- [ ] Editing a prompt updates body/tags/metadata correctly.

## RBAC

- [ ] Regular user cannot create or edit shared prompts.
- [ ] Admin can create/edit/archive shared prompts.
- [ ] Superuser can create/edit/archive shared prompts.
- [ ] Superuser does not gain unrelated admin-only routes (`/admin`, `/dashboard`).

## Import and seed

- [ ] Admin/superuser can import prompts from JSON via Prompt Library import panel.
- [ ] Import summary returns created/updated/skipped counts.
- [ ] Invalid rows are reported without failing valid rows.
- [ ] Seed script imports prompts from `knowledge-repo/examples/prompt-library.sample.json`.

## Chat integration

- [ ] Prompt picker is available in both hero and active conversation composer states.
- [ ] Variable input form renders required token fields.
- [ ] Apply inserts rendered prompt into composer without auto-sending.
- [ ] Unlock toggle allows editing fixed prompt text intentionally.
