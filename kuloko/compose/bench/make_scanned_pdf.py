# Render text pages to images (no text layer) -> forces real OCR in Docling.
from PIL import Image, ImageDraw, ImageFont
import img2pdf, os, textwrap

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf"
BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf"
PAGES = int(os.environ.get("PAGES", "6"))
OUT = os.environ.get("OUT", "/work/scanned.pdf")

# Representative technical content with a fact we can later query via RAG.
PARAS = [
 "Kuloko Field Maintenance Manual. Section 4: Coolant System.",
 "The primary coolant pump model KX-4000 operates at a nominal pressure of 3.2 bar. "
 "Under sustained load the relief valve opens at 4.1 bar to protect the heat exchanger.",
 "Routine inspection interval is every 250 operating hours. Replace the inlet filter "
 "cartridge part number CF-118 whenever the differential pressure exceeds 0.6 bar.",
 "The thermostatic mixing valve maintains the loop temperature at 72 degrees Celsius. "
 "If the outlet temperature drifts above 78 degrees the controller raises alarm code E-204.",
 "Torque the pump flange bolts to 45 newton metres in a star pattern. Do not exceed "
 "50 newton metres or the gasket seat may deform and leak under thermal cycling.",
 "Annual service requires flushing the loop with deionised water and refilling with a "
 "thirty percent glycol mixture. Record the fill volume on the maintenance log sheet.",
]
imgs = []
for p in range(PAGES):
    img = Image.new("RGB", (1240, 1754), "white")  # ~150 DPI A4
    d = ImageDraw.Draw(img)
    title = ImageFont.truetype(BOLD, 38)
    body  = ImageFont.truetype(FONT, 30)
    y = 90
    d.text((90, y), f"KULOKO MANUAL — scanned page {p+1} of {PAGES}", font=title, fill="black"); y += 80
    # Add slight grey background lines to look scanned and stress OCR a bit.
    for para in PARAS:
        for line in textwrap.wrap(para, width=58):
            d.text((90, y), line, font=body, fill=(15,15,15)); y += 46
        y += 22
        if y > 1600: break
    # faint scan noise / skew-ish baseline
    for x in range(0, 1240, 7):
        d.point((x, (x*13) % 1754), fill=(230,230,230))
    imgs.append(img)

tmp = []
for i, im in enumerate(imgs):
    fp = f"/work/p{i}.png"; im.save(fp, "PNG"); tmp.append(fp)
with open(OUT, "wb") as f:
    f.write(img2pdf.convert(tmp))
print("wrote", OUT, os.path.getsize(OUT), "bytes,", PAGES, "pages")
