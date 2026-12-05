import sys
sys.path.insert(0, '/root/.local/lib/python3.12/site-packages')

from pptx import Presentation

prs = Presentation()

s1 = prs.slides.add_slide(prs.slide_layouts[6])  # blank slide layout index 6
title_box = s1.shapes.title or s1.placeholders[0]
p1=title_box.text_frame.paragraphs[0]; r1=p1.add_run("KULOKO SOVEREIGN APPLIANCES"); r1.font.size=48; r1.font.bold=True
sub_p=s1.placeholders[2].text_frame.add_paragraph(); sub_r=sub_p.add_run("Bring your own hardware box. The law and data are yours forever — all source under AGPL license."); 
sub_r.font.color.rgb=prs.colors.dark_gray

def add_slide(prs, title_text):
    s=prs.slides.add_slide(prs.slide_layouts[1])  # Title & Content layout index 1
    s.shapes.title.text_frame.paragraphs[0].text=title_text
    return s

import string

# SLIDE 2: Problem
s2=add_slide(prs,"The Digital Evidence Crisis (in one slide)")
p=p.add_paragraph(9) 
p.add_run("Law firms need secure, local document storage").font.size=14
p.add_run("\nTheir data needs to be encrypted at rest. Current state: Cloud services leak and sell metadata.").font.size=14

# SLIDE 3: Solution
s3=add_slide(prs,"Local, Encrypted Hardware Appliance Boxes")
p=p.add_paragraph(9) 
p.add_run("Kuloko provides physical appliance boxes with embedded GPU + SSD storage").font.size=14

content="Bring your own box, place it next to the building or in a closet, connect power. No internet needed."
for word in content.split(". "):
    p.add_run(9)
p.add_run(word).font.size=14
