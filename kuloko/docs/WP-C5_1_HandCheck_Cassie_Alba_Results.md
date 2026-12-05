# WP-C5.1 — hand check for Cassie & Alba

**What you're testing:** two small finishing touches on the compartments work —
- **The upload message ("cue"):** when you upload a document and tag it into a compartment, the
  screen now tells you what happened — and, importantly, warns you if the document won't show up
  in *your own* list afterwards.
- **Agents in the Groups editor:** agents (automated helpers) can now be shown and added/removed
  as members of a group, in the same admin screen where you manage people.

**You do NOT need to be technical.** It's clicking, uploading a test file, and reading the screen.

---

## Who does what

- **Cassie = the MANAGER** — the account that can tag documents into compartments and manage groups.
  Cassie does most of the doing here.
- **Alba = the PLAIN user** — an ordinary account with **no** management rights. Alba's main job is
  the *negative* check: confirming the admin controls simply **aren't there** for someone without
  permission.

### The golden rule (same as last time)

**Alba seeing "nothing" is the CORRECT result, not a bug.** If Alba has no agent-editing controls
and no admin screen, that's the system working. The only Alba-side problem is the opposite — Alba
being able to reach something she shouldn't.

---

## Before you start — ask Mub / admin to set up and hand you

- [✅] **Cassie's login** — MANAGER (can tag compartments + manage groups): __________________
- [✅] **Alba's login** — PLAIN user, no manage rights: __________________
- [✅ ] **A compartment Cassie is NOT a member of** (for the important cue wording): ______________
- [✅ ] *(optional)* **A compartment Cassie IS a member of** (for the other cue wording): __________
- [ ] **A test group** that has (or can have) an **agent** added to it: __________________
- [ ] **The name of a test agent** to add/remove: __________________
- [ ] Two small throwaway files to upload (any PDF/txt is fine — they're just test uploads).
- [ ] You both know how to upload a document in the app.

> Mub: Cassie needs to be able to *assign* a compartment on upload (the tagging permission), and
> needs at least one compartment she is **not** a member of — that's what triggers the key message.

---

# PART 1 — The upload cue (Cassie)

### Step 1 — Tag into a compartment Cassie is NOT a member of (the important one)
1. [✅] **Cassie:** upload a test file, and on the upload screen **choose the compartment you are NOT
       a member of**. Submit.

2. [✅ ] When it finishes, the done row shows a **message naming that compartment** and a clear warning
       along the lines of: *"…You are not a member, so it will not appear in your own register."*
3. [✅ ] **Confirm the warning is actually there** — this is the whole point of the fix. Without it, a
       tagged upload looks like it vanished. With it, you're told exactly why it won't be in your list.
4. [❌ ] **Cassie:** check your own document register — as the message warned, this document is **not**
       in your list. That's correct, and now you know *why* instead of thinking it failed.

### Step 2 — Tag into a compartment Cassie IS a member of (optional — needs that compartment)
5. [❌ ] **Cassie:** upload another test file and choose a compartment you **are** a member of. Submit.
6. [❌ ] The message names the compartment and says it's visible to members — **without** the "won't
       appear in your register" warning (because you *are* a member, so it will appear).
7. [❌ ] **Cassie:** check your register — this one **is** in your list.

	This one has been flaky.  Despite being a member of a compartment - compartments option did not display for Cassie on Ingestion

### Step 3 — Upload with NO compartment (the plain case)
8. [✅] **Cassie (or Alba):** upload a test file and pick **no compartment** at all. Submit.
9. [✅] The done row is the **plain, normal** completion — **no** compartment message, nothing extra.
       It should look exactly like uploading did before any of this work.

---

# PART 2 — Agents in the Groups editor (Cassie)

### Step 4 — See an agent as a group member
10. [✅] **Cassie:** open the admin **Groups** screen and open the test group's members editor.
11. [✅] If the group already has an agent member, it appears in the members list with a small
        **"agent" chip/label** (a slate-coloured marker) so it's clearly an agent, not a person.

### Step 5 — Add an agent
12. [✅] **Cassie:** add the test agent to the group through the members editor (same control you'd use
        to add a person), and save.
13. [✅] After saving, the agent shows up in the members list with its "agent" marker.

### Step 6 — Remove an agent
14. [✅] **Cassie:** remove that agent through the same editor, and save.
15. [✅] The agent is gone from the members list. (No error, clean removal.)

---

# PART 3 — The negative check (Alba)

### Step 7 — Plain user has no agent-editing / admin controls
16. [✅] **Alba:** log in and look for the admin **Groups** screen / the members editor.
17. [✅] **Alba should not have that admin control at all** — no group-member editing, no way to
        add/remove agents. If there's no such screen or button for her, that's a **PASS**.
18. [✅] **Alba:** you should also not see any compartment or group name you have no rights to. If
        nothing extra is visible, PASS.

---

## Recording your results

Mark ✅ pass / ❌ fail for each step; jot what you saw for any ❌. Hand back to Mub.

**Severity — two kinds, quite different:**

- 🔴 **Serious:** the Step 1 warning is **missing or wrong** (that's the fix not working); OR Alba
  (plain user) can reach the agent/group admin controls or sees a name she shouldn't (Steps 16–18).
  Flag these to Mub directly.
- 🟡 **Cosmetic / UX:** the cue wording reads awkwardly, the "agent" chip looks off, layout is clumsy,
  the message lingers or clears oddly. Worth noting, not urgent.

**Reminder:** Alba having **no** admin controls is the expected, correct result — not a failure.

---

### Quick reference — what should happen

| Action | Expected result |
|---|---|
| Cassie tags upload into a compartment she's **not** in | message names it **+ "won't appear in your register"** warning; doc absent from her list |
| Cassie tags upload into a compartment she **is** in | message names it, visible to members; doc **is** in her list |
| Cassie uploads with **no** compartment | plain done row, **no** message |
| Cassie opens Groups editor | agent members shown with "agent" chip; can add/remove agents |
| Alba (plain user) opens admin | **no** group/agent editing controls at all |
