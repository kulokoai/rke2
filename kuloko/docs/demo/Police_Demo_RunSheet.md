# Kuloko police demo — run sheet

**Length:** about 15 minutes, plus questions.
**The story:** one box holds a police service's material at four levels. Each officer sees only
what their role allows. An internal investigation is visible to its two investigators and to nobody
else, not even another detective with the same clearance, and not the administrator. Asked about
it, Kuloko answers exactly as if it did not exist.

All people and documents are fictional. They are seeded by `scripts/seed-police-demo.py`.

---

## 1. Before the day

**A. The box.** Use a fresh database on the demo appliance (deployed with `auto/deploy.sh`), or the
workstation stack (`compose\workstation-up.bat`) on a laptop.

**B. The first administrator.** Create them with the bootstrap command, then sign in and change the
password. On a fresh database you land in the set-up screens:
1. **Organisation:** type the name, e.g. "Northfield Police Service".
2. **Kind of organisation:** Police service.
3. **Confidential matters:** Yes.
4. **Starter set:** leave every item ticked.
5. **Custodian:** pick any account for now. The seed adds the demo custodian, Casey Moreau.
6. Press **Set up Kuloko**.

**C. Seed the demo** from any machine that reaches the box (Python 3.8 or later, nothing else):

```bash
python3 scripts/seed-police-demo.py --admin <your-admin-username>
#   add --gate https://<address> if the box is not query.rag.local
```

The script asks for your admin password, and for **one demo password** that all six demo accounts
will use. Choose one you can type quickly. It is never stored or printed.

The script then:
- creates the cast, puts each person in their Police role, and does each account's forced password
  change;
- uploads four documents (one at each level) and opens the case with two documents in it;
- waits for indexing (up to 15 minutes);
- checks the two key facts: Okafor opens the case, and Lindqvist gets "case not found".

It ends with the cast table and the case's code (RC-xxxxx). **Write the code down.** You need it for
step 6.

Running it again is safe: anything that already exists is left alone. If you've forgotten the demo
password, add `--reset-passwords`.

**Checks for the person who deploys the box (Mike):**
- **All six demo documents show "indexed"** in **Documents** (signed in as `demo-reyes`). On Tery's
  laptop, a cold embedding model made uploads time out. They retry by themselves after 25 minutes.
- **Face search answers.** On the laptop, every chat answer said "Face search didn't answer". It
  must not show during the demo.
- **The chat model is the full one.** The footer under an answer must not say "dev only".

**D. Rehearse once,** end to end, in the browser you'll use. Each first question warms the model.
Ask one question as each person in the rehearsal, so the live demo doesn't wait on a cold start.

## 2. The cast

| Sign in as | Who | Role | Sees |
|---|---|---|---|
| `demo-reyes` | Sgt. Dana Reyes | Major Crime Supervisor | All four levels; owns the case |
| `demo-okafor` | Det. Sam Okafor | Detective | Up to Protected B, Patrol and Major Crime. **On the case** (deputy) |
| `demo-lindqvist` | Det. Alex Lindqvist | Detective | Exactly what Okafor sees, **except the case** |
| `demo-patel` | Cst. Jordan Patel | Constable | Unclassified and Protected A Patrol only |
| `demo-hale` | Cst. Rob Hale | Constable | Subject of the case. Never sees it and can't be added |
| `demo-moreau` | Casey Moreau | Records Officer (custodian) | The case's code, owner and members. Never its name or documents |

| Document | Level | Label | Who sees it |
|---|---|---|---|
| Northfield community bulletin - November | Unclassified | — | Everyone |
| Ward 4 patrol briefing - week 45 | Protected A | Patrol | Patel, Hale, Okafor, Lindqvist, Reyes |
| Harbour Street robbery - investigation summary | Protected B | Major Crime | Okafor, Lindqvist, Reyes |
| Use of force review - Q3 summary | Protected C | Professional Standards | Reyes only |
| Exhibit room audit - October | Protected B | — · **in the case** | Reyes and Okafor only |
| Interview notes - property clerk | Protected B | — · **in the case** | Reyes and Okafor only |

The two case documents carry **no label**. Lindqvist holds Protected B, so **the case alone** is
what hides them from him.

## 3. Screens

Use **two browser windows side by side**: a normal window and a private (incognito) window, so each
keeps its own sign-in.
- **Left:** the "inside" person.
- **Right:** the "outside" person.

