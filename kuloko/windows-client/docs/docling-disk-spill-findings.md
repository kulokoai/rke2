# SPIKE FINDINGS — Does Docling write document content to disk?

**CONFIDENTIAL — patent application in preparation. Not for external distribution.**

Date: 2026-09-16 · Windows 11 Pro 26200 · Python 3.13.13 · **docling 2.127.0**
(docling-core 2.96.1, docling-parse 7.20.0, docling-ibm-models 4.0.2, pypdfium2 5.13.0,
rapidocr 3.9.2, torch 2.14.0)

---

## 1. VERDICT

**YES — with conditions.** Extracted content can be kept entirely out of the filesystem.

In the default configuration, Docling's `convert()` path wrote **zero** document-derived
bytes to disk across every document type tested. Confirmed at the kernel level with
Process Monitor: across ~1.6 million captured I/O events for the two real Docling worker
processes, there were **zero `WriteFile` operations to any content-bearing file**.

The conditions are all things *you* control, and all are opt-in:

1. Never enable `settings.debug.visualize_*` (see §4 — this is the real landmine).
2. Never call `save_as_markdown(..., image_mode=REFERENCED)` (writes PNGs).
3. Set `TEMP`/`TMP`/`TMPDIR` to a private, ACL'd, app-owned directory anyway, as
   defence-in-depth (§3).
4. Air-gap concerns are about *model acquisition*, not content (§6).

The "nothing touches disk" claim is defensible as written, provided it is scoped to
"in the configuration we ship" and the settings in §4 are locked down in code.

---

## 2. Every content-derived file observed

**None.** That is the headline result.

Methodology note: every test document was generated containing a canary string
(`KULOKOCANARY`). Any file appearing on disk could therefore be tested directly for
document-derived content rather than guessed at.

| Document type | File | Content-derived files | Canary found on disk |
|---|---|---|---|
| Text-native PDF (3pp) | native_text.pdf | none | 0 |
| Scanned image-only PDF, OCR path (2pp) | scanned_ocr.pdf | none | 0 |
| PDF w/ large embedded images (2pp) | big_images.pdf | none | 0 |
| DOCX (text + table + image) | report.docx | none | 0 |
| PPTX (2 slides + image) | briefing.pptx | none | 0 |
| XLSX | evidence.xlsx | none | 0 |
| PDF + `generate_page_images` + `generate_picture_images` | big_images.pdf | none | 0 |

The OCR path — the one you most expected to spill — did **not** spill. Docling renders
pages via pypdfium2 into in-memory PIL images and hands them to RapidOCR (ONNX/torch,
in-process). There is no temp-file handoff. This is the key difference from a
Tesseract-CLI-based pipeline; see §6.

**The decisive test.** Rather than rely on filtering noise out of a shared `%TEMP%`, each
conversion was re-run with `TEMP`, `TMP` and `TMPDIR` redirected to a freshly-created empty
directory and CWD set to a second empty directory, with a 30 ms-interval watcher on both.
Anything Docling wrote had nowhere else to go.

Result across all six document types: **0 files created**, except two 0-byte files in the
XLSX run — `probe-source` / `probe-link`, created and deleted by the `filelock` library
probing whether the filesystem supports hard links. No content, no document relationship,
cleaned up immediately.

**What Procmon attributed to the real Docling processes** (PIDs 4388, 10500):

