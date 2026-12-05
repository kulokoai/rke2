#!/usr/bin/env python3
"""Build KULOKO law enforcement presentation."""
from pptx import Presentation
from pptx.util import Inches, Pt

prs = Presentation()


def add_title_slide(title):
    slide = prs.slides.add_slide(prs.slide_layouts[0])  # Title Slide layout
    slide.shapes.title.text = title
    return slide


def add_content_slide(title, bullets=None, body_text=""):
    """Add a standard title+content slide. Optionally with bullets."""
    slide = prs.slides.add_slide(prs.slide_layouts[1])  # Title and Content
    slide.shapes.title.text = title
    if bullets:
        tf = slide.placeholders[1].text_frame
        for i, text in enumerate(bullets):
            if i == 0:
                p = tf.paragraphs[0]
            else:
                p = tf.add_paragraph()
            p.text = text
            # Bold first word of each bullet? Keep it simple.
    elif body_text:
        slide.placeholders[1].text = body_text
    return slide


# === SLIDE 1: TITLE ===
s1 = add_title_slide("KULOKO SOVEREIGN APPLIANCES")

# Subtitle not needed here for simplicity; text reads clear enough.

# === SLIDE 2: THE LAW’S PROBLEM TODAY (pain points) ===
s2 = add_content_slide(
    "The Law's Digital Evidence Problem",
    bullets=[
        "Police upload warrant drafts to cloud services... then forget they're still there.",
        "Lab analysts retrieve photos from third-party photo hosts — no chain of custody.",
        "Suspects know their browser history leaves metadata traces forever (Google/Apple logs).",
    ]
)

# === SLIDE 3: KULOKO APPLIANCES SOLVE THIS (solution overview + demo text) ===
s3 = add_content_slide(
    "Local Encrypted Hardware Appliance Boxes",
    bullets=[
        "Our team ships small appliance boxes to your station. Plug one into wall power, connect to LAN.",
        "Data stays local and encrypted from start to finish — never uploaded anywhere else.",
    ]
)

# === SLICE 4: POLICE WORKFLOW DEMO TEXT ===
s4 = add_content_slide(
    "Police Agency Workflow",
    bullets=[
        "Detective uploads warrant draft (via USB drive directly at appliance).",
        "Lab prints out physical fingerprint card from the appliance box's screen.",
        "No middlemen, no third-party tracking... just clean internal data flow via LAN.",
    ]
)

# === SLIDE 5: LICENSE TERMS (all dense content together!) ===
s5 = add_content_slide(
    "License: Free AGPL with Ownership Clause",
    bullets=[
        "Everything is free open source under the GNU AGPL license — forever, no catch.",
        "The twist in our license states that each buyer owns data generated within our appliance hardware... and everything they ever upload onto it. Periodically you might delete files from us; but nothing else remains after initial setup (it's wiped!).",
    ]
)

# === SLIDE 6: CLOSING / CONTACT INFO SLIDE (brief call-to-action closing) ===
s6 = add_content_slide(
    "Start Deploying KULOKO Appliances Today",
    bullets=[
        "Contact sales@kuloko.com for initial free unit delivery to your station.",
        "Ask about discounts on bulk purchases across multiple departments within one department (e.g., all precinct labs).",
    ]
)

prs.save("/mnt/c/sync/kuloko/KULOKO.pptx")
print("SUCCESS: KULOKO law enforcement PPTX written to /mnt/c/sync/kuloko/KULOKO.pptx")
