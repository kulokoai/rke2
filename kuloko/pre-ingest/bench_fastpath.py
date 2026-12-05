#!/usr/bin/env python3
"""Fast-path (PyMuPDF) vs Docling extraction benchmark for born-digital PDFs.

Runs inside kuloko-pre-ingest (has PyMuPDF; can reach docling-cpu + ollama).
For each PDF: extract text both ways, time each, and measure equivalence of the
extracted text (lexical word-overlap + semantic cosine via the pipeline's own
embed model). The semantic cosine is the proxy for "are the chunks/answers
equivalent" — if the embedding of the fast-path text ~= the embedding of the
Docling text, retrieval and generated answers land in the same place.
"""
import json, os, re, sys, time, urllib.request, urllib.error

import fitz  # PyMuPDF

import profiler  # shared fast-path extraction (single source of truth)

DOCLING = os.environ.get("DOCLING_URL", "http://docling-cpu:5001")
OLLAMA = os.environ.get("OLLAMA_URL", "http://ollama:11434")
EMBED_MODEL = os.environ.get("EMBED_MODEL", "nomic-embed-text:137m-v1.5-fp16")
EMBED_CHARS = 6000  # match INGEST_EMBED_MAX_CHARS

WORD = re.compile(r"[a-z0-9]+")
# Docling embeds full-page renders as base64 image data URIs in the markdown;
# strip those (and any image embed) so we compare TEXT, not base64.
IMG = re.compile(r"!\[[^\]]*\]\([^)]*\)")


def clean_md(md):
    return IMG.sub(" ", md)


def http(url, data=None, headers=None, method=None, timeout=300):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()


# ---- fast path: PyMuPDF -----------------------------------------------------
def fast_extract(path):
    t0 = time.perf_counter()
    doc = fitz.open(path)
    text = profiler.extract_text(doc)  # same logic the sidecar serves live
    doc.close()
    return text, (time.perf_counter() - t0) * 1000.0


# ---- docling convert (async + poll + result), do_ocr off --------------------
def docling_extract(path):
    fname = os.path.basename(path)
    options = {
        "to_formats": ["md"], "do_ocr": False, "force_ocr": False,
        "ocr_engine": "easyocr", "ocr_lang": ["en"], "pdf_backend": "dlparse_v2",
        "table_mode": "fast", "do_table_structure": True,
    }
    boundary = "----bench" + os.urandom(8).hex()
    body = b""
    body += ("--%s\r\nContent-Disposition: form-data; name=\"files\"; filename=\"%s\"\r\n"
             "Content-Type: application/octet-stream\r\n\r\n" % (boundary, fname)).encode()
    body += open(path, "rb").read()
    body += ("\r\n--%s\r\nContent-Disposition: form-data; name=\"options\"\r\n\r\n%s\r\n--%s--\r\n"
             % (boundary, json.dumps(options), boundary)).encode()
    hdr = {"Content-Type": "multipart/form-data; boundary=%s" % boundary}

    t0 = time.perf_counter()
    _, raw = http(DOCLING + "/v1/convert/file/async", data=body, headers=hdr, method="POST")
    task_id = json.loads(raw)["task_id"]
    # poll
    deadline = time.perf_counter() + 600
    while True:
        _, raw = http(DOCLING + "/v1/status/poll/" + task_id, timeout=60)
        st = json.loads(raw).get("task_status")
        if st in ("success", "failure", "error"):
            break
        if time.perf_counter() > deadline:
            raise TimeoutError("docling poll timeout")
        time.sleep(0.4)
    if st != "success":
        raise RuntimeError("docling task_status=%s" % st)
    _, raw = http(DOCLING + "/v1/result/" + task_id, timeout=120)
    res = json.loads(raw)
    dt = (time.perf_counter() - t0) * 1000.0
    doc = res.get("document", res)
    md = doc.get("md_content") or doc.get("text_content") or doc.get("markdown") or ""
    return clean_md(md), dt  # strip base64 image embeds -> text only


# ---- equivalence ------------------------------------------------------------
def words(s):
    return WORD.findall(s.lower())


def embed(text):
    data = json.dumps({"model": EMBED_MODEL, "input": [text[:EMBED_CHARS] or " "]}).encode()
    _, raw = http(OLLAMA + "/api/embed", data=data,
                  headers={"Content-Type": "application/json"}, method="POST", timeout=180)
    j = json.loads(raw)
    emb = j.get("embeddings") or j.get("embedding")
    return emb[0] if emb and isinstance(emb[0], list) else emb


def cosine(a, b):
    if not a or not b:
        return float("nan")
    dot = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a) ** 0.5
    nb = sum(y * y for y in b) ** 0.5
    return dot / (na * nb) if na and nb else float("nan")


def main():
    pdfs = sorted(os.path.join(sys.argv[1], f) for f in os.listdir(sys.argv[1])
                  if f.lower().endswith(".pdf"))
    rows = []
    for p in pdfs:
        name = os.path.basename(p)[:42]
        try:
            ftext, fms = fast_extract(p)
            dtext, dms = docling_extract(p)
            wf, wd = set(words(ftext)), set(words(dtext))
            jac = len(wf & wd) / len(wf | wd) if (wf | wd) else float("nan")
            cov = len(wf & wd) / len(wd) if wd else float("nan")  # docling words captured by fast
            ef, ed = embed(ftext), embed(dtext)
            cos = cosine(ef, ed)
            rows.append(dict(name=name, fms=fms, dms=dms, wf=len(words(ftext)), wd=len(words(dtext)),
                             jac=jac, cov=cov, cos=cos))
            print("  done: %-42s fast=%6.1fms docling=%8.1fms jac=%.2f cos=%.3f" %
                  (name, fms, dms, jac, cos), flush=True)
        except Exception as e:  # noqa
            print("  ERROR %-42s %s" % (name, e), flush=True)
            rows.append(dict(name=name, err=str(e)))

    ok = [r for r in rows if "err" not in r]
    print("\n" + "=" * 96)
    print("%-44s %9s %11s %6s %6s %6s %6s" % ("doc", "fast(ms)", "docling(ms)", "x", "jac", "cov", "cos"))
    print("-" * 96)
    for r in rows:
        if "err" in r:
            print("%-44s  ERROR: %s" % (r["name"], r["err"]))
            continue
        print("%-44s %9.1f %11.1f %6.0f %6.2f %6.2f %6.3f" %
              (r["name"], r["fms"], r["dms"], r["dms"] / r["fms"] if r["fms"] else 0,
               r["jac"], r["cov"], r["cos"]))
    if ok:
        import statistics as st
        mf = st.mean(r["fms"] for r in ok); md = st.mean(r["dms"] for r in ok)
        print("-" * 96)
        print("%-44s %9.1f %11.1f %6.0f %6.2f %6.2f %6.3f" %
              ("MEAN (n=%d)" % len(ok), mf, md, md / mf if mf else 0,
               st.mean(r["jac"] for r in ok), st.mean(r["cov"] for r in ok),
               st.mean(r["cos"] for r in ok)))
        print("TOTAL wall: fast=%.1fms  docling=%.1fms  ->  %.0fx faster" %
              (sum(r["fms"] for r in ok), sum(r["dms"] for r in ok),
               sum(r["dms"] for r in ok) / sum(r["fms"] for r in ok)))
    print("=" * 96)
    print("\nLegend: x=docling/fast time ratio | jac=word Jaccard | cov=docling-words"
          " captured by fast-path | cos=cosine of nomic embeddings (semantic equivalence)")


if __name__ == "__main__":
    main()