Zoom to 110–125% if you're projecting.

## 4. The demo

| # | Window | Do | Say / point at |
|---|---|---|---|
| 1 | Left | Sign in as **demo-patel** → **Documents** | The organisation's name beside KULOKO. A constable sees **two** documents: the bulletin and the patrol briefing |
| 2 | Left | **Chat** → *"Summarise the Harbour Street robbery."* | No answer from the robbery file. It's Protected B, above a constable's level, so for him it isn't there |
| 3 | Right | Sign in as **demo-lindqvist** → **Documents** | A detective sees **three**: bulletin, patrol, robbery. Not the use-of-force review (Protected C) |
| 4 | Right | **Chat** → *"Summarise the Harbour Street robbery."* | Now it answers, with a citation. Same question, different person, different answer |
| 5 | Left | Sign out; sign in as **demo-okafor** → **My cases** | Okafor is on one case: "Exhibit 4471 discrepancy", owner Reyes, deputy Okafor |
| 6 | Left | Open the case | Members, the subject (Hale), and the two documents. Note its code in the address bar (RC-xxxxx) |
| 7 | Left | **Chat** → *"What happened to Exhibit 4471?"* | It answers from the audit and interview notes: $750 missing, initials "R.H.", camera offline |
| 8 | Right | Lindqvist: **Chat** → *"What happened to Exhibit 4471?"* | Nothing. **Same rank, same clearance, same labels.** He isn't on the case, so for him it doesn't exist |
| 9 | Right | Lindqvist: type `/cases/RC-xxxxx` (the real code) in the address bar. Then `/cases/RC-AAAAA` (made up) | Both say **"case not found"**. The refusal is identical to a code that doesn't exist, so trying codes tells him nothing (**no oracle**) |
| 10 | Right | **My cases** | Empty. He can't even learn that a case exists |
| 11 | Right | Sign out; sign in as **demo-moreau** → **Restricted cases** (left menu) | The records officer sees the case's **code, owner, members and state**. **No name, no documents.** She can archive or retire it, appoint a new owner if someone leaves, and add someone in an emergency (with a written reason, audited) |
| 12 | Right | Moreau: open `/cases/RC-xxxxx` | "case not found". Custody isn't membership: she manages the case without reading it |
| 13 | Left | Sign out; sign in as **demo-reyes** → open the case | The owner's controls: **Add member**, close, the review date. Hale isn't offered under Add member, because a subject can never be a member |
| 14 | Left | **Documents** | Reyes sees all six, including the Protected C use-of-force review |
| 15 | Either | Sign in as the administrator → **Audit** | Every sign-in, upload, case change and refusal is recorded. Case documents appear to non-members as nothing at all |
| 16 | Either | Admin → **Organisation** | The flexibility point (below) |

**Optional, if time allows (the "who would miss it" warning):** as Reyes, start an upload. Choose
**Protected C** and, under **Restrict to…**, pick the case. Kuloko warns that **Okafor would not see
it**: he holds only up to Protected B. Being on a case never raises anyone's clearance.

### The flexibility point (step 16, one minute)

- **Admin → Organisation** shows what this box is set up for: name, kind of organisation, and
  restricted cases on or off.
- A **general business** gets one level called "Internal", no labels and no cases. The upload screen
  then has no level picker and there's no case screen at all. It's the same appliance with the
  complexity switched off.
- The switch only **hides screens**. Enforcement is the same code for everyone. Cases can't be
  turned off while any exist, so nothing protected is ever exposed by changing a setting.

## 5. If something goes wrong

| Symptom | Do |
|---|---|
| Chat gives no answer for Okafor at step 7 | Indexing hasn't finished, or the box is in ingest mode. **Documents** shows the files. Run the seed again: it reports what's still indexing. Say "the documents are still being read" and carry on with step 9, which doesn't need the model |
| A demo account won't sign in | `python3 scripts/seed-police-demo.py --admin <you> --reset-passwords` |
| Forgot the case code | Sign in as Reyes or Okafor → **My cases** |
| First answer is slow | The model is cold. That's why section 1.D says to rehearse on the same box |

## 6. After the demo

Leave the box as it is, or deactivate the six `demo-*` accounts in **Admin → Users**. Kuloko never
hard-deletes, and the audit log keeps the history.
