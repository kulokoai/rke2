# Kuloko — pre-migration repository security review

**Date:** 2026-08-04 · **Reviewers:** Mub Rogers, with Claude · **Repo:** `~/gbox2` on MUBAI,
branch `phase1b-value`, **no remote at time of review**.
**Purpose:** scan the full history for credentials before the first push to the new GitHub
organisation, and record the decisions taken — including what was deliberately *not* done.

---

## 1. Why this exists

The repository is moving to a new GitHub organisation with stricter change management. Anything in
history is effectively permanent once pushed, so the scan had to happen **before** the remote existed —
the only point at which remediation costs nothing but local churn.

## 2. Scope of the scan

Three passes over both the working tree and the full history (`git log --all`):

1. **Filename patterns** — `.env`, `secret`, `credential`, `.pem`, `.key`, `id_rsa`, `token`, across
   tracked files and every file ever added.
2. **Content patterns** — assignments of the shape `password|secret|api_key|token = "…"` with 8+
   character values.
3. **Per-revision value inspection** of every candidate file, using **length and count probes only** —
   no secret values were printed to a terminal or shared at any point.

## 3. Findings and disposition

| # | Item | State | Assessment | Action |
|---|------|-------|------------|--------|
| 1 | `auto/tls.key` + `auto/tls.crt` | in history; **absent from working tree and disk** | Self-signed dev cert: `subject = issuer = CN = rag.local`, valid 2026-03-14 → 2027-03-14. No public trust chain; useful only against a machine that explicitly ran `scripts/windows-trust-rag-tls.ps1`. Live TLS comes from `/etc/caddy/certs/rag.{crt,key}` (mounted, never tracked) or cert-manager. | **No rotation required** (files already gone). Added to `.gitignore`. **History preserved** — see §4. |
| 2 | `auto/02-secrets.yaml` | **tracked, real values in all 3 revisions incl. HEAD** | Kubernetes `Secret` for the `rag` namespace. `POSTGRES_USER` (4 chars), `POSTGRES_PASSWORD` (**8 chars — weak on its own terms**). Distinct from the running appliance, which uses `kuloko_admin` / `kuloko` via `compose/`. | **ROTATED** to a 32-char `openssl rand -base64 24` value. **Untracked** (`git rm --cached`), `.gitignore`d, and replaced in-repo by `auto/02-secrets.yaml.example` with empty values — matching the existing `compose/.env.example` / `ui/.env.example` pattern. |
| 3 | `frontbackendpassword.md` | tracked | All 3 revisions scanned: **no base64-shaped blobs ≥24 chars**. Placeholder text (`<paste the secret here>`). | No action. *Housekeeping:* a loose working note at repo root; belongs in `docs/` or deleted. |
| 4 | `jsonsecret.md` | in history, since removed | All 3 revisions scanned: **no credential-shaped content**. | No action. |
| 5 | `auto/deploy.sh` | tracked | Grep hits are `openssl rand -base64 32` / `-hex 8` **generating** secrets at deploy time, then piping to `kubectl --from-literal`. This is the correct pattern. | **No action — working as intended.** |
| 6 | `compartment-smoke-password-55`, `retrieval-eval-password-55` | tracked, in `tests/` | Hardcoded **test-fixture** passwords for ephemeral `zz-smoke-*` accounts, swept by `tests/wp_teardown.py` and by the acceptance suite's Part 1 teardown. Never valid for a real account. | **Accepted as-is.** Documented in the handoff §3. Reconsider only if the repo ever becomes public. |

## 4. The one deliberate non-action: history was NOT rewritten

`git filter-repo` would have removed items 1 and 2 from history cleanly, preserving every commit message
and the structure — **but it rewrites every commit SHA.**

The project's documentation is dense with SHA references: the handoff's §7 commit-lineage table, every
`WP-*_Findings.md`, the additive-only proofs (`git diff 90a0279 -- …`), and several checkpoint script
headers. Those references *are* the provenance of the security model — one commit per work package, each
carrying its locked scope in the message, from `70023c8` (WP-C0) through `053910d` (WP-C6.1).

**Decision: preserve the SHAs.** After rotation, history contains a dead 8-character password for a
deployment path not currently in use, plus a self-signed local dev key with no attack value, in a
**private** repository shared between two people.

**Revisit this decision if any of the following become true:**

- the repository will be made **public**, or shown to a customer, auditor, or acquirer;
- Paul's change-management standard is *"no credential in history, ever"*;
- the rotated credential is found to have been **reused** for anything still live.

If it is revisited, the sequence matters: **rewrite BEFORE tracking `docs/`**, read
`.git/filter-repo/commit-map`, patch the SHA references in the docs from that map, and record an
old→new mapping table in the handoff. Rewriting after `docs/` is tracked means patching them twice.

## 5. Controls added

- `.gitignore` now excludes `auto/tls.key`, `auto/tls.crt`, `auto/*.key`, `auto/*.crt`,
  `auto/02-secrets.yaml`, `.env`, and `docs/run-logs/`.
- `auto/02-secrets.yaml.example` tracked in place of the real manifest.
- `docs/` is now **tracked** (previously standing finding #4): under the new process the WP kickoff
  briefs, `checkpoint_wp_*.sh` scripts, assumptions docs and findings docs **are** the change-management
  record, so they belong in the repo rather than beside it. `docs/run-logs/` remains excluded as
  regenerable evidence.

## 6. Recommended follow-ups in the new repository

1. **Secret scanning at the platform level** — enable GitHub secret scanning and push protection on the
   organisation, so this review is a one-off rather than a recurring manual task.
2. **`.env` pattern** — `.gitignore` currently has a bare `.env`, which does not match nested paths.
   Change to `**/.env` if any subdirectory acquires one.
3. **Signed commits.** The product ships attestable audit trails and evidentiary legal holds; an
   unattested commit history is an odd contrast. Low cost to adopt at the start of a new repo, high
   friction to retrofit.
4. **Move or delete the loose root-level notes** (`frontbackendpassword.md`, and similar) — the kind of
   accumulation stricter change management should stop.
5. **Rotate `compartment-smoke-password-55` / `retrieval-eval-password-55`** if the repo ever goes
   public. They are harmless test fixtures, but they read badly in a security product.

---

*No secret value was printed, pasted, or transmitted during this review. All per-revision inspection
used count and length probes only.*
