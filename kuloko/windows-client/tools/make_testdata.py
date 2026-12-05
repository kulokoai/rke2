"""Generate a test corpus for Kuloko Prep. Developer tool.

CONFIDENTIAL. Patent application in preparation.

    python tools\\make_testdata.py
    python tools\\make_testdata.py --out D:\\kprep-testdata
    python tools\\make_testdata.py --big        # also the over-the-limit file

WHY GENERATE RATHER THAN DOWNLOAD
---------------------------------
Three reasons, and the first is the one that matters.

**Every file carries a canary.** `KULOKOCANARY` is written into each document
wherever the format allows. That is what makes the disk checks meaningful: any
file anywhere on the machine can be tested directly for document-derived
content rather than guessed at. A PDF downloaded from the internet tells you
nothing when you go looking for a spill.

**It is reproducible.** The same corpus on every machine, and on an air-gapped
pilot workstation where downloading is not an option anyway.

**It is ours.** Real documents dragged in from elsewhere carry licensing and,
on a police deployment, provenance questions nobody wants to answer later.

WHAT IT MAKES
-------------
Not "some files" — files chosen to reach specific paths through the product.
See the table printed at the end, and `scenarios.md` for what each should do.
"""

from __future__ import annotations

import argparse
import os
import random
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

# Builds a real Outlook mailbox by mounting a NEW store, filling it, and
# detaching it again. It never reads or writes the user's own mail — the only
# folder it touches is one it created inside the store it created.
#
# Deliberately covers three shapes the reader has to get right: several plain
# messages, a message carrying an attachment (which must become its OWN
# member, since an attachment may warrant a different classification from its
# covering mail), and a nested folder (so folder provenance has something to
# carry).
_OUTLOOK_FIXTURE = r"""
$ErrorActionPreference = 'Stop'
$ol = New-Object -ComObject Outlook.Application
$ns = $ol.GetNamespace('MAPI')
$ns.AddStoreEx('{PST}', 3)
$store = $ns.Stores | Where-Object { $_.FilePath -eq '{PST}' }
$root  = $store.GetRootFolder()
$case  = $root.Folders.Add('Case Files')
$sub   = $case.Folders.Add('Interviews')
foreach ($i in 1..3) {
  $m = $ol.CreateItem(0)
  $m.Subject = '{MARKER} briefing ' + $i
  $m.Body    = '{MARKER} This message body proves the mailbox was read. Item ' + $i + '.'
  $m.Move($case) | Out-Null
}
$m = $ol.CreateItem(0)
$m.Subject = '{MARKER} interview note'
$m.Body    = '{MARKER} Filed under a nested folder.'
$m.Move($sub) | Out-Null
$att = Join-Path $env:TEMP 'kuloko_attachment.txt'
Set-Content -Path $att -Value '{MARKER} attached evidence document'
$m = $ol.CreateItem(0)
$m.Subject = '{MARKER} with attachment'
$m.Body    = '{MARKER} covering note'
$m.Attachments.Add($att) | Out-Null
$m.Move($case) | Out-Null
Start-Sleep -Milliseconds 800
$ns.RemoveStore($root)
Remove-Item $att -Force
"""

MARKER = "KULOKOCANARY"

# Plausible-looking body text. Deliberately dull: the point is to exercise the
# parser, and anything resembling real case material would be a bad habit to
# get into on a product like this.
BODY = [
    f"{MARKER}-ALPHA Operation report filed under section 4.",
    "Subject was observed at the north entrance at 0423 hours.",
    f"{MARKER}-BRAVO Evidence bag 11-77 logged by duty officer.",
    "Cross reference case file 2291-K for corroborating statements.",
    f"{MARKER}-CHARLIE Disclosure restricted to cleared personnel only.",
    "Vehicle registration partially obscured; enhancement requested.",
    f"{MARKER}-DELTA Continuity of exhibit maintained throughout.",
    "Witness statement transcribed and countersigned at 0915 hours.",
]


# ==========================================================================
# Building blocks
# ==========================================================================

