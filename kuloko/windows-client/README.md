# Kuloko Prep

**CONFIDENTIAL — Kuloko AI Foundry Inc.** The mechanism is the subject of a
patent application in preparation. Do not publish, post externally, or describe
outside the company.

A Windows desktop app that moves one step of the Kuloko appliance's document
ingestion — the processor-bound Docling parse — onto the user's workstation.
It moves nothing else.

## The rule everything follows from

> **The appliance is the only place any security decision is made.**

The app never decides who the user is, what they may classify, what
compartments exist, or whether its own output is trustworthy. It asks the
appliance, displays the answer, does the processor work, and hands the result
back for the appliance to verify.

If anything in this repository appears to conflict with that rule, the rule
wins and the code is wrong.

## Layout

```
app/              Tauri 2 + Rust + React 19 + TypeScript
  src/            The UI. Contains no network code at all.
  src-tauri/src/
    appliance/    The ONLY module that opens a socket
    session/      In-memory session; Redacted<T>
    sidecar/      The Docling boundary + the private temp directory
    pipeline/     One document, end to end, streaming
  scripts/        check-no-egress.mjs — a build-time guard, not a lint
sidecar/          The Python Docling sidecar
mock-appliance/   The appliance contract, executable
docs/             The contract, the ADRs, the disk-spill spike findings
```

## Running it

```
dev.bat
```

Starts the mock appliance in its own window and launches the app; closing the
app stops the mock. Sign in as `analyst` / `prep` (holds
`documents.compartment`, ceiling rank 50) or `constable` / `prep` (no
compartment capability, ceiling rank 30).

Every run captures what the appliance received into a timestamped folder under
`mock-appliance\captures\` — manifest, source, and the extraction both raw and
readable. The app itself has no viewer for extraction output and never will
(constraint 2, FR-T6), so this is where you check what Docling produced.
`dev.bat nocapture` turns it off, which is what you want when verifying the
no-document-content-on-disk claims.

Need files to test with?

```
testdata.bat
```

Writes a corpus to `.	estdata` — text-native PDFs, an image-only one that
forces OCR, a deliberately degraded scan, a corrupt file, unsupported types,
and filenames that collide with the mock's document register. Every file
carries the string `KULOKOCANARY`, which is what makes the
no-content-on-disk checks mean anything.

**[scenarios.md](scenarios.md)** walks through what to try and what each
outcome should look like — fallback, rejection, an unsupported client, the
no-oracle rule, and how to verify nothing reached the disk.

## Tests

```
test.bat            everything — 168 tests, about 11 minutes
test.bat quick      skips the sidecar and end-to-end suites — about 10 seconds
```

Starts the mock itself if one is not already listening, and exits non-zero if
anything failed, so it goes straight into CI.

| Suite | What it covers |
|---|---|
| Appliance contract (46) | The contract, endpoint by endpoint, including how much it ingests at once. Also runs against the real `kuloko-api`: `set KPREP_BASE=https://query.rag.local` |
| Faces contract (29) | `faces-contract/1` (`docs/Kuloko_Faces_API_Contract_PROPOSED.md` at the repo root): probes, searches, crops, and the no-oracle rules. Fixture-dependent tests are mock-only; the rest also run against `kuloko-api` with `KPREP_FACE_INSIDE` / `_OUTSIDE` / `_NONE` set |
| Backend unit (32) | Redaction, hashing, the temp directory, outcome semantics, convert-timeout budgeting, response-vs-progress framing, worker recycling |
| No-egress guard | A build-time product constraint, not a lint |
| Sidecar (59) | The protocol, the profile refusal, and a canary-based proof that no document content reaches disk — documents, audio and container members alike; and that a partly-unreadable container still reports what it could not read |
| Walking skeleton (17) | One document end to end against the real mock and the real sidecar, plus a container expanded over the real protocol, one sidecar serving all its members, and a batch that does not wait per document |
| Command surface (14) | The frontend-to-backend seam — that `invoke()` reaches each command with matching argument names, and that `prep://progress` carries the stages the UI renders |

To run one on its own:

