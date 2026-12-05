# WP-UX2.1a — hand check (short)

**Tester: Cassie** (she is in `Administrators`, so she can open the Groups screen). ~10 minutes.

**Why this exists at all.** Every assertion in this WP is scripted except the one that matters most:
the original defect was **a success message appearing where nothing had happened**. No test can tell
you a screen *looks* honest. `WP-W1_HandCheck_Cassie_Alba.md` step 42 is the standing reminder of what
a green script is worth on its own.

Mark ✅ / ❌. Anything ❌, note the step number and what you actually saw.

---

## Part 1 — A system group refuses honestly (α)

1. \[ ] **Cassie:** open **Groups & Permissions** and select **`Administrators`** in the left list.
2. \[ ] A visible message says **"System groups can't be modified."** — on the screen, not in a tooltip
   you have to hunt for.
3. \[ ] The **permission checkboxes are visibly disabled** (greyed, not clickable).
4. \[ ] The **Clearance ceiling** dropdown is visibly disabled.
5. \[ ] The **member checkboxes** on the right are visibly disabled.
6. \[ ] 🔴 The **Save changes** button is **visibly disabled**. There is **no enabled Save on this
   path.**
7. \[ ] Try clicking Save anyway. **Nothing that looks like success appears** — no *"Saved …"*, no
   green flash, no notice. (A raw red API error would also be a ❌ here: the point is that you never
   reach the server at all.)
8. \[ ] Select **`All Users`**. Repeat steps 2–7. Same result, and the reason names *All Users*
   correctly (it holds no permissions by seed).

> **What "correct" looks like:** the controls are *present but visibly dead, with a stated reason* —
> the same idiom as W1's visible-but-disabled Deploy button. A control that vanishes entirely, or one
> that looks live and then errors, are both ❌.

## Part 2 — The positive control (α). **Do not skip this.**

9. \[ ] Select any **non-system** group (anything without the `system` chip — e.g. `Class Two Outside`).
10. \[ ] The checkboxes, the ceiling dropdown and **Save** are all **enabled** — normal, as before.
11. \[ ] Tick a permission, click **Save changes**, and confirm you get *"Saved … — changes take effect
    immediately."*
12. \[ ] **Untick it again and Save**, so the box is left as you found it.

> Without Part 2, Part 1 could be "passing" because the whole screen is broken.

## Part 3 — Unsaved work is not silently discarded (β)

13. \[ ] On that same non-system group, tick a permission but **do not save**. An **"Unsaved changes"**
    badge appears near the Save button.
14. \[ ] Click a **different group** in the left list. 🔴 You get a **warning** asking whether to discard.
15. \[ ] Choose **Cancel**. You stay on the group you were editing and **your tick is still there.**
16. \[ ] Click the other group again and this time **confirm**. It switches, and the new group shows
    **no** "Unsaved changes" badge.
17. \[ ] Go back, tick nothing, and click another group. **No warning at all** — a clean form must never
    prompt. (This is the half that makes the warning worth having.)
18. \[ ] **No browser-level "Leave site?" popup appears at any point.** That is deliberate; if you see
    one, it is a ❌.

*Optional, same mechanism elsewhere:* open the **Prompt Builder**, type into the template, and click
**← Library** — you should get the same warning and the same "Unsaved changes" badge.

## Part 4 — The dashboard message names no infrastructure (γ)

19. \[ ] Get the dashboard failure message on screen (ask a question with **Output → Dashboard** while
    dashboards are failing; if they are working, Mub can point you at the message another way).
20. \[ ] 🔴 The message mentions **no** commands and **no** infrastructure: no `kubectl`, no
    `./auto/deploy.sh`, no `git pull`, no `docker compose`, no *Node-RED*, no *Ollama*, no *rag*
    namespace.
21. \[ ] It tells you the feature is unavailable, that your question was not lost, and **who to
    contact**.

---

## Afterwards — for Mub

* \[ ] Confirm the non-system group used in Part 2 is back as it was (step 12).
* \[ ] Any 🔴 ❌ — steps 6, 14, 20 — is a finding: log it, fix it, re-run
  `bash docs/checkpoint_wp_ux2_1a.sh` before it is considered closed.
* \[ ] File this sheet completed, in `~/kuloko/docs/`, and commit it (`docs/` is the change-management
  record).