def page_image(page_no: int, width: int = 1700, height: int = 2200, degrade: bool = False):
    """Render a page of text as a picture.

    This is how the image-only PDFs get made, and it is the whole point of
    them: there is no text layer, so Docling has to run OCR. The spike
    measured that path at 17-20 s for two pages, against 6.9 s for three pages
    of native text — a difference worth seeing for yourself.

    `degrade` adds scan artefacts — speckle, a slight rotation, softened
    contrast. Real scans look like that, and OCR on a pristine synthetic page
    flatters the engine in a way that will not survive contact with a police
    filing cabinet.
    """
    from PIL import Image, ImageDraw, ImageFont

    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)

    # A real TrueType face if one is available: OCR on bitmap-font text is
    # unrepresentatively bad and would make the corpus misleading.
    font = None
    for candidate in (r"C:\Windows\Fonts\arial.ttf", r"C:\Windows\Fonts\segoeui.ttf"):
        if os.path.exists(candidate):
            font = ImageFont.truetype(candidate, 44)
            break
    if font is None:
        font = ImageFont.load_default()

    margin = 140
    # Deliberately narrow. RapidOCR's small PP-OCRv6 recognition model
    # degrades badly on long lines at this resolution — with the full page
    # width it reduced a perfectly legible line to "KuUu   ccer". Shorter
    # lines keep the canary recoverable, which is what the whole corpus
    # depends on.
    usable = int((width - 2 * margin) * 0.72)

    def wrap(text: str) -> list[str]:
        """Break a line to fit the page.

        Not cosmetic. Without it a long line runs off the right edge and is
        simply clipped — the pixels are gone, so OCR cannot recover what was
        never drawn. The first version of this corpus lost most of one line
        that way and the OCR output looked like a recognition failure rather
        than a generator bug.
        """
        words, lines, current = text.split(), [], ""
        for word in words:
            candidate = f"{current} {word}".strip()
            if draw.textlength(candidate, font=font) <= usable:
                current = candidate
            else:
                if current:
                    lines.append(current)
                current = word
        if current:
            lines.append(current)
        return lines

    draw.text((margin, 60), f"SCANNED PAGE {page_no}", fill="black", font=font)
    y = 160
    for line in BODY:
        for wrapped in wrap(line):
            if y > height - 120:
                return image
            draw.text((margin, y), wrapped, fill="black", font=font)
            y += 64
        y += 18

    if degrade:
        image = _add_scan_artefacts(image)
    return image