```bash
cd mock-appliance && .venv\Scripts\python -m pytest test_contract.py
cd sidecar         && C:\kuloko-spike\venv\Scripts\python -m pytest test_sidecar.py
cd app\src-tauri   && cargo test --lib -- --test-threads=1
cd app\src-tauri   && cargo test --test walking_skeleton -- --test-threads=1
cd app\src-tauri   && cargo test --test command_surface -- --test-threads=1
cd app             && pnpm check:no-egress
```

**Run cargo from `app\src-tauri`, not with `--manifest-path` from elsewhere.**
Cargo discovers `.cargo/config.toml` relative to the working directory, and
that config adds the common-controls v6 manifest dependency every test binary
needs in order to start. From the wrong directory the config is silently
ignored and the command-surface tests die before `main` with
`STATUS_ENTRYPOINT_NOT_FOUND` and no output at all.

First-time setup, if `test.bat` reports something missing:

```bash
cd mock-appliance
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt pytest requests

cd ..\app
pnpm install
```

The sidecar's Docling environment is located via `KPREP_PYTHON` (tests) and
`KULOKO_PREP_SIDECAR_PYTHON` (the app), both defaulting to the spike's venv at
`C:\kuloko-spike\venv`.

### Transcription needs three things, and fails loudly without them

Audio is parsed locally by Whisper. That needs `ffmpeg` on `PATH`,
`openai-whisper` in the Docling environment, and the checkpoint **pre-seeded**
into `KULOKO_PREP_MODELS` (default `C:\kuloko-spike\models\whisper`):

```bash
C:\kuloko-spike\venv\Scripts\python -m pip install openai-whisper
C:\kuloko-spike\venv\Scripts\python -c "import whisper; whisper._download(whisper._MODELS['turbo'], r'C:\kuloko-spike\models\whisper', False)"
```

The offline flags do **not** cover this download. `openai-whisper` fetches from
`openaipublic.azureedge.net`, not Hugging Face, and `whisper.load_model` has no
`local_files_only` on the non-distil path — an unseeded install would reach the
network. So the sidecar asserts the checkpoint exists and refuses the profile
if it does not. See ADR-004.

Missing any of the three, the handshake reports `unsupported` and Process is
disabled. That is deliberate: an earlier version checked only for `ffmpeg`, so
every audio file passed the handshake and then silently fell back per document.
The user saw "Ingested" against a bypass that was never installed.

## The constraints, and what enforces each

| Constraint | Enforced by |
|---|---|
| Docling only; no other parser | No parser crates in `Cargo.toml`; `check-no-egress.mjs` fails the build if one appears |
| Parse only — no chunking, embedding, or classification logic | `pipeline/` sends Docling's bytes untouched |
| Nothing persisted that shouldn't be | No `keyring` dependency; in-memory cookie jar; `session::Redacted` zeroizes on drop |
| No egress, ever | One `reqwest::Client` in `appliance/client.rs`; CSP `connect-src 'self'`; no `tauri-plugin-http`; `check-no-egress.mjs` |
| No document content on disk | `pipeline/` never opens a file for writing; `sidecar/temp.rs`; the sidecar's startup hardening; `test_conversion_writes_no_document_content_to_disk` |
| Fallback is never failure | `Outcome::is_success`; `a_failed_local_parse_still_ingests_the_document` |
| The appliance decides what it accepts | `pipeline::Queue` carries the block reason; the appliance re-checks `accepted_types` at submit |
| Compartment names are classified | `session::Redacted` — no `Display`, `Debug` prints `<redacted>` |

## Where the decisions are written down

- `docs/APPLIANCE-CONTRACT.md` — the contract, as a specification for the core team
- `docs/ADR-001-streaming-memory-only.md` — why there is no staging area
- `docs/ADR-002-sidecar-boundary.md` — the sidecar protocol and its deadlocks
- `docs/ADR-003-profile-refusal.md` — "apply verbatim" vs "nothing on disk"
- `docs/ADR-004-format-registry.md` — one registry decides what this client decodes; why video is refused and audio is not
- `docs/docling-disk-spill-findings.md` — the spike this design rests on

## Phase 1 status

The walking skeleton is complete: sign in → bootstrap → version handshake →
select → review → token → parse → submit → outcome → poll until ingested,
against the mock, with the fallback and rejection paths driven from day one.

**Phase 2** is the pipeline proper (2–3 parse workers feeding a send queue),
batch UI, retry, and the packaged sidecar executable.
