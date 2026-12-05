# Testing Kuloko Prep by hand

**CONFIDENTIAL.** Patent application in preparation.

```
dev.bat
```

Starts the mock appliance in its own window and launches the app. The first
run compiles the Rust backend and takes a few minutes; after that it is
seconds. Closing the app stops the mock.

For the automated suites instead, see `test.bat` (and `test.bat quick`).

---

## Accounts

| Sign in as | Ceiling | Compartments | What it exercises |
|---|---|---|---|
| `analyst` / `prep` | Restricted (50) | Northfield, Quarry | The compartment picker |
| `constable` / `prep` | Sensitive (30) | none | That **no** picker is rendered |

The classification ladder is deliberately **not** "Protected A/B/C" —
customers relabel it, and the app must render whatever the appliance sends.
If you ever see "Protected A" in the UI, something is hard-coded that
shouldn't be.

## Test documents

```
testdata.bat            writes the corpus to .\testdata
testdata.bat big        also a 600 MB over-the-limit file (sparse, no real disk)
```

Generated rather than downloaded, and the reason matters: **every file carries
the string `KULOKOCANARY`** wherever the format allows. That is what makes the
disk checks mean anything — any file on the machine can be tested directly for
document-derived content rather than guessed at. A PDF from the internet tells
you nothing when you go looking for a spill.

| File | What it is for |
|---|---|
| `text-native.pdf` | 3 pages of real text. The fast path, no OCR. |
| `text-native-25pp.pdf` | 25 pages. The NF-4 performance comparison against the appliance queue. |
| `scanned-image-only.pdf` | **No text layer at all.** Forces OCR — slow, and the path you'd most expect to spill. |
| `scanned-poor-quality.pdf` | Speckled, skewed, soft. OCR does noticeably worse. |
| `mixed-text-and-scan.pdf` | Page 1 selectable, page 2 scanned. The realistic case. |
| `large-images.pdf` | Heavy images, light text. Slowest per page. |
| `blank.pdf` | One empty page → the appliance's `skipped_empty`. |
| `corrupt.pdf` | Local parse fails → must still ingest via fallback. |
| `report-with-table.docx` | Text, table and image. Checks table rendering. |
| `briefing.pptx`, `evidence.xlsx` | Office formats. Parse in milliseconds. |
| `notes.txt`, `notes.md`, `report.html`, `log.csv` | Text formats. **`.txt` is supported** — Docling parses it as Markdown. |
| `scan.png` / `.jpg` / `.tiff` / `.bmp` | Loose images. All go through OCR. |
| `archive.zip`, `mailbox.pst` | **Containers.** Must read *Not sent*, never *Ingested*. |
| `quarterly-threat-assessment.pdf` | Duplicate name visible to everyone → badges. |
| `northfield-surveillance-log.pdf` | Duplicate in `op-northfield` → badges for analyst only. |
| `selkirk-warrant.docx` | Duplicate in a compartment **neither** user can see → must NOT badge. |

Note on the two scans: the clean one recovers all four canary markers, the
degraded one mangles at least one (`KULOKOCANARY-BRAVO` comes back as
`...BRAVOE`). That is RapidOCR being imperfect on realistic input, not a bug —
and it is a concrete reason the app must pass output through untouched
(constraint 2). Anything that "tidied up" a mangled line would make client
output differ from the appliance's, silently.

The canary is what powers the disk checks:

```powershell
# Should find nothing but the source documents themselves
Get-ChildItem $env:LOCALAPPDATA\Kuloko -Recurse -File |
  Where-Object { Select-String -Path $_.FullName -Pattern KULOKOCANARY -Quiet }
```

## Driving the mock

From a second terminal, while the app is running:

```bash
# Reset to normal behaviour
curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" -d "{\"<field>\":<value>}"
curl -X POST http://127.0.0.1:8787/api/mock/reset
```

The contract browser at <http://127.0.0.1:8787/docs> lists every endpoint.

---

# Scenarios

## 1. The happy path

Sign in as `analyst`, choose `native_text.pdf`, Review and process, accept the
default classification, Process.

**Expect:** the row moves through *Reading… → Checking classification… →
Preparing on this computer… → Sending…*, then **Sent — waiting for the
appliance to finish**, and only afterwards **✓ Ingested**.

**The thing to actually watch:** "Sent" and "Ingested" are different states
and must look different. An app that jumped straight to a green "Done" would
be lying to a user who might then delete their only copy.

To make the gap obvious, slow the appliance down first:

```bash
curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" -d "{\"ingest_delay_seconds\":60}"
```

Now the row sits on **Sent** for a full minute before it becomes **Ingested**.

## 2. Fallback is a success, not a failure

```bash
curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" -d "{\"force_outcome\":\"accepted-fallback\",\"force_outcome_reason\":\"version outside policy\"}"
```

**Expect:** amber, with a **△** glyph, reading *Ingested · The appliance chose
to process this one itself: version outside policy*.