def _add_scan_artefacts(image):
    """Make a clean render look like something that went through a scanner."""
    from PIL import Image, ImageFilter

    random.seed(3)
    image = image.rotate(0.4, resample=Image.BICUBIC, fillcolor="white")
    image = image.filter(ImageFilter.GaussianBlur(0.6))

    pixels = image.load()
    width, height = image.size
    for _ in range((width * height) // 900):
        x, y = random.randrange(width), random.randrange(height)
        shade = random.randrange(90, 190)
        pixels[x, y] = (shade, shade, shade)
    return image


def noise_image(width: int = 1400, height: int = 1000):
    """A large, poorly-compressible photo-like image.

    Used for the big-embedded-images PDF. Random noise rather than a gradient
    because a gradient compresses to almost nothing and the file would not be
    large enough to be interesting.
    """
    from PIL import Image

    random.seed(11)
    image = Image.new("RGB", (width, height))
    image.putdata(
        [
            (random.randint(0, 255), random.randint(0, 255), random.randint(0, 255))
            for _ in range(width * height)
        ]
    )
    return image


# ==========================================================================
# The corpus
# ==========================================================================

def make_pdfs(out: Path, made: list[tuple[str, str]]) -> None:
    from reportlab.lib.pagesizes import LETTER
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas as rlcanvas

    # --- text-native, the fast path --------------------------------------
    path = out / "text-native.pdf"
    c = rlcanvas.Canvas(str(path), pagesize=LETTER)
    for page in range(3):
        c.setFont("Helvetica-Bold", 16)
        c.drawString(72, 720, f"THREAT ASSESSMENT — PAGE {page + 1}")
        c.setFont("Helvetica", 11)
        y = 680
        for line in BODY:
            c.drawString(72, y, line)
            y -= 22
        c.showPage()
    c.save()
    made.append((path.name, "3 pages of real text. No OCR, parses in seconds."))

    # --- a 25-page one, for the performance bar --------------------------
    #
    # NF-4 measures a "text-native 20-page PDF" against the appliance's shared
    # queue under load. This is that file.
    path = out / "text-native-25pp.pdf"
    c = rlcanvas.Canvas(str(path), pagesize=LETTER)
    for page in range(25):
        c.setFont("Helvetica-Bold", 16)
        c.drawString(72, 720, f"CASE FILE 2291-K — PAGE {page + 1} OF 25")
        c.setFont("Helvetica", 11)
        y = 680
        for line in BODY * 2:
            c.drawString(72, y, line)
            y -= 22
        c.showPage()
    c.save()
    made.append((path.name, "25 pages of text. The NF-4 performance comparison."))

    # --- image-only, the OCR path ----------------------------------------
    #
    # Built with PIL rather than reportlab: saving images straight to PDF
    # guarantees there is no text layer at all, which is exactly what makes
    # this the OCR case.
    pages = [page_image(n + 1) for n in range(2)]
    path = out / "scanned-image-only.pdf"
    pages[0].save(str(path), save_all=True, append_images=pages[1:], resolution=200)
    made.append((path.name, "No text layer. Forces OCR — slow, and the path most likely to spill."))

    # A scan that looks like a scan: speckle, a slight skew, soft contrast.
    # OCR on a pristine synthetic page flatters the engine, and the output is
    # a fair bit worse here. That is the point — the app must pass whatever
    # comes back through untouched (constraint 2). Anything that "cleans up"
    # a mangled line makes client output differ from the appliance's.
    pages = [page_image(n + 1, degrade=True) for n in range(2)]
    path = out / "scanned-poor-quality.pdf"
    pages[0].save(str(path), save_all=True, append_images=pages[1:], resolution=200)
    made.append((path.name, "Speckled, skewed scan. OCR does noticeably worse — as it should."))

    # --- half and half ---------------------------------------------------
    path = out / "mixed-text-and-scan.pdf"
    c = rlcanvas.Canvas(str(path), pagesize=LETTER)
    c.setFont("Helvetica-Bold", 16)
    c.drawString(72, 720, "COVER SHEET (SELECTABLE TEXT)")
    c.setFont("Helvetica", 11)
    y = 680
    for line in BODY:
        c.drawString(72, y, line)
        y -= 22
    c.showPage()
    c.drawImage(ImageReader(page_image(2)), 0, 0, width=612, height=792)
    c.showPage()
    c.save()
    made.append((path.name, "Page 1 text, page 2 scanned. The realistic case."))

    # --- big embedded images ---------------------------------------------
    path = out / "large-images.pdf"
    c = rlcanvas.Canvas(str(path), pagesize=LETTER)
    photo = ImageReader(noise_image())
    for page in range(2):
        c.drawImage(photo, 36, 300, width=540, height=400)
        c.setFont("Helvetica", 11)
        c.drawString(72, 250, BODY[page % len(BODY)])
        c.showPage()
    c.save()
    made.append((path.name, "Heavy images, light text. Slowest to parse per page."))

    # --- nothing at all --------------------------------------------------
    #
    # The appliance decides what an empty extraction means (`skipped_empty`);
    # the app never makes that judgement itself. This is how you see it do so.
    path = out / "blank.pdf"
    c = rlcanvas.Canvas(str(path), pagesize=LETTER)
    c.showPage()
    c.save()
    made.append((path.name, "One empty page. The appliance decides it is empty, not the app."))

    # --- duplicate filenames, matching the mock's register ---------------
    #
    # `quarterly-threat-assessment.pdf` is visible to both users, so it should
    # badge. `northfield-surveillance-log.pdf` sits in a compartment only the
    # analyst holds. `selkirk-warrant.docx` (below) is in one NEITHER user
    # holds, and must therefore look exactly like a file that was never
    # uploaded — no badge at all.
    for name, note in [
        ("quarterly-threat-assessment.pdf", "Duplicate name, visible to everyone. Should badge."),
        (
            "northfield-surveillance-log.pdf",
            "Duplicate in op-northfield. Badges for analyst, not for constable.",
        ),
    ]:
        path = out / name
        c = rlcanvas.Canvas(str(path), pagesize=LETTER)
        c.setFont("Helvetica", 11)
        c.drawString(72, 700, BODY[0])
        c.showPage()
        c.save()
        made.append((name, note))

    # --- a file Docling cannot parse -------------------------------------
    #
    # Valid header, garbage body. Reaches the local parse and fails there,
    # which must NOT lose the document: the source goes up alone and the
    # appliance parses it (G-3).
    path = out / "corrupt.pdf"
    random.seed(7)
    path.write_bytes(b"%PDF-1.7\n" + bytes(random.randrange(256) for _ in range(6000)))
    made.append((path.name, "Local parse fails. Must still ingest via fallback."))


def make_office(out: Path, made: list[tuple[str, str]]) -> None:
    from docx import Document
    from docx.shared import Inches
    import openpyxl
    from pptx import Presentation
    from pptx.util import Inches as PInches

    # --- DOCX with a table and an image -----------------------------------
    photo = out / "_tmp_photo.png"
    noise_image(700, 500).save(photo)

    document = Document()
    document.add_heading("OPERATIONAL SUMMARY", 0)
    for line in BODY:
        document.add_paragraph(line)
    table = document.add_table(rows=1, cols=3)
    header = table.rows[0].cells
    header[0].text, header[1].text, header[2].text = "Exhibit", "Description", "Officer"
    for i, line in enumerate(BODY[:4]):
        row = table.add_row().cells
        row[0].text = f"{MARKER}-EX{i}"
        row[1].text = line
        row[2].text = f"OFF-{i:03d}"
    document.add_picture(str(photo), width=Inches(4))
    document.save(str(out / "report-with-table.docx"))
    made.append(("report-with-table.docx", "Text, a table and an image. Checks table rendering."))

    # Same content, the name of a document in a compartment NEITHER test user
    # can see. Must produce NO duplicate badge — identical to a genuine miss.
    document.save(str(out / "selkirk-warrant.docx"))
    made.append(("selkirk-warrant.docx", "Duplicate in an unseen compartment. Must NOT badge."))

    # --- PPTX -------------------------------------------------------------
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[0])
    slide.shapes.title.text = "BRIEFING"
    slide.placeholders[1].text = BODY[0]
    slide = presentation.slides.add_slide(presentation.slide_layouts[1])
    slide.shapes.title.text = "FINDINGS"
    frame = slide.placeholders[1].text_frame
    frame.text = BODY[1]
    for line in BODY[2:5]:
        frame.add_paragraph().text = line
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "EXHIBIT"
    slide.shapes.add_picture(str(photo), PInches(1), PInches(2), width=PInches(5))
    presentation.save(str(out / "briefing.pptx"))
    made.append(("briefing.pptx", "3 slides including an image."))

    # --- XLSX -------------------------------------------------------------
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = "Exhibits"
    sheet.append(["Item", "Detail", "Officer"])
    for i, line in enumerate(BODY):
        sheet.append([f"{MARKER}-ROW{i}", line, f"OFF-{i:03d}"])
    second = workbook.create_sheet("Continuity")
    second.append(["Time", "Event"])
    for i, line in enumerate(BODY[:4]):
        second.append([f"{4 + i:02d}:00", line])
    workbook.save(str(out / "evidence.xlsx"))
    made.append(("evidence.xlsx", "Two sheets. Parses in milliseconds."))

    photo.unlink(missing_ok=True)


