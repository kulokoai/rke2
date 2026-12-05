# Kuloko — WPA-1 Governance Checkpoint: Test Script
*Tester: Cassie · Date: __________ · Build: WPA-1 (commit ec3af9b)*

## What you're testing (1 minute of context)
Kuloko just gained a "document governance" layer — documents can now record an
owner, review dates, and expiry. This first slice is **data + enforcement
only** (no new screens yet — those come next). Your job is to prove four
things:

1. Documents with **no** governance info behave exactly as before.
2. An **authorized** person can set governance info, and the change is audited.
3. An **unauthorized** person is cleanly refused, and the refusal is audited.
4. (Bonus) A document above someone's clearance doesn't even admit it exists.

## What you need
- A browser on `https://query.rag.local/` with your own login (Cassie).
- The MUBAI terminal (the black WSL window) for the command steps — ask Mub to
  open it and stay nearby: **two steps need passwords typed at a silent
  prompt** (nothing appears while typing — that's normal), and one of them is
  the admin password, which Mub may prefer to type himself.
- This sheet, to tick boxes and note anything odd. **If anything doesn't match
  the expected result, stop and note exactly what you saw — don't retry
  repeatedly.**

---

## Step 1 — The "nothing changed" test (browser only)

1. Log in at `https://query.rag.local/` as yourself (Cassie).
2. Go to **Data Ingestion**, upload any small test file (a one-line .txt is
   perfect, e.g. "The checkpoint code is MAPLE-7."), classification
   **Protected B**, and wait for the register to show it **indexed** with
   vectors.
3. Start a new chat and ask about it ("What is the checkpoint code?").

**Expected:** normal upload, normal indexed status, correct grounded answer
citing your file. Governance is optional — its absence changes nothing.

- [ ] Uploaded and indexed normally
- [ ] Query answered correctly with the file cited

4. In the terminal, confirm the document honestly has **no** governance row
   (replace the filename with yours):

```bash
docker exec kuloko-db psql -U kuloko_admin -d kuloko -c "SELECT * FROM document_governance WHERE document_name='YOURFILE.txt';"
```

**Expected:** `(0 rows)` — no row is the honest "unreviewed" state.

- [ ] 0 rows returned

---

## Step 2 — Authorized governance edit (terminal, admin password needed)

**2a. Log in as admin** (Mub types the password at the silent prompt):

```bash
umask 077; read -rsp "admin password: " PW; echo; curl -sk -c /tmp/kadm.jar -X POST https://query.rag.local/api/auth/login -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d "{\"username\":\"admin\",\"password\":\"$PW\"}"; echo; unset PW
```

**Expected:** a JSON blob describing the admin user (no error).

**2b. Set governance on a real document** — owner becomes Alba, review
interval 90 days, on `wcglp_E.pdf` (an Unclassified document already in the
register):

```bash
OWNER=$(docker exec kuloko-db psql -U kuloko_admin -d kuloko -tA -c "SELECT id FROM users WHERE username='Alba'"); curl -sk -b /tmp/kadm.jar -w '\nHTTP %{http_code}\n' -X PATCH "https://query.rag.local/api/documents/wcglp_E.pdf/governance" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d "{\"owner_user_id\":\"$OWNER\",\"review_interval_days\":90}"
```

**Expected:** `HTTP 200` and a governance object showing
`"owner": {"username": "Alba", ...}` and `"review_interval_days": 90` — and
**`review_date` still null**. (Setting an owner does NOT fake a review; the
document stays "unreviewed" until someone explicitly claims a review.)

- [ ] HTTP 200
- [ ] Owner = Alba, interval = 90
- [ ] review_date is still null

---

## Step 3 — Unauthorized attempt is refused (terminal)

Alba does **not** hold the governance permission, and the target document is
Unclassified (so she can *see* it — this isolates the pure permission
refusal). Alba types her password at the silent prompt:

```bash
umask 077; read -rsp "Alba password: " PW; echo; curl -sk -c /tmp/kalba.jar -o /dev/null -X POST https://query.rag.local/api/auth/login -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d "{\"username\":\"Alba\",\"password\":\"$PW\"}"; unset PW; curl -sk -b /tmp/kalba.jar -w '\nHTTP %{http_code}\n' -X PATCH "https://query.rag.local/api/documents/wcglp_E.pdf/governance" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d '{"department":"should-fail"}'
```

**Expected:** `{"detail":"forbidden"}` and `HTTP 403`.

- [ ] HTTP 403 forbidden

*(If Alba isn't available to type her password, Mub can substitute your own
Cassie login in the same command — you don't hold the permission either, so
the expected result is the same 403.)*

---

## Step 4 — The audit trail proves both (terminal, then browser)

**4a. Terminal check:**

```bash
docker exec kuloko-db psql -U kuloko_admin -d kuloko -c "SELECT action, success, detail FROM audit_log WHERE (action='document.governance.updated' AND target_id='wcglp_E.pdf') OR (action='authz.denied' AND detail->>'required'='documents.govern') ORDER BY id DESC LIMIT 3;"
```

**Expected:** a `document.governance.updated` row whose detail shows the
**old→new change per field** (`owner_user_id: null → <Alba's id>`,
`review_interval_days: null → 90`), and an `authz.denied` row for the refusal.

- [ ] Update row shows old→new per field
- [ ] Denied row present for the refused attempt

**4b. Browser check:** log in as admin, open **Audit Log**, and find the same
two rows in the UI (the governance update and the denial, with actor and
time).

- [ ] Both rows visible in the Audit Log screen

---

## Step 5 — Bonus (optional): clearance hides existence entirely

As **Alba** (Protected A), try the same PATCH against a **Protected B**
document, e.g. `NVPRS_Morning_Briefing_Day_4_Friday.pdf`:

```bash
curl -sk -b /tmp/kalba.jar -w '\nHTTP %{http_code}\n' -X PATCH "https://query.rag.local/api/documents/NVPRS_Morning_Briefing_Day_4_Friday.pdf/governance" -H 'Content-Type: application/json' -H 'X-Kuloko-CSRF: 1' -d '{"department":"x"}'
```

**Expected:** `HTTP 404` — *not* 403. Above her clearance, the document
doesn't exist as far as Alba can tell. (403 = "you may not do this to a
document you can see"; 404 = "there is nothing here for you." The system
never confirms the existence of documents above your level.)

- [ ] HTTP 404 (not 403)

---

## Step 6 — Cleanup

```bash
rm -f /tmp/kadm.jar /tmp/kalba.jar
```

Note: `wcglp_E.pdf` keeps its (harmless) governance data — owner Alba, 90-day
interval, unreviewed. Leave it: it becomes a useful living example when the
colours arrive in the next slice (it should show **Amber**, since it has an
owner but no review yet).

## Result

- Overall: **PASS / FAIL** (circle one)
- Anything unexpected (exact text/screenshot):

_____________________________________________
