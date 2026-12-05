# WP-C3 hand check — QA findings (upload "disappearance" investigation)

**Date:** 2026-07-26 · **Raised by:** Mub, during the WP-C3 rendered-pixels hand check.
**Verdict up front:** no defect in ingestion, C1, C2, C2.1, or C3. Two findings, both
**UX/trust gaps** — not security or data-loss bugs. Neither blocks WP-C3.

---

## What happened

During the hand check, two Protected-B docs uploaded as test fixtures "did not appear"
in the register; three later uploads did. This read as flaky ingestion. Root-cause dig
(container health, API logs, `ingest_files`, `document_compartments`, pending/processed
dirs) showed the pipeline was healthy throughout and every doc was accounted for.

Today's five uploads, in order:

| # | Time | Doc | `ingest_files.status` | Compartment-tagged | Visible to admin register |
|---|------|-----|----------------------|--------------------|---------------------------|
| 1 | 12:19 | C3 Handcheck.pdf | **skipped_empty** | Yes (`707053c2…`) | No |
| 2 | 12:20 | S-34_E_092.pdf | finalized | Yes (`707053c2…`) | No |
| 3 | 12:29 | Religions Role In World Affairs V1.5.pdf | finalized | No | Yes |
| 4 | 12:35 | WVPD_Kuloko_Capital_Request_DRAFT.pdf | finalized | No | Yes |
| 5 | 12:50 | Walmart IT luggage 1.pdf | finalized | No | Yes |

The two "missing" docs are the only two tagged into a compartment (`707053c2…`, created
earlier in the hand check). The register correctly hid them because the viewing admin
account is **not a member** of that compartment. **C2.1's enumeration guard did exactly
its job** — this was an inadvertent live C2.1 test, and it passed.

**Key mental model (deliberate, police-grade):** coverage = compartment **membership**,
not the `compartments.manage` capability. An admin can *manage* a compartment (see its
name, tag/relabel/deactivate it) without being able to *read the documents inside it*.
Managing ≠ membership. This is intentional — a compartment administrator should not
automatically read every case file — but it is exactly why the uploader's own freshly
tagged docs went invisible to them.

---

## Finding 1 — Uploader gets no cue when their doc is tagged into a compartment they can't cover

**Severity:** UX / trust. **Not** a defect — working as designed (D4 no-oracle).

From the uploader's seat, a successful upload + tag into a non-covered compartment is
indistinguishable from a lost upload: success toast, then the doc is absent from the
register with no explanation. This is the precise reaction it produced here, from the
person who built it — a real customer will read it as "the appliance ate my document."

**Suggested remedy (not for C3 — log for surfacing/C5-ish work):** an immediate
post-upload confirmation to the uploader — e.g. "Uploaded and tagged to *[compartment]*;
it will only be visible to that compartment's members." This tells the uploader what
happened without leaking anything (the uploader chose the compartment, so naming it back
to them is not an oracle). Care: only echo a compartment the actor was entitled to assign
in the first place (C2-β), so the confirmation never becomes a leak surface.

## Finding 2 — `skipped_empty` is silent; scanned/image-only PDFs ingest as non-retrievable with no signal

**Severity:** UX / trust, with a real coverage question behind it.

`C3 Handcheck.pdf` (1.1 MB) came back `status = skipped_empty` — the extractor pulled
**zero text**, almost certainly an image-only/scanned PDF with no OCR. It "uploaded
successfully" but is non-retrievable, and nothing told the uploader. For a police customer
who scans large volumes of paper, "scanned document silently ingests as empty and is never
searchable" is a meaningful gap.

**Two things to decide:**
1. **Signal it.** `skipped_empty` should surface to the uploader ("no extractable text —
   this document won't be searchable"), not just sit in a status column.
2. **Product question:** should the pipeline **OCR** image-only PDFs, or is silent-skip the
   intended boundary of the appliance? This is a scope decision, not a bug — but it should
   be a *decided* boundary, not an accidental one.

---

## Disposition

- Both findings **logged, neither blocks WP-C3.** WP-C3 remains green/committed at `0884c65`.
- Finding 1's remedy is surfacing work (fits the C5 chips/labels/surfacing family).
- Finding 2 needs a product call on OCR scope before it's sized.
- Hand-check steps D/E (grant→coverage / revoke→loss) can be closed *using these two docs*:
  grant the admin's group membership of `707053c2…`, refresh → both docs appear (proves the
  diagnosis and step D); revoke → they vanish (step E).