def make_text_formats(out: Path, made: list[tuple[str, str]]) -> None:
    # Plain text IS supported: Docling routes `.txt` through its Markdown
    # backend. Worth having in the corpus precisely because it looks like it
    # might not be — police work is full of plain-text logs, CAD exports and
    # device dumps, and an appliance that refused them would be a problem.
    (out / "notes.txt").write_text(
        f"{MARKER} plain text notes\n\n" + "\n".join(BODY) + "\n", encoding="utf-8"
    )
    made.append(("notes.txt", "Plain text. Supported — Docling parses it as Markdown."))

    (out / "notes.md").write_text(
        "# Field Notes\n\n" + "\n\n".join(BODY) + "\n\n## Annex\n\n| Ref | Detail |\n|---|---|\n"
        + "\n".join(f"| {MARKER}-{i} | {line} |" for i, line in enumerate(BODY[:3])) + "\n",
        encoding="utf-8",
    )
    made.append(("notes.md", "Markdown with a table."))

    (out / "report.html").write_text(
        "<html><head><title>Report</title></head><body><h1>SUMMARY</h1>"
        + "".join(f"<p>{line}</p>" for line in BODY)
        + "<table><tr><th>Ref</th><th>Detail</th></tr>"
        + "".join(f"<tr><td>{MARKER}-{i}</td><td>{line}</td></tr>" for i, line in enumerate(BODY[:3]))
        + "</table></body></html>",
        encoding="utf-8",
    )
    made.append(("report.html", "HTML with a table."))

    (out / "log.csv").write_text(
        "time,ref,detail\n"
        + "\n".join(f"{4 + i:02d}:00,{MARKER}-{i},\"{line}\"" for i, line in enumerate(BODY)),
        encoding="utf-8",
    )
    made.append(("log.csv", "CSV."))


