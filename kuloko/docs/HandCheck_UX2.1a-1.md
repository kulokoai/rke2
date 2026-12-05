# Hand check — WP-UX2.1a-1 (α′ · β′ · γ′)

**Tester: `admin`.** Cassie no longer holds `groups.manage` (removed from `Administrators` during the
2026-08-17 session), so she cannot perform Part A. ~15 minutes.

---

## ⚠️ READ THIS FIRST — the last run tested the wrong code

**The 2026-08-17 hand check ran against a UI bundle built on 2026-08-14, a day before `3100f75`
landed.** None of WP-UX2.1a's UI changes were in it. Proof is in
`docs/WP-UX2.1a-1_Assumptions_Confirmed.md` §8.0 — the served bundle still contained the *old* strings
(`checklist is read-only`, `kubectl -n rag logs`) and none of the new ones.

**Consequences for this sheet:**

1. **Part A must be run from scratch, not "just the failed steps".** The steps that were marked ✅ were
   measured against different code, so they are not evidence either.
2. **The UI has been rebuilt** as part of WP-UX2.1a-1 and the served bundle was verified to contain this
   WP's code. You are now testing real source.
3. **Part B (W1 step 42) does NOT need re-running.** It exercised `GET /api/compartments` on the upload
   picker, which neither commit touched, so the stale build was irrelevant to it. **It stays closed.**

**Before you start, confirm you are on fresh code:** hard-reload the browser (Ctrl-Shift-R). On the
Groups screen, `Administrators` must show a reason starting **"Fixed by seed"**. If you see
*"the checklist is read-only"*, you are on a cached bundle — clear cache and reload before continuing.

---

# PART A — Groups & Permissions (α′)

The rule being checked, which is **not** "system groups are read-only":

| On a system group | Permitted? |
|---|---|
| Change **membership** of `Administrators` | **YES** — this is how you add/remove an administrator |
| Change **permissions** | no — fixed by seed |
| Change the **clearance ceiling** | no — fixed by seed |
| Change **anything** on `All Users` | no — it is every account by construction |

### Step 1 — `Administrators`: Save exists, and it tells the truth

1. \[ ] **`admin`:** open **Groups & Permissions**, select **`Administrators`**.
2. \[ ] A visible note says **"Fixed by seed — a system group's permissions and clearance ceiling can't
   be changed."** and goes on to say **membership IS editable here.**
3. \[ ] The **permission checkboxes are disabled.**
4. \[ ] The **Clearance ceiling** dropdown is **disabled.**
5. \[ ] The **member checkboxes on the right are ENABLED.** *(This is the capability the last run
   correctly insisted on: "There has to be a Save button here.")*
6. \[ ] Any **Agent members** checkboxes are **disabled** — agents may not join a system group.
7. \[ ] **"Save changes" is ENABLED.** *(Not hidden. Not greyed.)*

### Step 2 — 🔴 The core check: Save reports per writer, not one blanket success

8. \[ ] Tick or untick **one member** (pick one you can safely restore — see step 11).
9. \[ ] Click **Save changes**.
10. \[ ] 🔴 The message reads **"Members updated for "Administrators"."** — and does **NOT** read
    *"Saved "Administrators" — changes take effect immediately."*
    **That old sentence is the defect.** It was true about members and misleading about permissions in
    the same breath. If you see it, stop and tell Mub.
11. \[ ] **Restore the membership you changed in step 8**, and confirm Save reports the same way.

### Step 3 — `All Users`: nothing is writable, so there is no Save

12. \[ ] Select **`All Users`**.
13. \[ ] The note explains it contains **every account by construction**.
14. \[ ] Permission checkboxes, ceiling **and** the member list are all disabled.
15. \[ ] 🔴 **"Save changes" is DISABLED** — here, unlike `Administrators`, nothing can be written.
16. \[ ] Click it anyway. **Nothing happens** — no success message, no red error.

### Step 4 — Positive control. Do not skip.

17. \[ ] Select any **non-system** group (no `system` chip).
18. \[ ] Checkboxes, ceiling and Save are all **enabled**.
19. \[ ] Tick a permission → **Save** → you get *"Saved "<group>" — changes take effect immediately."*
20. \[ ] **Untick it and Save again**, leaving the group as you found it.

> Without Part 4, every "disabled" above could be passing because the screen is broken outright.

---

# PART B — Unsaved work survives the left nav (β′)

**This is the finding that mattered most: last time, ticking permissions and clicking the sidebar
discarded the work silently.**

