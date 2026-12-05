# Project Rules

## Deployment
- This repo is the appliance. The only deployment path is `auto/deploy.sh` on the Ubuntu server.
- `compose/` (`compose/deploy.sh`) runs the stack on a workstation. It is not how an appliance is deployed.
- Do not deploy from this Windows checkout. It has no kubectl to the server.

## Code change routing (stop the dual-path confusion)
There are two deployment trees. Treat them as **different products**, not two places that must stay in sync.

| Change | Edit | Do not |
|---|---|---|
| Appliance / server / production | Source under `backend/`, `ui/`, `docling/`, etc. **and** manifests under `auto/` | Touch `compose/` |
| Workstation docker-compose only | `compose/` **only when the user says the change is for compose/workstation** | Retag or rewrite `auto/` “for parity” |
| Shared application logic | The source once (`backend/`, `ui/`, …). Deploy story is still `auto/deploy.sh` | Duplicate the same edit into both `auto/` and `compose/` unless asked |

Hard rules for agents:
1. **Default to the appliance.** If the user does not name compose/workstation, assume k3s / `auto/deploy.sh`.
2. **Never “also update compose”** for image tags, env, ports, healthchecks, or new services unless the user explicitly asks for the workstation stack.
3. **Never retag Compose** because an `auto/*.yaml` image or env changed. Compose may lag; that is expected.
4. **New services** for the appliance: own manifest under `auto/`, applied by `auto/deploy.sh`. Do not add them only under `compose/`.
5. When unsure which path, **ask once** naming both options; do not edit both while waiting.

## Package Manager
- **Do NOT use `pnpm`** on this Windows workstation. It is not available and not supported here.
- Use `npm` instead for all package management tasks (install, run scripts, etc.).

## CI / GitHub Actions
- **Do not add** a Shell File Integrity GitHub Actions workflow (`.github/workflows/sh-integrity.yml` or equivalent). It was removed on purpose; the user does not want failure emails on every `.sh` push.
- Optional local check only: `bash ci/test-sh-integrity.sh` on Ubuntu before committing new `.sh` files (executable bit + LF + shebang).
