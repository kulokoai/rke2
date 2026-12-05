from pptx import Presentation
from pptx.util import Inches, Pt
NAVY = (10, 34, 68)
SLATE = (34, 51, 76)
GOLD  = (218, 165, 32)
WHITE = (245, 247, 250)
LIGHTGRAY = (220, 225, 235)
prs = Presentation()

def bg(slide, color):
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = color

def title_line(slide, text):
    txBox = slide.shapes.add_textbox(Inches(0.7), Inches(0.6), Inches(8.5), Inches(1.2))
    tf = txBox.text_frame
    tf.clear()
    p = tf.paragraphs[0]
    run = p.add_run(text)
    run.font.name = "DejaVu Sans"
    run.font.size = Pt(34)
    run.font.color.rgb = GOLD

def body_line(slide, items):
    txBox = slide.shapes.add_textbox(Inches(0.7), Inches(2.2), Inches(8.5), Inches(4.5))
    tf = txBox.text_frame
    tf.clear()
    for i, item in enumerate(items):
        if i > 0:
            p = tf.add_paragraph()
        else:
            p = tf.paragraphs[0]
        run = p.add_run(f"• {item}")
        run.font.name = "DejaVu Sans"
        run.font.size = Pt(18)
        run.font.color.rgb = WHITE
        p.space_after = Pt(6)

def footer_line(slide, text):
    txBox = slide.shapes.add_textbox(Inches(0.7), Inches(7.4), Inches(8.5), Inches(0.3))
    tf = txBox.text_frame
    tf.clear()
    run = tf.paragraphs[0].add_run(text)
    run.font.name = "DejaVu Sans"
    run.font.size = Pt(12)
    run.font.color.rgb = LIGHTGRAY

# Slide 1 — Title slide on navy
slide = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide, NAVY)
txBox = slide.shapes.add_textbox(Inches(1.2), Inches(2.6), Inches(7.6), Inches(1.8))
tf = txBox.text_frame; tf.clear()
p = tf.paragraphs[0]; run = p.add_run("Kuloko for Law Enforcement")
run.font.name = "DejaVu Sans"
run.font.size = Pt(42)
run.bold = True
run.font.color.rgb = GOLD
subbox = slide.shapes.add_textbox(Inches(1.2), Inches(4.6), Inches(7.6), Inches(0.8))
stf = subbox.text_frame; stf.clear()
spr = stf.paragraphs[0]; sr = spr.add_run("Local, sovereign appliances for critical operations.")
sr.font.name = "DejaVu Sans"
sr.font.size = Pt(20)
sr.font.color.rgb = WHITE

footer_line(slide, "© Kuloko — The most secure thing you'll own.")

# Slide 2 — Problem on slate background
slide2 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide2, SLATE)
title_line(slide2, "The Problem Today")
body_line(slide2, [
    "Evidence scattered across public clouds and vendor lock-in",
    "Privacy at risk; jurisdictions lack data sovereignty",
    "Slow operations when connectivity drops or services throttle"
])
footer_line(slide2, "Fragmented control → fragmented defense.")

# Slide 3 — Solution on navy background
slide3 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide3, NAVY)
title_line(slide3, "The Solution")
body_line(
    slide3, [
        r"A hardened appliance that runs entirely in your facility via the \texttt{KULOKO} stack",
        "Your evidence stays on-device; zero mandatory telemetry leaves",
        "Plug-and-play setup in minutes — no sysadmin required"
    ]
)
footer_line(slide3, "One box. One workflow. Total sovereignty.")

# Slide 4 — Workflow demo slate
slide4 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide4, SLATE)
title_line(slide4, "Workflow Demo")
steps = [
    r"Connect appliance power + Ethernet; log into the \texttt{KULOKO} desktop from a nearby terminal",
    "Ingest raw evidence (video/Audio/META files)",
    "Run analytics: indexing, OCR, entity extraction all locally",
    "Export chain-of-custody JSON with cryptographic hashes"
]
txBox = slide4.shapes.add_textbox(Inches(0.7), Inches(2.2), Inches(8.5), Inches(4.5))
tf = txBox.text_frame; tf.clear()
for idx, step in enumerate(steps):
    if idx > 0: p = tf.add_paragraph()
    else: p = tf.paragraphs[0]
    num_run = p.add_run(f"{idx+1}. ")
    num_run.font.name = "DejaVu Sans"; num_run.font.size = Pt(18); num_run.font.color.rgb = GOLD; num_run.bold = True
    step_run = p.add_run(step)
    step_run.font.name = "DejaVu Sans"; step_run.font.size = Pt(17); step_run.font.color.rgb = WHITE
footer_line(slide4, "Every operation recorded with timestamped audit logs.")

# Slide 5 — Benefits navy
slide5 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide5, NAVY)
title_line(slide5, "Benefits for Law Agencies")
body_line(
    slide5, [
        "Total data residency within your jurisdiction",
        r"Auditable chain-of-custody via \texttt{KULOKO} audit logs",
        "No subscription fees or mandatory cloud sync after initial setup"
    ]
)
footer_line(slide5, "Modern forensic workflow without the vendor tax.")

# Slide 6 — Licensing/Contact slate
slide6 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide6, SLATE)
title_line(slide6, "Ownership & Support")
body_line(
    slide6, [
        r"All core components are AGPL-licensed (e.g. \texttt{xanadu}, KULOKO itself)",
        "Your box remains fully capable even if Kuloko support lapses",
        "Contact for procurement: sales@kuloko.app — demo units available"
    ]
)
footer_line(slide6, "Ask questions anytime at support@kuloko.app")

prs.save("/mnt/c/sync/kuloko/COLORTD-KULOKO.pptx")
