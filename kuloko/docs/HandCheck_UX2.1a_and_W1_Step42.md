# Hand check — WP-UX2.1a (Cassie) + W1 steps 42–43 (Alba)

**Against:** `3100f75` · **Date run:** ____________ · **Run by:** ____________

**Two testers, two parts. Do not let one person do both** — Part B only proves anything when performed by
an account that is *not* a compartment manager, which is the entire reason step 42 has never been
validly tested.

**Marking:** `[✅]` pass · `[❌]` fail · `[—]` couldn't test, say why in Notes.
**🔴 = leak-sensitive. A failure there stops the session and gets written up before anything else.**

---

## Prerequisites — verify, do not assume

Three of the last five hand-check rounds produced a **vacuous pass** because a prerequisite was assumed.
Tick each only after you have actually checked it.

* [ ] **P1.** Cassie can log in.
* [ ] **P2.** Alba can log in.
* [ ] **P3.** Alba's account has been given `documents.compartment` (fixture `c2781f1`) — **without it she
  never sees the picker and Part B is untestable.**
* [ ] **P4.** The stack is healthy — 16 containers, `smoke_phase0.sh` green.

> If P3 fails, run `tests/step42_picker_fixture.sh` and re-check. Do not proceed on a hope.

---

# PART A — Cassie · WP-UX2.1a (~10 min)

*Cassie holds `compartments.manage` and admin group access. That is fine here; Part A is not
leak-sensitive.*

## A1 — the positive control. **Do this FIRST.**

If you skip this, everything after it can pass because the screen is broken rather than because the fix
works.

1. [ ] Open **Groups & Permissions** and select a **normal** group — `Manager` or `Classification Two`.
2. [ ] The permission controls are **enabled** — you can tick and untick.
3. [ ] **Save** works, and the change actually sticks after a page reload.

> **If A1 fails, stop.** Everything in A2 would then pass for the wrong reason.

## A2 — system groups refuse honestly (α)

4. [ ] Select **`Administrators`**.
5. [ ] The permission controls are **visibly disabled** — greyed, not merely unresponsive.
6. [ ] A **reason is shown on screen** saying system groups can't be modified. Write it here:
   `________________________________________________`
7. [ ] There is **no enabled Save** on this screen.
8. [ ] Repeat 4–7 for **`All Users`**. Same behaviour.

> What this replaces: Save previously reported **"Saved"** while writing nothing.
> A raw red error is a **partial** pass — note it. The point is a *disabled control with a reason*, not a
> 409 shown as a failure.

## A3 — unsaved work is no longer silently discarded (β)

9. [ ] On a **normal** group, change something. An **unsaved-changes indicator** appears.
10. [ ] Navigate away (or Cancel/Close). You are **warned** before the change is lost.
11. [ ] Choose to stay — your edit is **still there**.
12. [ ] Navigate away again and confirm — the edit is discarded, as you asked.
13. [ ] With **no** changes pending, navigate away. **No warning** — a nag on every exit is its own defect.
14. [ ] Repeat 9–13 on **one other editable screen** you happen to use (prompt, agent, workflow, upload
    form). Which: `__________________` Result: `__________________`

## A4 — no infrastructure instructions on screen (γ)

15. [ ] Anywhere an error or failure message appears during this session, it names **no**
    `kubectl`, `deploy.sh`, `docker compose`, or a namespace. Note any that does:
    `________________________________________________`
16. [ ] 🚩 **Specifically try a query that fails** (disconnect, or query while something is restarting).
    Write the message **verbatim**: `________________________________________________`

> 16 is targeted. Two strings in `queryStreamClient.ts` still name `./auto/deploy.sh`; they were
> **escalated, not fixed**, because that file is out of scope for the audit. Confirming whether a real
> user actually sees them decides whether that fix is urgent.

## A5 — locked wordings unchanged (δ)

17. [ ] On the upload form, the compartment default reads exactly **"No compartment change"** —
    **not** "None".
18. [ ] Upload a scanned/image-only PDF. The row ends as a **warning** reading
    **"No extractable text — this document won't be searchable."** — **not** "failed", and not a bare ✓.

---

# PART B — Alba · W1 steps 42–43 · 🔴 LEAK-SENSITIVE (~5 min)

**Alba must run this, not Cassie.** Cassie holds `compartments.manage`, and the picker returns *every
active compartment* to a manager **by design** — so with her the test cannot fail and proves nothing.
This is why step 42's earlier ✅ was withdrawn.

**Alba cannot open the workflow builder at all**, so this is done on the **upload form's compartment
picker**.

19. [ ] **Alba** logs in and opens the upload form.
20. [ ] The compartment picker is present. *(If not, P3 failed — stop.)*

## B1 — the positive control. **Read this before B2.**

21. [ ] **`ia-case-heron` IS listed** in the picker.

> **If 21 fails, B2 proves nothing** — an empty picker "passes" the leak check trivially. Stop and fix
> the fixture.

## B2 — the no-oracle check 🔴

22. [ ] 🔴 **`ia-case-kestrel` does NOT appear** — not in the dropdown, not in any tooltip, placeholder,
    autocomplete, or hint.
23. [ ] 🔴 Open the picker and **read every entry**. Write down the complete list:
    `________________________________________________`
24. [ ] 🔴 Use the browser's **find-in-page (Ctrl-F)** for `kestrel`. **Zero matches.**
25. [ ] 🔴 Nothing on screen says "some options are hidden", "N compartments unavailable", or anything
    implying more exist. **Silence is the correct behaviour here** — an explanation would itself be the
    leak.
26. [ ] Alba sees **no compartment name anywhere else** on the page — no chips, no counts, no help text.

> **Why this matters:** knowing that a compartment *exists* is itself sensitive. On a real deployment,
> `ia-case-kestrel` might be an active internal investigation, and its mere name appearing to someone
> outside it is the disclosure — before any document is ever opened.

> **If any 🔴 line fails: stop the session.** Do not continue to other checks. Record exactly what was
> seen and where. Treat it as a C2.1-class leak.

---

# Close

27. [ ] **Nothing executed.** Confirm no workflow ran and no agent was invoked during this session.
28. [ ] File this sheet, completed, in `~/kuloko/docs/`.
29. [ ] Any ❌ gets written into a findings doc **before** the next work package starts.

**Notes / anything that felt wrong even if it passed:**

```
_____________________________________________________________________

_____________________________________________________________________

_____________________________________________________________________
```

---

*Testers' note: several behaviours here are **deliberately** unhelpful — the picker's unexplained
omissions, the absence of any "you don't have access" message, identical error text where a more specific
message would be friendlier. These are anti-oracle choices, not defects. The register of them is in
`docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ. If something looks like a missing feature, check there before
reporting it.*

*This sheet itself names `ia-case-kestrel`. In a real deployment the sheet would be sensitive material —
worth remembering when this idiom is handed to a customer.*