**What must NOT happen:** red, the word "failed", or any suggestion the user
should do something. The appliance re-parsing a document itself is a normal,
successful outcome — the document is ingested either way.

## 3. A document the client can't parse is still ingested

Make a file Docling will choke on:

```powershell
"%PDF-1.7 not actually a pdf" | Out-File -Encoding ascii $env:TEMP\broken.pdf
```

Select it and process.

**Expect:** *Couldn't prepare this file locally. Sending it for the appliance
to process.* — then the source is uploaded alone and the outcome is
`accepted-fallback`.

**The rule:** there is no path where a document is lost because something went
wrong on the workstation.

## 4. A rejection, in the appliance's own words

```bash
curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" -d "{\"force_outcome\":\"rejected\",\"force_outcome_reason\":\"This document duplicates a sealed record.\"}"
```

**Expect:** red, **✕**, and the appliance's sentence shown **verbatim**. The
app never rewrites, softens, or explains a security decision it did not make.

## 5. A classification the user may not assign

Sign in as `constable` (ceiling *Sensitive*).

**Expect:** the classification picker offers only Unrestricted, Internal and
Sensitive — never Restricted. The picker is populated entirely from the
appliance; the app computes no eligibility of its own.

To see the server-side half — the tampered-client case — force a refusal:

```bash
curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" -d "{\"force_token_refusal\":\"You may not assign that classification to a document.\"}"
```

Every file fails with that message, and the batch keeps going.

## 6. Compartments: the picker that isn't there

Sign in as **`constable`** and open the review modal.

**Expect: no compartment control at all.** Not a greyed-out one — a disabled
picker would itself disclose that compartments exist on this appliance.

Now sign in as **`analyst`**. Two compartments appear: *Operation Northfield*
and *Operation Quarry*.

**A third one, `op-selkirk`, exists on the mock** and must appear nowhere —
not in the picker, not in the logs, not in a filename. Check:

```powershell
Get-ChildItem $env:LOCALAPPDATA\Kuloko\Prep\logs -File |
  Select-String -Pattern "selkirk|northfield|quarry"
```

**Expect: no matches, for any of the three** — including the two the analyst
legitimately sees. A compartment name is classified whether or not this user
is cleared for it.

## 7. Duplicate filenames, and the answer that is deliberately incomplete

Rename any test document to `quarterly-threat-assessment.pdf` and select it.

**Expect:** an amber badge — *A document with this name already exists on the
appliance. Sending will replace it.*

Now rename one to `selkirk-warrant.docx`. That document **does** exist on the
mock, in a compartment the analyst cannot see.

**Expect: no badge.** Identical to a filename that was never uploaded.

This is deliberate and it has a real cost: the user may overwrite a document
they cannot see. The alternative is worse — anyone could enumerate the
register by guessing filenames, and a filename is often the most sensitive
part of a classified document. Note also that the UI carries **no hint** that
the answer might be incomplete. The hint would be the leak.

## 8. An unsupported client is stopped, not silently degraded

```bash
curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" -d "{\"force_handshake\":\"unsupported\"}"
```

Sign in again.

**Expect:** a red banner with the appliance's update instruction, and
**Review and process disabled**.

**What must NOT happen:** the app quietly falling back to sending sources
without extractions. The user would just see everything get slow and have no
idea why — and the appliance said `unsupported` precisely because it wants the
client updated. The web app still works for them in the meantime.

## 9. A file the appliance does not accept is never sent

Select a mix: a couple of `.docx`, a `.zip`, and a `.pst`.

**Expect:** the container rows carry *✕ The appliance does not accept .zip*,
the button counts only the sendable ones, and in Progress those rows read
**✕ Not sent. The appliance does not accept .zip files.**

**What must NOT happen — this was a real bug:** the button said "Review and
process 4 files" while all six were processed, and the two unsupported files
came back reported as **✓ Ingested**. The React filter drove the button label and
nothing else; `inspect_files` queued every path the user picked.

A filter that only affects a label is not a filter. The eligibility now lives
on the queue the pipeline reads from, and the appliance refuses the type
independently — with the client check disabled, the appliance still rejects it
with *This appliance does not ingest .zip files.*

## 10. The session ends mid-batch

```bash
curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" -d "{\"expire_session\":true}"
```

**Expect:** back to sign-in with *Your session ended. Sign in to continue.*

**And after signing back in: the queue is empty and the classification has to
be chosen again.** That is by design, not a bug. The queue lives in memory and
is never persisted; the classification choice is deliberately discarded
because a new session means freshly fetched permissions, and reusing the old
choice would be the app making a security decision.

## 11. Nothing reaches the disk

Process the whole corpus, including `scanned_ocr.pdf` (the OCR path, which is
the one you would most expect to spill).

