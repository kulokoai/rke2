# Kuloko Prep — appliance contract

**CONFIDENTIAL.** The mechanism described here is the subject of a patent
application in preparation. Do not describe it outside Kuloko AI Foundry Inc.

| | |
|---|---|
| **Status** | Draft for the core team, 2026-09-16 |
| **Implemented by** | Kuloko core team, in `kuloko-api` |
| **Consumed by** | Kuloko Prep desktop app (Tery) |
| **Executable form** | `mock-appliance/main.py` |
| **Conformance suite** | `mock-appliance/test_contract.py` — run it against `kuloko-api` |

**Contract v2, identity half (WP-AC2, 2026-11-04): API level 4.** A file name
is now only a *display name*; every new upload gets its own identity. Changed:
§5 (`replace` on the token), §6 (the appliance settles the identity at submit),
§9 (`register-lookup` returns `matches`), and the new §9.1. The mock reports
`kprep-contract/2`.

**Contract v3, labels (WP-AC4a, 2026-11-04): API level 6.** A compartment is
now a **label**, and a document carries **zero or more** of them; it is
visible only to someone who holds every one. Each label is `open` (a
department) or `need_to_know` (today's compartments); both gate access the same
way. Changed, with no compatibility layer (the desktop requires level 6):

| Where | v2 | v3 |
|---|---|---|
| §3 bootstrap | `assignable_compartments: [{key, label}]` | `assignable_labels: [{key, label, visibility}]` — the need-to-know labels the user holds plus every active open label |
| §3 bootstrap | `defaults.compartment_key: null` | `defaults.label_keys: []` |
| §5 token | `compartment_key: string \| null` | `label_keys: [string]` (at most 64; `[]` = "No compartment change": a new document gets no label, a replace keeps its labels) |
| §6 manifest | `compartment_key` | `label_keys` (the record; the appliance acts on the token's claims) |

The refusal rules are unchanged and apply **over the set**: one key outside
the user's scope refuses the whole token with the same `404` as a key that does
not exist, with no hint which key failed. A replace keeps the target's labels
only if the uploader may assign every one of them (C6-θ over the set). The
desktop picker is a multi-select whose "none chosen" reads **"No compartment
change"** word for word (WP-UX2 §3-δ item 7); it omits labels without
explanation (δ-2) and never shows a label's `visibility` (δ-8). The mock
reports `kprep-contract/3` and `api_level` 6. The sections below still say
"compartment" where the rule is unchanged; read it as "label".

Paths and field names below are proposals; the core team should confirm them
against the repo. **The behaviour is not a proposal.** Sections marked
*Contractual* describe properties the desktop app depends on for correctness or
for a security property, and changing one changes the product.

---

## 0. The rule everything else follows from

> The appliance is the only place any security decision is made.

The desktop app never decides who the user is, what they may classify, what
compartments exist, or whether its own output is trustworthy. It asks the
appliance, displays the answer, does the processor work, and hands the result
back for the appliance to verify.

Three consequences shape every endpoint below:

1. **The app computes no eligibility.** Every picker it renders was populated
   by `bootstrap`, and every choice the user makes is re-validated by `token`
   against the same rules the web upload path applies. A picker is a display
   artefact, not a permission.

2. **The app asserts nothing about its own output.** There is no "trusted"
   flag, no "I checked this" claim. `submit` re-derives everything it can
   re-derive before it uses a supplied extraction.

3. **No-oracle.** A user must not be able to learn of the existence of a
   classification, a compartment, or a document outside their scope. "Not
   permitted" and "does not exist" must be indistinguishable — same status
   code, same body, same timing where feasible.

---

## 1. Why this is a sibling endpoint set

The existing `POST /api/ingest/upload` response body `{filename, ok, size}` is
a pinned contract (checkpoint C5.1 §3) and must not change. The prepared-package
path is therefore a **sibling** endpoint set under `/api/prep/`, not an
extension of the existing one.

## 2. Authentication

The desktop app signs in through **the appliance's existing login endpoint** —
whatever the web app calls, with the same headers (confirm `X-Kuloko-CSRF: 1`
and a JSON body). No new authentication surface is introduced.

*Contractual:*

- The session credential is held **in memory only** by the client. It is never
  written to disk, the registry, or the Windows Credential Manager. There is no
  "remember me".
- A `401` from any endpoint means the client discards its credential and
  returns the user to sign-in. It must never retry with the same credential.
- The login rate limiter returns `429` with `Retry-After`. The client shows
  "wait and retry" and does **not** auto-retry.
- An unknown username and a wrong password must produce **identical**
  responses. Which usernames exist is itself information.

---

## 3. `GET /api/prep/bootstrap`

Everything the app knows, for the life of one session. Re-fetched at every
sign-in; never persisted.

```jsonc
{
  "user":    { "id": "u-1041", "username": "analyst", "display_name": "J. Okonjo" },
  "clearance": { "rank": 50, "label": "Restricted" },

  // The customer's full relabelled ladder, for display.
  "labels": [ { "rank": 10, "label": "Unrestricted" }, … ],

  // THE SCOPED ASSIGNABLE SET. Computed by the appliance.
  "assignable_classifications": [ { "rank": 30, "label": "Sensitive" }, … ],
  // v3: labels, many per document. `visibility` is "open" | "need_to_know".
  "assignable_labels":          [ { "key": "op-northfield", "label": "Operation Northfield",
                                    "visibility": "need_to_know" },
                                  { "key": "records", "label": "Records Unit",
                                    "visibility": "open" } ],

  "defaults":     { "classification_rank": 50, "label_keys": [] },
  "capabilities": ["documents.upload", "documents.compartment"],

  "policy": {
    "allow_network_staging": false,      // inert — see §3.3
    "idle_timeout_minutes": 30,
    "max_file_bytes": 536870912,
    "accepted_types": ["pdf", "docx", "pptx", "xlsx", …]
  },

  "extraction_profile": {
    "docling_version": "2.127.0",
    "options": { … },                    // see §7
    "profile_hash": "f1fa8433…"
  },

  "client_policy": {
    "min_build": "0.1.0",
    "accepted_docling_versions": ["2.127.0"]
  }
}
```

### 3.1 Rank is identity; label is display *(Contractual)*

Classification labels are relabelable per customer. `rank` is the wire identity
and the only thing that travels in a token or a manifest. The desktop app keys
on `rank` and renders `label`, and it hard-codes no ladder — the fixtures in the
mock deliberately use labels that are *not* "Protected A/B/C", so a client that
hard-coded the familiar ones fails visibly.

### 3.2 The scoped assignable set *(Contractual)*

`assignable_classifications` and `assignable_labels` are what **this
user** may assign — not the full set that exists on the appliance. The app
renders exactly these and computes nothing.

`assignable_labels` is empty for a user without `documents.compartment`.
The app then renders **no label picker at all** — not a disabled one. A
disabled picker discloses that labels exist on this appliance, which is
itself something that user should not learn. The app does not render
`visibility` and makes no decision from it.

A compartment absent from this payload does not exist as far as the app is
concerned: never rendered, never logged, never autocompleted, never written to
a file or a manifest.

### 3.3 `allow_network_staging` is now inert

The desktop app streams memory-only: it reads the original from where it
already lives, parses it, holds the extraction in memory, uploads, and discards.
There is no staging folder, so there is no folder for this flag to govern. The
field stays in the contract because the appliance's policy store still carries
it and removing a field is a breaking change; the app ignores it.

See `ADR-001-streaming-memory-only.md`.

---

## 4. `POST /api/prep/handshake`

```jsonc
// →
{ "build_id": "0.1.0", "docling_version": "2.127.0", "profile_hash": "f1fa8433…" }
// ←
{ "status": "ok" | "update-available" | "unsupported", "message": "…" }
```

*Contractual:*

- **`profile_hash` is checked, not just `docling_version`.** The same Docling
  version with different options produces different text. Version parity alone
  is insufficient for the bypass to be safe.
- **`unsupported` disables processing and sending entirely.** The client does
  not silently degrade to fallback. A user who does not know their client is
  stale will not understand why everything suddenly got slow, and the appliance's
  whole reason for saying `unsupported` is that it wants the client updated.
  Sending raw files through the web app remains available to them.
- **`message` must be actionable and is shown verbatim.** The app does not
  write its own explanation of the appliance's decision.
- `update-available` is advisory; processing continues.

### 4.1 The client may refuse a profile *(Contractual — new)*

Two Docling options write document-derived bytes to the workstation's
filesystem, which the desktop app is contractually forbidden from doing:

| Option | Why it writes |
|---|---|
| `ocr_engine: tesseract_cli` | The Tesseract CLI backend must render each page to a temp image file to hand to `tesseract.exe`. Those files contain legible classified page images. |
| `image_mode: referenced` | Writes PNG files alongside the output. |

If the published profile names either, the desktop app reports `unsupported`
**without silently substituting an in-memory equivalent**. Substituting would
make client output differ from appliance output without anyone knowing — a
parity defect worse than the refusal.

The appliance still decides the profile. The client only reports that it cannot
run it. See `ADR-003-profile-refusal.md`.

---

## 5. `POST /api/prep/token`

```jsonc
// →
{ "source_sha256": "…", "filename": "warrant.pdf",
  "classification_rank": 30, "label_keys": [],   // v3; e.g. ["op-northfield", "records"]
  "replace": "warrant__a1b2c3d4e5f6.pdf" }   // optional, v2 — absent = a new document
// ←
{ "token": "…", "expires_at": 1789000000 }
```

`filename` is the bare file name the user picked — the **display name**. It is
never an identity. `replace` (string, at most 255 characters, contract v2) is
the identity of a document the user chose to **replace**, exactly as
`register-lookup` (§9) returned it. When it is absent the document is new and
the appliance gives it its own identity at submit (§9.1); a same-named upload
overwrites nothing.

*Contractual (v2), checked in this order before the classification rules:*

- **The target must be visible to the caller.** Hidden by compartment, above
  clearance, and nonexistent are one answer: `404 {"detail": "document not found"}`,
  byte-identical (D4).
- **The target must not be under legal hold:** `409 {"detail": "under legal hold"}`.
- **Same file type:** a different extension is
  `422 {"detail": "A replacement must be the same file type as the document it replaces."}`.
- The level rules then run as for any upload, against the target: lowering it
  needs `classification.downgrade`; raising it is allowed up to the caller's
  ceiling.

The desktop shows the 404 and 409 as plain sentences (the 404 wording is one
sentence for hidden and gone alike: "The document you chose to replace is no
longer available…"); the 422 text is already a sentence and is shown verbatim.

This is where the appliance **re-validates the user's classification choice**,
applying exactly the rules it would apply to the same choice made through the
web upload form: ceiling, `documents.compartment`, and the no-oracle response
for a compartment outside scope.

*Contractual:*

- **The token binds `source_sha256`**, so it cannot be replayed against a
  different document.
- **The token binds the classification**, and `submit` takes the classification
  from the token, not the manifest. A manifest that disagrees with its token is
  ignored in favour of the token.
- **Refusals carry the appliance's own reason text**, worded as the web path
  words it. The desktop app shows it verbatim; it is never in the business of
  explaining a security decision it did not make.
- **A compartment outside the user's scope returns `404`, not `403`.** A `403`
  confirms the compartment exists. The response must be byte-identical to the
  response for a compartment that does not exist at all — and identical again
  for a user who lacks the capability entirely. v3: this holds **over the
  set** — one out-of-scope key among held ones gives the same `404`.
- A refusal fails **one file**. The batch continues.

---

## 6. `POST /api/prep/submit`

`multipart/form-data`:

| Part | Content |
|---|---|
| `manifest` | JSON, §8 |
| `source` | The original document's bytes. Always present. |
| `extraction` | Docling's native output. **Optional** — absent means "please parse it yourself". |

Response:

```jsonc
{ "document_id": "doc-…",
  "outcome": "accepted-bypass" | "accepted-fallback" | "rejected",
  "reason": "…" | null }
```

The request and response shapes are unchanged in contract v2. What changed is
when the identity is settled: **before anything is written**, the appliance
mints a new identity for a new document, or re-checks a `replace` target from
the token (visibility, then legal hold — the token may be minutes old). A
replace that became invalid between token and submit comes back
`outcome: "rejected"` with the same reason text the token would have used
(`document not found` / `under legal hold`), and nothing is touched.

### 6.1 Order of operations *(Contractual)*

The appliance must not start trusting the supplied extraction before it has
finished checking it, and must not reject a document merely because the check
failed.

1. Validate the session.
2. Validate the token. Take the classification **from the token**.
3. **Store the original. Always. Regardless of outcome.** (G-6)
4. If `extraction` is present:
   1. `docling_version` and `profile_hash` within policy?
   2. Does the recomputed SHA-256 of the **received** source match the token's
      `source_sha256`?
   3. Does the recomputed SHA-256 of the received extraction match the
      manifest's `extraction_sha256`?
   4. Does the extraction pass structural checks? (Valid UTF-8; parses as
      `DoclingDocument` JSON; `version` in range; every reference in the
      body/texts graph resolves.)

   All pass → **`accepted-bypass`**: skip Docling, use the supplied output.
   Any fail → **`accepted-fallback`** with the reason.
   Absent → **`accepted-fallback`** ("no pre-extraction").
5. Normalize, chunk, embed, write to the classification's collection, record
   provenance (`extraction_source`, `docling_version`, `source_sha256`,
   `profile_hash`, `build_id`, `fallback_reason`).
6. Respond.

### 6.2 Fallback is an acceptance, never a rejection *(Contractual)*

This is the single most important behavioural rule in the product. A package
the appliance chooses to re-parse itself is a **success** from the user's point
of view, displayed as such, with the reason shown.

`rejected` is reserved for genuine refusals: an expired session, a
classification the appliance will not grant, a replayed token. **A client-side
problem is never a rejection.** There is no path where a document is lost
because of something that went wrong on the workstation.

### 6.3 A type the appliance does not ingest is rejected *(Contractual)*

The desktop app filters these out of its own queue using the `accepted_types`
published in `bootstrap`, so the user sees a badge before pressing Process
rather than a round trip per file on a batch of 500.

**That is a courtesy, not a control.** The app runs on the user's workstation
and a modified one can send anything. The appliance must check the type itself,
exactly as it re-checks a classification it already told the client about.

`rejected`, not `accepted-fallback` — there is no fallback available, because
the appliance cannot parse the type either. A genuine refusal, not a
client-side problem.

*(Added after a defect: the desktop app's file list filtered unsupported types
for its button label while queueing every path the user selected. Two files
were parsed, sent, and reported to the user as "Ingested". The client side is
fixed, but the appliance should never have accepted them.)*

#### `accepted_types` is yours to decide, and the mock's list is a guess

The mock's fixture is derived from what Docling 2.127.0 actually parses —
checked against `docling.datamodel.base_models.FormatToExtensions`, not
assumed. **It still needs your confirmation**, because it encodes product
decisions that are not the client's to make. Two worth deciding explicitly:

**Plain text must almost certainly be accepted.** Docling routes `.txt` and
`.text` through its Markdown backend, so it parses them fine. An earlier
version of the mock's list omitted `txt` on the assumption Docling had no
plain-text format, which would have been a real defect — police and government
work is full of plain-text logs, CAD exports and device dumps.

**Containers should not be** — `zip`, `7z`, `rar`, `tar`, `pst`, `ost`.
Docling refuses them outright ("File format not allowed"), so there is a
technical answer, but the classification answer is the important one: an
archive holds an unknown set of documents, and each one needs its own
classification decision. Unpacking an archive and filing everything inside it
at whatever the user chose for the archive would be the system making exactly
the kind of judgement it must not make. Users extract, then select.

`pst` and `ost` are **confirmed** excluded (Tery, 2026-09-16) — not inferred.

#### The mailbox workflow needs an answer, separately

Note the contrast the accepted list draws: `msg` and `eml` are accepted,
`pst` and `ost` are not. That is coherent — an individual message is a
document; a mailbox is a container of thousands, each needing its own
classification decision, and many of which the uploader may not be cleared to
classify at all.

But it leaves a real gap. Police and government forces run on Outlook, and a
mailbox export is one of the most common things an investigator will have in
hand. "Not accepted" is the right answer for this app; it is not a complete
answer for the product. Someone has to decide what an investigator with a
2 GB `.pst` is supposed to do:

- explode it to `.msg` files themselves, then select those — workable, and it
  puts every classification decision in front of a human, but it is manual and
  a large mailbox makes it impractical;
- an appliance-side mailbox ingest path with its own classification workflow —
  the thorough answer, and well outside this prototype;
- or accept that mailboxes go through some other route entirely.

**For Michael.** Not a desktop-app decision, and nothing here blocks on it —
but an investigator who tries a `.pst` on day one of the pilot will ask, and
"the appliance does not accept .pst files" is a better message if there is a
sentence after it.

**Audio and video are an open question.** Docling 2.127 declares `AUDIO` and
`VIDEO` formats, so `mp3`/`mp4`/`wav` would parse — via transcription, which
is a different capability with its own accuracy, cost and evidential
questions. The mock leaves them out deliberately rather than by accident.

**Docling's own serialised formats should be excluded** — `json`, `dclx`,
`dclg`. Accepting a pre-built DoclingDocument as a *source* would let a client
supply extraction output dressed up as an original, which is precisely what
the verify-then-bypass path exists to prevent.

### 6.4 The source changing mid-flight is normal

The file lives on a share and can be edited between the token request and the
upload. This needs no client-side handling: step 4.2 catches it and the
appliance parses what it actually received. `accepted-fallback`, document still
ingested, user sees a success with the reason.

### 6.5 The response is a receipt of acceptance, not completion *(Contractual)*

See §7.

### 6.6 What is *not* here: the preparation receipt

Requirements v1.1 §5.4 / §9.4 proposed `POST /api/prep/receipt`, registering
hashes when a document finished processing so the appliance could detect
tampering **between processing and sending**.

Streaming memory-only removes that gap entirely — there is no interval during
which a prepared document sits anywhere for anything to alter it. The receipt
has nothing left to protect, so it is **not implemented**. The integrity
properties it provided are covered by steps 4.2 and 4.3 above, which compare
against the token rather than against a separate stored record.

The administrative visibility it also provided ("prepared but never sent") is
genuinely lost. Nothing is ever "prepared but not sent" any more, so the state
does not exist — but if administrators wanted that view for a different reason,
it needs a different mechanism. **Flagged for Michael.**

---

## 7. `GET /api/prep/status/{document_id}`

```jsonc
{ "status": "accumulating" | "finalized" | "skipped_empty" | "failed" | "stalled",
  "outcome": "accepted-bypass" | "accepted-fallback" | "rejected",
  "fallback_reason": "…" | null,
  "updated_at": "…" }
```

*Contractual:*

- **`accumulating` is the only non-terminal state.** The desktop app polls
  until a terminal one.
- **Sent is not Ingested.** `submit` returning 200 means the appliance took
  custody of the bytes. Chunking, embedding and the write into the
  classification's collection all happen afterwards and can still fail. An app
  that shows "Done" on the submit response is lying to a user who may then
  delete their only copy. The two states are rendered differently in the UI, and
  this endpoint is what makes that possible.
- **`skipped_empty` is the appliance's judgement**, never the client's. A
  document that yields no text is submitted like any other; the app shows an
  informational note at most, never a verdict.
- `fallback_reason` must survive to this endpoint — the user needs to still see
  *why* after ingestion completes, not only at the moment of submission.
- Another user's `document_id` returns `404`, indistinguishable from one that
  does not exist.

---

## 8. Package manifest

```jsonc
{
  "schema": "kprep/1",
  "job_id": "…",
  "filename": "warrant.pdf",
  "source_sha256": "…",
  "extraction_sha256": "…" | null,
  "docling_version": "2.127.0" | null,
  "profile_hash": "…" | null,
  "build_id": "0.1.0",
  "token": "…",
  "classification_rank": 30,
  "label_keys": ["op-northfield"],          // v3; [] when none chosen
  "prepared_at": "2026-09-16T12:00:00Z"
}
```

*Contractual:* the manifest **never contains a compartment label** — only the
key the appliance itself issued this session. Nor a classification label;
`classification_rank` is the wire identity. And the classification the appliance
acts on comes from the **token**, not from here.

---

## 9. `GET /api/prep/register-lookup?filename=`

**Changed shape in contract v2 (API level 4).** Was `{"exists": bool}`; now:

```jsonc
{ "matches": [
    { "document": "warrant__a1b2c3d4e5f6.pdf",   // the identity — what `replace` carries back
      "display_name": "warrant.pdf",
      "level": { "rank": 30, "code": "PB", "label": "Protected B" },
      "added_at": "2026-10-02T14:30:00+00:00" | null,
      "added_by": "J. Okonjo" | null }
] }
```

Every document **this user can see** whose display name equals `filename`
(case-insensitive; a legacy document matches on its own name), newest first.
These are the choices the desktop offers before Send: "A document named
`warrant.pdf` already exists" with **Keep both** (the default — a mistaken
replace destroys, a mistaken keep is undone with one purge) and **Replace it**.
With several matches the user picks one by level, date and uploader. On
Replace, the review's level defaults to the target's current level (matched by
`level.rank`). A batch has one level, so the default applies when every chosen
target sits at the same rank.

*Contractual — and the sharpest no-oracle case in the contract:*

A document sitting in a compartment this user cannot see, or above their
clearance, is **simply absent**: an empty list is **identical to a genuine
miss**. Otherwise anyone can enumerate the register by guessing filenames, and
a filename is often the most sensitive part of a classified document. A
`filename` that is not a bare name returns `{"matches": []}`.

Since v2 an invisible same-named document is no longer overwritten either: a new
upload gets its own identity. The desktop app's UI is worded so that an empty
result carries no hint that the answer could be incomplete — **the hint would
be the leak**.

### 9.1 Document identity *(Contractual — v2)*

- A new upload's identity is `<stem>__<12 lowercase hex>.<ext>`, e.g.
  `report__a1b2c3d4e5f6.pdf`, minted by the appliance at submit. The file name
  is only a display name. Documents from before v2 keep their name as their
  identity.
- **No compatibility layer.** The appliance reports `api_level` 4 from
  `GET /api/version` and the handshake. The desktop requires 4
  (`REQUIRED_API_LEVEL`, `ui/src/lib/apiCompat.ts`) and shows "Appliance too
  old" for anything lower, so a v2 desktop never talks to a v1 appliance. (An
  older desktop against a v2 appliance fails its v1 lookup parse and treats it
  as "no match", and sends no `replace` — every upload becomes a new document.
  Nothing is overwritten; it just never offers Replace.)

---

## 10. Audit

Every token issue, submit and outcome is audited through the existing
mechanism, with user, build id, hashes and reason codes.

*Contractual:* the audit record must not contain extracted text. Compartment
keys in an audit store are acceptable where that store is already cleared for
them; compartment **labels** should not be duplicated into it.

---

## 11. Extraction profile options

The `options` object is passed to the client's Docling verbatim and hashed to
produce `profile_hash`.

```jsonc
{
  "ocr_enabled": true,
  "ocr_engine": "rapidocr",
  "table_mode": "accurate",
  "image_mode": "placeholder",
  "generate_page_images": false,
  "generate_picture_images": false
}
```

### 11.1 The hash serialisation is pinned *(Contractual)*

JSON · sorted keys · no whitespace · UTF-8 · SHA-256 · lowercase hex.

Both halves must agree byte for byte:
`mock-appliance/main.py::_profile_hash` and
`sidecar/extraction_profile.py::profile_hash`.

The client hashes the **whole options object**, including fields it does not
recognise. That is deliberate: an appliance that adds an option must not have
it silently ignored. An unknown field changes the hash, the handshake fails,
and the user is told to update. **Silence is the failure mode this buys out of.**

### 11.2 The OCR engine choice is a security constraint, not a tuning knob

The disk-spill spike established that Docling's default RapidOCR backend keeps
every page image in memory. Docling's **Tesseract CLI** backend must, by
construction, write page images to temp to hand to the binary.

If the appliance ever switches the OCR backend to the Tesseract CLI for
accuracy reasons, the desktop app's "no document content on disk" property
breaks. That is why §4.1 makes it a handshake refusal rather than a runtime
surprise, and why it belongs in this contract rather than in an implementation
note.

### 11.3 Model provenance — open question for Michael

On first use, RapidOCR fetches its weights from **`modelscope.cn`**, and
Docling fetches layout and table models from Hugging Face. The desktop app runs
its sidecar with `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1` and pre-seeds
everything in the installer, so nothing is fetched at runtime.

But for a police and government deployment, weights originating from that domain
are likely to be a procurement and accreditation conversation regardless of the
air gap. **The provenance should be settled early**, and it affects how the
offline installer is built — RapidOCR writes its weights *inside the venv*
(`site-packages/rapidocr/models/`), not into a user cache.

---

## 12. Open items for the core team

1. **Confirm the appliance's exact Docling version and options.** Parity cannot
   be proven without them, and the profile hash cannot be validated end to end.
   *This is the one that blocks the real acceptance bar.*
1. **Confirm `accepted_types`** — see §6.3. The mock's list is derived from
   Docling's real capabilities but encodes product decisions that are yours,
   not the client's. `pst`/`ost` are confirmed excluded; plain text in and
   audio/video undecided still need a ruling.
1. **Decide the mailbox workflow** — see §6.3. `.pst` is correctly refused,
   but a force that lives on Outlook exports will hit this in the first week,
   and the refusal message reads better with a next step attached.
2. **Confirm the login endpoint's path and headers** (`X-Kuloko-CSRF: 1`?).
3. **Supply a sample of appliance-side output** for the same document set, so
   bypass-vs-web-upload chunk parity can be measured rather than assumed.
4. **Decide on §6.6** — is "prepared but not sent" administrative visibility
   wanted for its own sake, now that the state it described no longer exists?
5. **Confirm §9's cost is accepted**: a user can overwrite a document they
   cannot see.
6. **TLS**: will the administrator supply a CA PEM at install (assumed), or a
   pinned leaf fingerprint? The client ships with *no* default root store —
   the administrator's CA is the entire trust store.