def make_images(out: Path, made: list[tuple[str, str]]) -> None:
    page = page_image(1, 1200, 1600)
    page.save(str(out / "scan.png"))
    page.convert("RGB").save(str(out / "scan.jpg"), quality=88)
    page.save(str(out / "scan.tiff"))
    page.convert("RGB").save(str(out / "scan.bmp"))
    made.append(("scan.png / .jpg / .tiff / .bmp", "Loose images. All go through OCR."))


def _astronaut_png() -> Path | None:
    """scikit-image's public-domain NASA portrait, found without importing
    scikit-image (it may live in a different environment): this interpreter's
    first, then the Docling environments next to it."""
    candidates = [Path(sys.prefix) / "Lib" / "site-packages"]
    for root in (Path(r"D:\kuloko-spike"), Path(r"C:\kuloko-spike")):
        candidates += sorted(root.glob("venv*/Lib/site-packages"))
    for site in candidates:
        png = site / "skimage" / "data" / "astronaut.png"
        if png.is_file():
            return png
    return None


#: cctv_clip.mp4: a fixed camera for 60 s; the van crosses between these times.
CCTV_VAN_FROM, CCTV_VAN_TO = 37.0, 41.0


def _cctv_clip(target: Path) -> bool:
    """WP-V5: a fixed 'CCTV' view - a building with a sign reading KULOKO
    DINER - and, from 37 s to 41 s only, a yellow van with plate VAN 4471
    driving across. No scene change and nowhere near a 30-second floor frame:
    only a motion frame catches the van, and only frame OCR reads the sign and
    the plate."""
    import tempfile

    from PIL import Image, ImageDraw, ImageFont

    def font(size: int):
        for name in ("arialbd.ttf", "arial.ttf", "DejaVuSans-Bold.ttf"):
            try:
                return ImageFont.truetype(name, size)
            except OSError:
                continue
        return ImageFont.load_default(size=size)

    with tempfile.TemporaryDirectory() as tmp:
        street = Image.new("RGB", (1280, 720), (92, 98, 104))
        d = ImageDraw.Draw(street)
        d.rectangle((0, 520, 1280, 720), fill=(60, 60, 64))          # road
        d.rectangle((160, 120, 1120, 500), fill=(150, 120, 96))      # building
        d.rectangle((300, 150, 980, 260), fill=(250, 250, 240))      # sign board
        d.text((330, 160), "KULOKO DINER", fill=(200, 20, 20), font=font(84))
        street.save(Path(tmp) / "street.png")
        van = Image.new("RGBA", (360, 170), (0, 0, 0, 0))
        v = ImageDraw.Draw(van)
        v.rectangle((0, 0, 360, 140), fill=(240, 200, 20, 255))
        v.ellipse((40, 120, 100, 170), fill=(20, 20, 20, 255))
        v.ellipse((260, 120, 320, 170), fill=(20, 20, 20, 255))
        v.rectangle((110, 60, 290, 120), fill=(255, 255, 255, 255))
        v.text((122, 66), "VAN 4471", fill=(0, 0, 0, 255), font=font(40))
        van.save(Path(tmp) / "van.png")
        span = CCTV_VAN_TO - CCTV_VAN_FROM
        x = (f"if(between(t,{CCTV_VAN_FROM},{CCTV_VAN_TO}),"
             f"(t-{CCTV_VAN_FROM})/{span}*(W+w)-w,-w-10)")
        made = subprocess.run(
            ["ffmpeg", "-y", "-v", "error",
             "-loop", "1", "-framerate", "5", "-t", "60", "-i", str(Path(tmp) / "street.png"),
             "-loop", "1", "-framerate", "5", "-t", "60", "-i", str(Path(tmp) / "van.png"),
             "-filter_complex", f"[0:v][1:v]overlay=x='{x}':y=540:shortest=1,format=yuv420p[v]",
             "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(target)],
            capture_output=True,
        )
    return made.returncode == 0 and target.exists()


def make_rejects(out: Path, made: list[tuple[str, str]], big: bool) -> None:
    """Files that must NOT be sent, and one the local parser cannot handle."""

    # Containers. Docling refuses these outright — "File format not allowed" —
    # and there is a classification reason on top of the technical one: an
    # archive holds an unknown set of documents, each needing its own
    # classification decision. Filing everything inside at whatever the user
    # picked for the archive is exactly the judgement this product must never
    # make on their behalf. Users extract, then select.
    #
    # These are the files that exposed the bug where the UI filtered
    # unsupported types out of its button label while the backend queued and
    # sent them anyway.
    with zipfile.ZipFile(out / "archive.zip", "w") as archive:
        archive.writestr("inner.txt", f"{MARKER} inside an archive")
    made.append(("archive.zip", "Container. Must read 'Not sent', never 'Ingested'."))

    # A stub PST — four bytes of signature and nothing behind them. Still
    # useful: it is what a DAMAGED mailbox looks like, and the client must
    # refuse it cleanly rather than crashing the worker.
    (out / "mailbox.pst").write_bytes(b"!BDN" + bytes(512) + MARKER.encode())
    made.append(("mailbox.pst", "Damaged mailbox. Must refuse, not crash."))

    # A REAL Outlook mailbox, which is the only way to exercise the PST reader
    # at all: a PST cannot be synthesised from the standard library, and a
    # container reader that has never opened a real container is not tested.
    #
    # Built through Outlook COM into a store that is created, filled and then
    # detached — it never touches the user's own mail. It can still fail on a
    # machine where Outlook has never completed first-run setup, or where an
    # Outlook dialog is waiting for input; the mailbox tests skip themselves
    # when the fixture is absent, so a failure here is not fatal.
    if os.name == "nt":
        mailbox = out / "mailbox_real.pst"
        if mailbox.exists():
            mailbox.unlink()
        script = _OUTLOOK_FIXTURE.replace("{PST}", str(mailbox)).replace(
            "{MARKER}", MARKER
        )
        result = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True,
            text=True,
        )
        if mailbox.exists() and mailbox.stat().st_size > 0:
            made.append(("mailbox_real.pst", "Real mailbox. Expands to members."))
        else:
            print(
                "  (skipped mailbox_real.pst — Outlook COM unavailable: "
                f"{(result.stderr or result.stdout).strip()[:120]}\n"
                "   The mailbox tests will skip. Open Outlook once, close any "
                "dialog, and re-run.)",
                file=sys.stderr,
            )

    # --- Audio ------------------------------------------------------------
    #
    # A SPOKEN canary, which is the only kind that works for audio: the marker
    # has to survive being said out loud and transcribed back, so this one is
    # "Kuloko canary" as two words rather than the run-together MARKER the
    # text formats carry. Synthesised with Windows' built-in SAPI voice so the
    # corpus needs no extra dependency and no checked-in binary.
    #
    # This is what `test_audio_leaves_no_temp_file_behind` runs against. That
    # test is the tripwire for the single most fragile property in the audio
    # path: AsrPipeline writes a temp file when handed a BytesIO and not when
    # handed a Path, and the whole reason audio is accepted while video is
    # refused is that the sidecar hands it a Path. Without a fixture the test
    # skips, and a skipped tripwire is not a tripwire.
    if os.name == "nt":
        clip = out / "canary_clip.wav"
        script = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            f"$s.SetOutputToWaveFile('{clip}'); "
            "$s.Speak('Kuloko canary. This recording exists to prove that "
            "transcription ran and that nothing reached the disk.'); "
            "$s.Dispose()"
        )
        result = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True,
        )
        if result.returncode == 0 and clip.exists():
            made.append(("canary_clip.wav", "Spoken canary. Transcribes locally."))
        else:
            print(
                "  (skipped canary_clip.wav — SAPI unavailable; the audio "
                "no-spill test will skip)",
                file=sys.stderr,
            )

        # --- Video ----------------------------------------------------------
        #
        # The spoken canary again, as a video's soundtrack under a synthetic
        # test pattern, plus a video with NO audio track. The first is what
        # the video no-spill and parity tests run against; the second proves a
        # silent video still yields its frames rather than failing.
        if clip.exists() and shutil.which("ffmpeg"):
            pattern = "testsrc=size=320x240:rate=10"
            video = out / "canary_clip.mp4"
            made_video = subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", pattern,
                 "-i", str(clip), "-shortest", "-c:v", "libx264",
                 "-pix_fmt", "yuv420p", "-c:a", "aac", str(video)],
                capture_output=True,
            )
            silent = out / "silent_clip.mp4"
            made_silent = subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                 "-i", f"{pattern}:duration=25", "-c:v", "libx264",
                 "-pix_fmt", "yuv420p", str(silent)],
                capture_output=True,
            )
            if made_video.returncode == 0 and video.exists():
                made.append(("canary_clip.mp4", "Spoken canary as a video's soundtrack."))
            if made_silent.returncode == 0 and silent.exists():
                made.append(("silent_clip.mp4", "Video with no audio track: frames only."))
            # WP-D127: a REAL face, on screen from 4 s to 10 s, between blank
            # grey. The face-moment tests check it is found, at the right time,
            # and once (not once a second). The face is NASA's public-domain
            # portrait that scikit-image ships as `astronaut.png`.
            face_png = _astronaut_png()
            if face_png is not None:
                face_video = out / "face_clip.mp4"
                made_face = subprocess.run(
                    ["ffmpeg", "-y", "-v", "error",
                     "-f", "lavfi", "-i", "color=c=gray:size=512x512:rate=10:duration=4",
                     "-loop", "1", "-framerate", "10", "-t", "6", "-i", str(face_png),
                     "-f", "lavfi", "-i", "color=c=gray:size=512x512:rate=10:duration=2",
                     "-filter_complex",
                     "[1:v]scale=512:512,format=yuv420p,setsar=1[f];"
                     "[0:v]format=yuv420p,setsar=1[a];[2:v]format=yuv420p,setsar=1[b];"
                     "[a][f][b]concat=n=3:v=1:a=0[v]",
                     "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                     str(face_video)],
                    capture_output=True,
                )
                if made_face.returncode == 0 and face_video.exists():
                    made.append(("face_clip.mp4", "A real face from 4 s to 10 s: one face moment."))
            else:
                print("  (skipped face_clip.mp4 - needs scikit-image for its "
                      "public-domain portrait; the face-moment test will skip)",
                      file=sys.stderr)
            if _cctv_clip(out / "cctv_clip.mp4"):
                made.append(("cctv_clip.mp4", "Fixed camera; a yellow van crosses at 37-41 s: "
                             "one motion frame, the sign and plate read by OCR."))
        else:
            print(
                "  (skipped the video clips — needs canary_clip.wav and ffmpeg "
                "on PATH; the video tests will skip)",
                file=sys.stderr,
            )

    if big:
        # Over the appliance's default 512 MB ceiling. Sparse, so it costs no
        # real disk — the app only stats it and never reads the bytes, because
        # selection is metadata only until Process is pressed (FR-S4).
        path = out / "oversized.pdf"
        with open(path, "wb") as f:
            f.write(b"%PDF-1.7\n")
            f.truncate(600 * 1024 * 1024)
        if os.name == "nt":
            os.system(f'fsutil sparse setflag "{path}" >nul 2>&1')
        made.append(("oversized.pdf", "600 MB, over the appliance's limit. Must be blocked."))


# ==========================================================================

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument(
        "--out",
        default=str(Path(__file__).resolve().parent.parent / "testdata"),
        help="where to write the corpus (default: <repo>\\testdata)",
    )
    parser.add_argument(
        "--big",
        action="store_true",
        help="also create the 600 MB over-the-limit file (sparse, costs no real disk)",
    )
    args = parser.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    made: list[tuple[str, str]] = []
    try:
        make_pdfs(out, made)
        make_office(out, made)
        make_text_formats(out, made)
        make_images(out, made)
        make_rejects(out, made, args.big)
    except ImportError as e:
        print(f"Missing a library: {e}", file=sys.stderr)
        print(
            "Install them into the Docling environment:\n"
            "  C:\\kuloko-spike\\venv\\Scripts\\python -m pip install "
            "reportlab pillow python-docx python-pptx openpyxl",
            file=sys.stderr,
        )
        return 1

    width = max(len(name) for name, _ in made)
    print(f"\n{len(made)} entries written to {out}\n")
    for name, note in made:
        print(f"  {name.ljust(width)}  {note}")
    print(
        f"\nEvery file contains the string {MARKER} wherever the format allows,\n"
        "so any file on disk can be tested directly for document content that\n"
        "escaped:\n\n"
        "  Get-ChildItem $env:LOCALAPPDATA\\Kuloko -Recurse -File |\n"
        f"    Where-Object {{ Select-String -Path $_.FullName -Pattern {MARKER} -Quiet }}\n"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
