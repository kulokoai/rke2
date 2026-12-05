# Kuloko Phase 0 — 10-minute demo walkthrough (for Mike & Paul)

**Setup:** browser at `https://query.rag.local/` (serve mode; accept the
self-signed cert), a terminal on any LAN machine for the curl steps, an
authenticator app on your phone. Two accounts prepared in advance: the real
`admin`, and a demo analyst (e.g. `dcooper`) in a "Major Crime" group holding
`query.run`, `query.history.view`, `source.view`, `source.upload` only.

The through-line for the audience: **nothing reaches the pipeline without an
authenticated, role-checked, audited request — and you can watch the audit
trail happen live.**

## Minute 0-1 — Login is real
1. Open the appliance URL → login screen (no default credentials exist;
   the first admin can only ever be created from the box's console).
2. Log in as `admin` → **TOTP step** appears → enter the code from the phone.
3. Point out the sidebar: every nav item is permission-gated server-side.

## Minute 1-3 — Grounded, cited, audited query
4. Ask: *"What firm signed the T2 tax engagement letter and who was it
   addressed to?"* → grounded answer naming BDO Canada LLP, with sources.
5. Click the source pill → the original PDF downloads **through the
   authenticated gateway** (there is no anonymous file host anymore).
6. Open **Audit Log** → the `query.run` row is already there, carrying a
   question *hash* (not the question — queries may be case-sensitive
   material), latency, and your IP.

## Minute 3-6 — User & group administration per the wireframe
7. **User Management** → create `pnewman` → hand over the one-time temp
   password (shown once, forced change at first login).
8. **Groups & Permissions** → open the demo group → note the greyed-out
   admin-only slugs (`users.manage`, `audit.view`, ...) — the wireframe's
   disabled checkbox, enforced by the API, not the browser. Add `pnewman`
   to the group. Save — takes effect immediately (no re-login needed).

## Minute 6-8 — The boundary, demonstrated
9. Private window → log in as `pnewman` (forced password change) → sidebar
   shows Chat + Data Ingestion only. Query works.
10. Paste `/admin/users` into the URL bar → "You do not have permission" —
    and the API returned 403 with **zero data**.
11. Back in the admin window: Audit Log → filter `authz.` → there is the
    denial: actor `pnewman`, required slug `users.manage`, path, timestamp.

## Minute 8-10 — The side doors are gone
12. In the terminal (any LAN machine):
```bash
curl -sk -o /dev/null -w '%{http_code}\n' https://qdrant.rag.local/collections   # 404
curl -sk -o /dev/null -w '%{http_code}\n' https://ollama.rag.local/api/tags      # 404
curl -sk -o /dev/null -w '%{http_code}\n' https://nodered.rag.local/             # 404
curl -sk -o /dev/null -w '%{http_code}\n' -X POST https://query.rag.local/query -d '{}'  # 404 (old direct route)
curl -sk -o /dev/null -w '%{http_code}\n' -X POST https://query.rag.local/api/query \
  -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d '{"query":"x"}'   # 401 — auth required
for p in 6333 11434 5001 1880 5432 6379 9000; do nc -zv -w2 <BOX-IP> $p; done    # all refused
```
13. Close: *"Same pipeline Mike built — untouched — now behind a control
    plane with local accounts, TOTP, RBAC to the wireframe, and an
    append-only audit trail. Phase 1a (Protected A/B/C segregation) plugs
    into the classification tables that are already in this schema."*

**Fallback:** if wifi/DNS misbehaves, everything above also works from the
box itself with `--resolve query.rag.local:443:127.0.0.1`.
