#!/usr/bin/env python3
"""
Kuloko pre-ingest PDF profiler (quick PyMuPDF pass).

Classifies each PDF in a corpus as born-digital vs scanned and flags tables,
so the ingest flow can route deterministically instead of guessing by filename
hash. The profiler emits a *device-agnostic work type*, not a device:
  - born-digital  -> text_fast : fast CPU text extraction, no OCR
  - scanned       -> ocr       : needs an OCR convert pass
  - has_tables    -> table-aware extraction (orthogonal to the above)

Device policy (NOT decided here): the OCR pass runs on **Docling CPU by
default**. GPU-OCR gives no speedup on this corpus — the Docling convert
pipeline is ~96% CPU-bound (55s CPU vs 49-56s GPU, ~6% GPU util; see
compose/COMPARISON.md:234-248) — so GPU-OCR is opt-in only, behind the
mode-lock (`./mode.sh ingest --gpu-docling`, gated by GPU_DOCLING_ACTIVE)
and really meant for the dual-GPU future. The sidecar/flow maps `ocr` ->
CPU or GPU Docling by reading that flag; the per-file class never does.

The same per-file classification function (`profile_pdf`) is imported by the
pre-ingest sidecar (server.py) so the CLI corpus pass and the live per-upload
profile use identical logic.

Usage:
  profiler.py <corpus_dir> [--json out.json] [--workers N]
                           [--text-min-chars N] [--scanned-frac F]
                           [--max-pages N] [--no-tables]
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import json
import os
import sys
import time
from dataclasses import dataclass, asdict

import fitz  # PyMuPDF

# --- tunables (defaults; overridable via CLI / sidecar env) -----------------
TEXT_MIN_CHARS = 100   # non-whitespace chars on a page for it to count as a real text layer
SCANNED_FRAC = 0.50    # >= this fraction of image/empty pages => doc is "scanned"
MAX_PAGES = 20         # cap pages sampled per doc (evenly spread) for a quick pass
DETECT_TABLES = True


@dataclass
class PdfProfile:
    path: str
    pages: int = 0
    sampled: int = 0
    text_pages: int = 0          # sampled pages with a real text layer
    image_pages: int = 0         # sampled pages that are image-only / empty
    table_pages: int = 0         # sampled pages containing >=1 detected table
    total_text_chars: int = 0    # non-whitespace chars across sampled pages
    klass: str = "born_digital"  # born_digital | scanned | empty | error
    has_tables: bool = False
    needs_ocr: bool = False      # scanned/empty docs need an OCR convert pass
    route: str = "text_fast"     # text_fast | ocr   (work type, device-agnostic)
    error: str = ""

    def as_dict(self):
        return asdict(self)


def _sample_indices(n: int, cap: int):
    """Evenly spread up to `cap` page indices across an n-page doc."""
    if n <= cap:
        return range(n)
    step = n / float(cap)
    return [min(n - 1, int(i * step)) for i in range(cap)]


def profile_pdf(path: str,
                text_min_chars: int = TEXT_MIN_CHARS,
                scanned_frac: float = SCANNED_FRAC,
                max_pages: int = MAX_PAGES,
                detect_tables: bool = DETECT_TABLES) -> PdfProfile:
    """Profile a PDF on disk."""
    p = PdfProfile(path=path)
    try:
        doc = fitz.open(path)
    except Exception as e:  # noqa: BLE001 - want any open failure recorded
        p.klass = "error"
        p.error = f"{type(e).__name__}: {e}"
        return p
    return _profile_doc(doc, p, text_min_chars, scanned_frac, max_pages, detect_tables)


def profile_bytes(data: bytes, label: str = "<bytes>",
                  text_min_chars: int = TEXT_MIN_CHARS,
                  scanned_frac: float = SCANNED_FRAC,
                  max_pages: int = MAX_PAGES,
                  detect_tables: bool = DETECT_TABLES) -> PdfProfile:
    """Profile a PDF from an in-memory buffer (used by the sidecar)."""
    p = PdfProfile(path=label)
    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception as e:  # noqa: BLE001
        p.klass = "error"
        p.error = f"{type(e).__name__}: {e}"
        return p
    return _profile_doc(doc, p, text_min_chars, scanned_frac, max_pages, detect_tables)


def _profile_doc(doc, p: PdfProfile,
                 text_min_chars: int, scanned_frac: float,
                 max_pages: int, detect_tables: bool) -> PdfProfile:
    try:
        p.pages = doc.page_count
        if p.pages == 0:
            p.klass = "empty"
            p.needs_ocr = True
            p.route = "ocr"
            return p

        for i in _sample_indices(p.pages, max_pages):
            page = doc.load_page(i)
            p.sampled += 1
            txt = page.get_text("text")
            nchars = len("".join(txt.split()))
            p.total_text_chars += nchars
            if nchars >= text_min_chars:
                p.text_pages += 1
                # tables only make sense where there's a text/line layer
                if detect_tables:
                    try:
                        if len(page.find_tables().tables) > 0:
                            p.table_pages += 1
                    except Exception:  # noqa: BLE001 - table finder is best-effort
                        pass
            else:
                p.image_pages += 1

        frac_image = p.image_pages / p.sampled if p.sampled else 1.0
        if p.total_text_chars < text_min_chars:
            p.klass = "scanned" if p.pages else "empty"
        elif frac_image >= scanned_frac:
            p.klass = "scanned"
        else:
            p.klass = "born_digital"

        p.has_tables = p.table_pages > 0
        p.needs_ocr = p.klass == "scanned"
        p.route = "ocr" if p.needs_ocr else "text_fast"
        return p
    finally:
        doc.close()


def extract_text(doc) -> str:
    """Full-document plain-text extraction for the fast-path route.

    Byte-for-byte the same logic the fast-path benchmark validated
    (bench_fastpath.fast_extract): every page's get_text("text"), joined with
    newlines, NO sampling cap — the whole document, not the profiler's 20-page
    sample. bench_fastpath imports this so the benchmarked extraction and the
    live sidecar extraction can never drift apart.
    """
    parts = [doc.load_page(i).get_text("text") for i in range(doc.page_count)]
    return "\n".join(parts)


def extract_text_bytes(data: bytes) -> str:
    """Extract full text from an in-memory PDF buffer (used by the sidecar)."""
    doc = fitz.open(stream=data, filetype="pdf")
    try:
        return extract_text(doc)
    finally:
        doc.close()


def _worker(args):
    return profile_pdf(*args).as_dict()


def main(argv=None):
    ap = argparse.ArgumentParser(description="Profile a PDF corpus (born-digital/scanned/tables).")
    ap.add_argument("corpus", help="directory of PDFs (recursed)")
    ap.add_argument("--json", help="write per-file profiles to this JSON path")
    ap.add_argument("--workers", type=int, default=min(8, (os.cpu_count() or 2)))
    ap.add_argument("--text-min-chars", type=int, default=TEXT_MIN_CHARS)
    ap.add_argument("--scanned-frac", type=float, default=SCANNED_FRAC)
    ap.add_argument("--max-pages", type=int, default=MAX_PAGES)
    ap.add_argument("--no-tables", action="store_true")
    a = ap.parse_args(argv)

    pdfs = []
    for root, _dirs, files in os.walk(a.corpus):
        for f in files:
            if f.lower().endswith(".pdf"):
                pdfs.append(os.path.join(root, f))
    pdfs.sort()
    if not pdfs:
        print(f"No PDFs found under {a.corpus}", file=sys.stderr)
        return 2

    detect_tables = not a.no_tables
    job_args = [(p, a.text_min_chars, a.scanned_frac, a.max_pages, detect_tables) for p in pdfs]

    t0 = time.time()
    results = []
    with cf.ProcessPoolExecutor(max_workers=a.workers) as ex:
        for i, r in enumerate(ex.map(_worker, job_args, chunksize=4), 1):
            results.append(r)
            if i % 50 == 0 or i == len(pdfs):
                print(f"  ...profiled {i}/{len(pdfs)}", file=sys.stderr, flush=True)
    dt = time.time() - t0

    n = len(results)
    born = sum(1 for r in results if r["klass"] == "born_digital")
    scanned = sum(1 for r in results if r["klass"] == "scanned")
    empty = sum(1 for r in results if r["klass"] == "empty")
    err = sum(1 for r in results if r["klass"] == "error")
    tables = sum(1 for r in results if r["has_tables"])
    total_pages = sum(r["pages"] for r in results)
    ocr = sum(1 for r in results if r["route"] == "ocr")

    def pct(x):
        return f"{100.0 * x / n:.1f}%" if n else "n/a"

    print()
    print("=" * 60)
    print(f"  Corpus profile: {a.corpus}")
    print("=" * 60)
    print(f"  PDFs profiled      : {n}  ({total_pages} pages, {dt:.1f}s, {a.workers} workers)")
    print(f"  Born-digital       : {born:4d}  ({pct(born)})  -> text_fast (CPU, no OCR)")
    print(f"  Scanned (need OCR) : {scanned:4d}  ({pct(scanned)})  -> ocr")
    if empty:
        print(f"  Empty (0 pages)    : {empty:4d}  ({pct(empty)})  -> ocr")
    if err:
        print(f"  Errors (unreadable): {err:4d}  ({pct(err)})")
    print(f"  Has tables         : {tables:4d}  ({pct(tables)})  -> table-aware extract")
    print("-" * 60)
    print(f"  Routing: {n - ocr} text_fast  |  {ocr} ocr")
    print(f"  OCR device default : Docling CPU  (GPU-OCR opt-in via mode-lock; no speedup, COMPARISON.md)")
    print("=" * 60)

    if a.json:
        with open(a.json, "w") as fh:
            json.dump({
                "corpus": os.path.abspath(a.corpus),
                "generated_s": round(dt, 1),
                "params": {
                    "text_min_chars": a.text_min_chars,
                    "scanned_frac": a.scanned_frac,
                    "max_pages": a.max_pages,
                    "detect_tables": detect_tables,
                },
                "summary": {
                    "pdfs": n, "total_pages": total_pages,
                    "born_digital": born, "scanned": scanned,
                    "empty": empty, "error": err, "has_tables": tables,
                    "route_text_fast": n - ocr, "route_ocr": ocr,
                    "ocr_device_default": "cpu",
                },
                "files": results,
            }, fh, indent=2)
        print(f"  wrote {a.json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