| Target | Kind | Verdict |
|---|---|---|
| `\Device\NamedPipe` (52 writes) | stdout/stderr to parent | not disk |
| `%TEMP%\<random8>` (1 write, then deleted) | CPython `tempfile` writability probe | not content |
| `%TEMP%\tmp<random>\` (mkdir) | `filelock` hard-link capability probe | not content |
| `%TEMP%\torchinductor_<user>\` (mkdir) | torch compile cache dir | engine cache |
| `~\.cache\huggingface\hub\models--docling-project--*\refs` | HF model ref metadata | model cache — FINE |
| `venv\Lib\site-packages\rapidocr\models\` | OCR weights | model cache — FINE |

A caveat worth recording: the venv's `Scripts\python.exe` is a launcher stub that re-execs
under a **different PID**. Filtering Procmon on the PID you launched gives a near-empty,
falsely reassuring result. The real work ran under separate PIDs with ~800k events each.
Anyone repeating this test must filter by process *name*, not the launched PID.

### Survives process exit?

Nothing content-derived was created, so nothing content-derived survived. The infrastructure
temp artefacts above are cleaned up on exit, except the empty `torchinductor_<user>`
directory, which persists and is harmless.

---

## 3. Can temp output be redirected or suppressed?

**Redirected: yes, and it works.** Setting `TEMP`/`TMP`/`TMPDIR` in the child process
environment is honoured by the whole stack — proven positively, because the `filelock` probe
file relocated into the redirected directory. Python's `tempfile` resolves these at first use,
so set them before the process starts (or before any import), not mid-run.

**Suppressed: not needed, and not directly configurable.** There is no Docling setting that
says "never use temp". But since nothing content-derived goes there in the first place, the
correct control is containment rather than suppression:

- Point `TEMP`/`TMP`/`TMPDIR` at a per-run directory the app owns, ACL'd to the running user,
  created at start and recursively deleted at exit (and on next launch, in case of a crash).
- This costs nothing and converts any future upstream regression from a silent
  classified-data leak into a contained one. Given this is going into a requirements
  document, it is worth making a hard requirement rather than a nicety — it is the single
  control that keeps the claim true even if a future Docling version changes behaviour.

---

## 4. Which Docling settings change the answer

### (a) `settings.debug.visualize_*` — THE LANDMINE

```python
from docling.datamodel.settings import settings
settings.debug.visualize_ocr = True   # or visualize_layout / visualize_cells / visualize_tables
```

With these on, Docling writes **fully rendered, human-readable page images** to
`settings.debug.debug_output_path`, which **defaults to `<current working directory>/debug`**:

```
<CWD>/debug/debug_scanned_ocr/ocr_page_00001.png                  81,264 bytes
<CWD>/debug/debug_scanned_ocr/cells_page_00001.png                84,387 bytes
<CWD>/debug/debug_scanned_ocr/postprocessed_layout_page_00001.png 146,098 bytes
```

Verified directly. These are full page renders — the classified text is legible in them.
They are written **during `convert()`**, not at export. They **persist after process exit**.
The directory name embeds the **source document's filename**, so it leaks the document
identity even to someone who never opens the PNGs.

Defaults are `False`, so the shipped design is safe. But these are plain mutable
module-level attributes — any dependency, any debug flag, any copy-pasted troubleshooting
snippet from a GitHub issue can turn them on process-wide. Recommendation: assert them
`False` at startup, and set `debug_output_path` to a path that cannot be written, so an
accidental enable fails loudly instead of silently spilling.

### (b) `ImageRefMode.REFERENCED` — writes image files, as you suspected

`document.save_as_markdown(path, image_mode=ImageRefMode.REFERENCED)` creates a sibling
`<name>_artifacts/` directory of PNGs:

```
out/ref.md
out/ref_artifacts/image_000000_e2f1ba06...f84d.png
out/ref_artifacts/image_000001_e2f1ba06...f84d.png
```

**But this does not sink the design**, because it is a property of the *save* call, not of
conversion. The important distinction: `convert()` never writes images in any mode. Only the
explicit `save_as_markdown` to a filesystem path does. Your design calls
`export_to_markdown()` / `export_to_dict()`, which return strings/dicts and write nothing —
so `REFERENCED` never enters the picture. Simply never call `save_as_*`.

- `EMBEDDED` — images inlined as base64 in the returned string. No separate files.
- `PLACEHOLDER` — images dropped. No files.
- `REFERENCED` — **writes PNG files**. Avoid.

### (c) `generate_page_images` / `generate_picture_images`

Safe. These retain rendered page/figure images **in memory** on the result object
(`page.image.pil_image`). Enabling both produced zero additional disk writes. They do
increase memory footprint substantially — relevant for large documents, but not a disk concern.

### (d) `settings.cache_dir` (`C:\Users\<user>\.cache\docling`)

Model/engine cache only. No document-derived content observed here.

---

## 5. Confirming the output side (in-memory)

Both in-memory export paths work with no requirement to write an output file:

- `result.document.export_to_markdown()` → `str`
- `result.document.export_to_dict()` → `dict` (keys: `schema_name`, `version`, `name`,
  `origin`, `furniture`, `body`, `groups`, `texts`, …)
- `result.document.export_to_html()` → `str`

The canary was recovered in the returned markdown for **all six** document types, including
the image-only PDF — confirming the OCR path genuinely ran and returned text purely in memory.

**Bonus, relevant to your design: the input side can be in-memory too.**
`convert()` accepts a `DocumentStream(name=..., stream=io.BytesIO(...))`, so the source
document never needs to be written to disk either. Verified working on the scanned PDF.
Worth knowing if documents ever arrive over the network rather than as files on disk.

---

## 6. Anything that surprised me

**1. RapidOCR downloads its models from `modelscope.cn` — a Chinese domain.**
On first run the default OCR engine fetched from
`https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/...`
(PP-OCRv6 det/rec/cls weights, ~31 MB) — separately from the Hugging Face downloads for
Docling's own layout/table models. For a police/government deployment, weights fetched at
runtime from that origin are likely to be a procurement and accreditation conversation
regardless of the air-gap, and the provenance should be settled early. It also writes those
weights **inside the venv** (`site-packages\rapidocr\models\`), not into a user cache —
which matters for how you package and pre-seed an offline installer.

**2. The OCR path was clean — the opposite of your expectation, and it is engine-dependent.**
You expected OCR to spill, and that instinct is correct for the *general* case. Docling's
Tesseract-CLI OCR backend (`TesseractCliOcrModel`) must by construction write a page image to
a temp file to hand to the `tesseract.exe` binary. The default here is RapidOCR, which is
in-process. **The clean result is a consequence of the default engine choice.** If anyone
ever switches the OCR backend to the Tesseract CLI for accuracy reasons, this verdict flips.
That belongs in the requirements document as an explicit constraint, not an implementation detail.

**3. A `%TEMP%`-wide watcher is nearly useless on a real workstation.**
Early runs showed 54–87 "leftover" files that turned out to be a concurrent Visual Studio
installer downloading `.vsix` payloads into `%TEMP%`. Per-process attribution (Procmon by
process name, or the redirected-TEMP technique) is essential; a before/after `%TEMP%` diff
produces false positives on any developer machine and, worse, false confidence if someone
dismisses the noise wholesale.

**4. Air-gapped operation works once warm.** With `HF_HUB_OFFLINE=1`,
`TRANSFORMERS_OFFLINE=1` and outbound HTTP blackholed, the OCR conversion completed
normally (17.1 s). Models must be pre-seeded, but nothing phones home per-document.

### Rough parse times (warm, CPU, excluding ~7 s process/import overhead)

| Document | Time |
|---|---|
| XLSX | 0.03 s |
| PPTX (2 slides) | 0.3–0.4 s |
| DOCX | 0.4–0.55 s |
| Text-native PDF (3pp) | 6.9 s |
| Scanned image-only PDF, OCR (2pp) | 17–20 s |
| PDF w/ large embedded images (2pp) | 26–29 s |

Office formats are effectively free; PDFs run the full layout model and cost seconds per page.
The ~7 s interpreter + model-load overhead per process is significant — a long-lived worker
process that converts many documents will substantially outperform process-per-document.
That is a performance note, not a security one, but it points the same direction as your
design: keep one process, keep everything in memory.

---

## Method and reproduction

Three independent instruments, chosen so that each covers the others' blind spot:

1. **CPython audit hook** (`sys.addaudithook`) — catches every `open`/`os.*`/`tempfile`/`shutil`
   write with a full Python stack, giving attribution to the exact library line. Blind to
   native code.
2. **Process Monitor** — kernel-level, catches native writes (pypdfium2, ONNX runtime) that
   the audit hook cannot see. Blind to intent.
3. **Redirected TEMP/CWD + 30 ms watcher** — catches transient files created and deleted
   between polls, and removes all attribution ambiguity by giving Docling nowhere else to write.

Artefacts under `C:\kuloko-spike\` — `probe.py` (audit-hook + watcher harness),
`isolated.py` (redirected-TEMP test), `make_docs.py` (canary corpus), `logs\*.json`
(per-run records), `logs\pm.pml` / `pm.csv` (4.3 GB / 1.4 GB Procmon capture — safe to delete).
