# Appliance Versioning

## Scheme

Format: `vMAJOR.MINOR.BUILD[-LABEL]`

| Field    | Meaning                                                              | Bumped by         |
|----------|----------------------------------------------------------------------|-------------------|
| `MAJOR`  | Production line. `0` means pre-release; first GA build is `1.0.0`.   | Manual            |
| `MINOR`  | User-visible feature releases inside a major line.                   | Manual            |
| `BUILD`  | Monotonic build counter; advances every push.                        | `pre-push` hook   |
| `LABEL`  | Optional suffix (`pre-release`, `alpha`, `beta`, ...). Empty = none. | Manual            |

Initial release: **`v0.1.0-pre-release`**.

Examples:

- `v0.1.0-pre-release` - shipping initial pre-release.
- `v0.1.42-pre-release` - 42 pushes later, still on the same minor line.
- `v0.2.0-pre-release` - new minor (`bump-version.cjs minor` resets build to 0).
- `v1.0.0` - first production build (`bump-version.cjs major`, then `label ""`).

## Source of truth

`ui/version.json` (committed):

```json
{
  "major": 0,
  "minor": 1,
  "build": 0,
  "label": "pre-release"
}
```

The UI imports it directly via [`ui/src/lib/version.ts`](../../ui/src/lib/version.ts) and renders the formatted string in the About modal in the user/profile menu.

## Bump CLI

```bash
node scripts/bump-version.cjs show           # print current
node scripts/bump-version.cjs build          # +1 build
node scripts/bump-version.cjs minor          # +1 minor, reset build
node scripts/bump-version.cjs major          # +1 major, reset minor + build
node scripts/bump-version.cjs set 0.3.0      # explicit value
node scripts/bump-version.cjs label beta     # change suffix
node scripts/bump-version.cjs label ""       # clear suffix
```

The script exits non-zero on bad input and prints `before -> after` on success.

## Push-time auto-bump

`.githooks/pre-push` increments the build on every push. Two-step push by design:

1. `git push` -> hook bumps build, creates `chore: bump build to N`, aborts.
2. `git push` -> hook sees the bump commit at HEAD and lets the push through.

One-time setup per clone (otherwise Git ignores `.githooks/`):

```bash
git config core.hooksPath .githooks
```

Bypass for hotfixes or doc-only pushes you do not want to advance the counter:

```bash
git push --no-verify
```

The hook also self-skips during in-progress merges, rebases, and cherry-picks.

## When to bump what

- **Build** - automatic. Never edit by hand.
- **Minor** - bump when a user-visible feature ships (new dashboard mode, new admin
  surface, new contract). Update the relevant docs in `knowledge-repo/` in the same
  PR.
- **Major** - bump when crossing the production line (pre-release -> 1.0) or when a
  later production line introduces a breaking change a user would notice. Clear or
  swap the label as part of the same change.

## Surfacing the version

Today the version is displayed in the About entry of the user/profile menu in the
left sidebar. Anywhere else that needs the version should import from
`@/lib/version` rather than re-reading the JSON, so a future move to a runtime
endpoint stays a single-file change.