### Step 5 — The new-group path (the exact failure recorded last time)

21. \[ ] Create a group with **`+`** — call it `UX2 Test 2`.
22. \[ ] Tick **two or three permissions**. Do **not** save.
23. \[ ] An **"Unsaved changes"** badge appears near Save.
24. \[ ] 🔴 Click **Prompt Library** (or any left-nav entry). **You are warned** about unsaved changes.
25. \[ ] Choose **Cancel / stay.** You remain on the group and **your ticks are still there.**
26. \[ ] Click the nav again and this time **confirm.** It navigates away.
27. \[ ] Come back to **Groups & Permissions** and select `UX2 Test 2`. It reads **`0 permissions`** —
    correct, because you chose to discard. *(Last time this happened with **no warning at all**.)*
28. \[ ] Now tick permissions again and **Save** this time. Navigate away — **no warning** (nothing
    pending). Return: the permissions are **still there.**
29. \[ ] Delete `UX2 Test 2` to leave the box as you found it.

### Step 6 — A clean form must never nag

30. \[ ] Select a group, change **nothing**, click a left-nav entry. **No warning.**
31. \[ ] 🔴 At no point does a **browser-native "Leave site?" popup** appear. That is deliberate — if you
    see one, it is a defect.

### Step 7 — Same guard elsewhere

32. \[ ] Open **Prompt Library → Prompt Builder**, type into the template, then click a left-nav entry.
    **Same warning, same badge.**
33. \[ ] Note: the **Prompt Library list itself** has no unsaved indicator, and that is **correct** — a
    list of filters has no unsaved work. Only the Builder does.

---

# PART C — `no-content` at rendered pixels (γ′)

Last time this used `ScrabbleJo.pdf`, which returned **`Indexed — 2 chunks, searchable`** — it had
extractable text, so the path was never exercised. **The wording is still unverified at pixels.**

**Mub — make a valid fixture first.** A genuinely text-free file, not merely a short one:

```bash
docker exec kuloko-pre-ingest python -c "
import fitz, base64, sys
doc = fitz.open(); page = doc.new_page(width=200, height=200)
pm = fitz.Pixmap(fitz.csGRAY, fitz.IRect(0,0,64,64), 0); pm.clear_with(128)
page.insert_image(page.rect, pixmap=pm)   # FULL-PAGE raster = a real scan
sys.stdout.write(base64.b64encode(doc.tobytes()).decode())
" | base64 -d > /tmp/no-text-page.pdf
```

*(This is `checkpoint_wp_ux1.sh`'s own generator. A **partial**-coverage image reads as a figure and
Docling emits a placeholder the chunker counts as text — that gotcha cost a run once already. Do not
substitute `ScrabbleJo.pdf` or `C3 Handcheck.pdf`; both yield text.)*

34. \[ ] Upload `/tmp/no-text-page.pdf`.
35. \[ ] 🔴 The upload row reads **"No extractable text — this document won't be searchable."** —
    **verbatim.**
36. \[ ] It is styled as a **warning** — amber, with **⚠**. **Not** a red error, **not** a green ✓, and
    the word **"failed" must not appear.**
37. \[ ] In the document register, use the status filter → **No content**. The document is listed there.
38. \[ ] Delete the test upload afterwards.

> Why the wording is locked: the upload *succeeded* — the file is stored and the receipt is honest. What
> failed is only searchability. "Failed" would be untrue; a bare ✓ would be worse.

---

## Afterwards — for Mub

* \[ ] Confirm the non-system group from Part 4 and `Administrators`' membership are both as found.
* \[ ] `UX2 Test 2` deleted; the Part C upload deleted.
* \[ ] Any 🔴 ❌ — steps 10, 15, 24, 31, 35 — is a finding: log it, fix it, re-run
  `bash docs/checkpoint_wp_ux2_1a_1.sh` before it is considered closed.
* \[ ] **Before any future hand check: confirm the UI bundle matches HEAD.** This is the second thing
  that cost a session. One command:
  ```bash
  docker exec kuloko-rag-ui sh -c "grep -rlF 'Fixed by seed' /app/.next/server | head -1"
  ```
  Empty output means the bundle predates WP-UX2.1a-1 — rebuild with
  `docker compose -p kuloko build rag-ui && docker compose -p kuloko up -d rag-ui` before testing.
* \[ ] File the completed sheet in `~/kuloko/docs/` and commit it.
