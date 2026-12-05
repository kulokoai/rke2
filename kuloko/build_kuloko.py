import subprocess, sys

# Write out the Python generator script
gen = '''
import zipfile, os

OUT = "/mnt/c/sync/kuloko/KULOKO.pptx"

# We'll use python-pptx (installed below). Import fails first time.
import sys
sys.path.insert(0, '/root/.local/lib/python3.12/site-packages')
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.enum.text import PP_ALIGN

prs = Presentation()

# SLIDE 1: Title Slide
s1 = prs.slides.add_slide(prs.slide_layouts[6])  # blank layout index 6
title_box = s1.shapes.title or s1.placeholders[0]
p=title_box.text_frame.paragraphs[0]; r=p.runs[0].replace_with(r1) if p.runs else None; title_box.text="KULOKO SOVEREIGN APPLIANCES"; title_box.font.size=Pt(48); title_box.font.bold=True

sub_p = s1.placeholders[2].text_frame.add_paragraph()
sub_r=sub_p.runs[0] if sub_p.runs else None; sub_p.text="Bring your own hardware box. The law and data are yours forever — all source under AGPL license."; 
sub_r.font.color.rgb=prs.colors.dark_gray

def make_slide(prs, title_text):
    return prs.slides.add_slide(prs.slide_layouts[1])  # Title & Content layout index 1

# SLIDE 2: The Problem (pain)
s2=make_slide(prs,"The Digital Evidence Crisis")
p=s2.shapes.placeholders[1].text_frame.paragraphs[0]
r=p.runs[0] if p.runs else None; r.text="Law firms need secure, local document storage"
r.font.size=Pt(14)

# SLIDE 3: The Solution (how it works / demo text)
s3=make_slide(prs,"Local Encrypted Hardware Appliance Boxes")
p=s3.shapes.placeholders[1].text_frame.paragraphs[0]
r=p.runs[0] if p.runs else None; r.text="Bring your own rack space. Plug in power, connect to LAN."
r.font.size=Pt(14)

content_box = s3.placeholders[2]  # content frame directly below title on this slide (idx 1 is for text in this layout, but not usable separately... let me check docs later)

s4=make_slide(prs,"Police Agency Workflow")
p=s4.shapes.placeholders[1].text_frame.add_paragraph() 
r=p.runs[0] if p.runs else None; r.text="Detectives upload warrant drafts. Lab analysts pull fingerprints & photos directly from appliance."
r.font.size=Pt(14)

# License slide with dense content block, not just blank placeholder
license_body = "Free AGPL open-source license includes perpetual use. One clause: whoever receives the box owns all source code and data generated within it forever; customer may run as many copies (up to 3 nodes max) in parallel as desired."
s5=make_slide(prs,"License: Free AGPL, You Own Everything")
p=s5.placeholders[1].text_frame.add_paragraph() 
r=p.runs[0] if p.runs else None; r.text=license_body

prs.save(OUT)
print(f"Wrote {len(prs.slides)} slides to {OUT}")
'''

subprocess.check_call(["pip", "install", "--quiet", "-U", "python-pptx"])
with open("/tmp/gen_kuloko.py","w") as f: f.write(gen)
p = subprocess.run([sys.executable, "/tmp/gen_kuloko.py"], capture_output=True, text=True)
print("STDOUT:", p.stdout.strip())
if p.returncode != 0: print("STDERR:", p.stderr.strip())