```powershell
# 1. No document content anywhere under the app's directory
Get-ChildItem $env:LOCALAPPDATA\Kuloko -Recurse -File |
  Where-Object { Select-String -Path $_.FullName -Pattern KULOKOCANARY -Quiet }

# 2. No debug page renders. This is the landmine: Docling's
#    settings.debug.visualize_* write fully legible page images, and the
#    directory name embeds the source filename.
Get-ChildItem $env:LOCALAPPDATA\Kuloko -Recurse -Directory -Filter debug

# 3. Nothing left beside the source documents
Get-ChildItem C:\kuloko-spike\docs

# 4. After closing the app: no run directories survive
Get-ChildItem $env:LOCALAPPDATA\Kuloko\Prep -Directory
```

**Expect:** nothing from 1, 2 and 4; only the original documents in 3.

## 12. No egress

With the app running and a batch in flight:

```powershell
Get-NetTCPConnection -State Established |
  Where-Object { $_.OwningProcess -eq (Get-Process kuloko-prep).Id } |
  Select-Object RemoteAddress, RemotePort
```

**Expect:** `127.0.0.1:8787` and nothing else. No Hugging Face, no
`modelscope.cn`, no update check, no telemetry, no font CDN.

For the full proof, run a Wireshark capture across an entire session — that is
the method for SR-1, and `pnpm check:no-egress` is the build-time half of the
same guarantee.

---

# Verifying what Docling actually extracted

**The app will never show you this, by design.** Constraint 2 / FR-T6: no
viewer, no editor. A viewer is how classified extraction text reaches a screen,
a screenshot, or a support ticket, and the product's whole claim is that the
text exists only in memory between the parser and the upload.

So inspection lives in the two places that legitimately hold the content.

## The appliance — what actually arrived

**`dev.bat` turns this on for you.** Every run gets its own timestamped folder
under `mock-appliance\captures\`, and the path is printed at startup and again
when you close the app, along with how many documents landed there.

```
mock-appliance\captures\2026-09-16_11-42-53\doc-a1b2c3_report.docx\
    manifest.json      hashes, engine version, classification rank, build id
    source.docx        the original, byte for byte
    extraction.json    what the appliance would chunk - what the hash covers
    extraction.txt     the same thing, rendered readable
```

Nothing is ever deleted: a new folder per run, so the newest sorts last.

Two reasons it lives under `mock-appliance\` rather than somewhere more
obvious. It is the **appliance's** copy of what it received, not the
workstation's footprint. And it must not sit anywhere scenario 11's canary
grep looks - under `%LOCALAPPDATA%\Kuloko` it would report a spill that never
happened.

When you are specifically checking the no-disk claims, turn it off so there is
no ambiguity at all:

```
dev.bat nocapture
```

Running the mock by hand instead? Set the variable yourself:

```powershell
$env:KPREP_CAPTURE_DIR = "C:\temp\kprep-capture"
```

This is the end-to-end truth: not what the parser produced, but what survived
hashing, streaming, and the multipart upload. It is also the right place to
check parity against the appliance's own Docling output.

Captures happen on **every** outcome including `rejected`, because "why was
this refused" is exactly when you want to see what was sent.

**Mock-only.** The real appliance must not implement this — it already stores
originals and extractions through its retained-document path, with the access
controls that go with them. This is a flat directory with none.

## The sidecar — what Docling makes of a file

Faster to iterate on, and it skips the appliance entirely:

```powershell
cd C:\Projects\Kuloko
C:\kuloko-spike\venv\Scripts\python tools\extract.py "C:\kuloko-spike\docs\report.docx"

# A whole folder, written out for comparison
C:\kuloko-spike\venv\Scripts\python tools\extract.py "C:\kuloko-spike\docs\*" --out C:\temp\extractions

# The raw DoclingDocument, if you need to see the structure
C:\kuloko-spike\venv\Scripts\python tools\extract.py doc.pdf --json
```

It uses the appliance's published profile when the mock is reachable, so what
you see is what the app would send. It prints the Docling version and profile
hash first — if those do not match the appliance's, nothing below them is
meaningful.

Both routes write document text to disk. Fine for a developer on a test
corpus; exactly what must never happen on a user's workstation. **Do not point
either at real classified material.**

---

# What "working" looks like

Only two of these are failures, and neither is caused by the workstation:

| Outcome | Colour | Reads as |
|---|---|---|
| `accepted-bypass` → `finalized` | teal ✓ | Ingested |
| `accepted-fallback` → `finalized` | amber △ | Ingested, appliance parsed it, with the reason |
| local parse failed → `accepted-fallback` | amber △ | Ingested, appliance parsed it |
| `skipped_empty` | amber △ | Ingested, no text found — *the appliance's* judgement |
| `rejected` | red ✕ | The appliance's reason, verbatim |
| `failed` / `stalled` | red ✕ | The appliance could not ingest it |
| not sent | red ✕ | Never transmitted — wrong type, too large, or unreadable |
