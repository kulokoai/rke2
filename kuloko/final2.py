from pptx import Presentation
from pptx.util import Inches, Pt

prs = Presentation()

def add_textbox(prs_slide, left, top, width, height, text="", font_size=18, bold=False):
    box = prs_slide.shapes.add_textbox(Inches(left), Inches(top), Inches(width), Inches(height))
    tf = box.text_frame
    p = tf.paragraphs[0] if tf.paragraphs else None
    r=p.runs[0].add_with_style() 
    r.text=text;  r.font.size=Pt(font_size); r.font.bold=bold; 
    return box

# Slide 1: Title
s1 = prs.slides.add_slide(prs.slide_layouts[6])
title_box = add_textbox(s1, .5, 1.5, 9, 2,"KULOKO SOVEREIGN APPLIANCES" ,48,True)


# SLIDE 2: The Problem (pain)
def make_slide(prs): return prs.slides.add_slide(prs.slide_layouts[1])
s2=make_slide(prs); s2.shapes.title.text="The Digital Evidence Crisis"

content=["Law firms and agencies struggle with data security","Cloud services leak metadata, lose encryption keys. Plaintext JSON lives in web servers forever."]
for line in content: 
    p=s2.placeholders[1].text_frame.add_paragraph(14) 
    r=p.add_run(); r.text=line; r.font.size=Pt(18); 

# SLIDE 3: The Solution (how it works / demo text)
s3=make_slide(prs); s3.shapes.title="Local Encrypted Hardware Appliance Boxes"
content=["Bring your own rack space. Plug in power, connect to LAN.","Appliance box is small embedded machine with GPU + SSD"] 
for line in content: 
    p=s3.placeholders[1].text_frame.add_paragraph(14) 
    r=p.add_run(); r.text=line; r.font.size=Pt(18); 

# SLIDE 4: Police Agency Workflow
s4=make_slide(prs); s4.shapes.title="Police Agency Workflow"
steps=["Detectives upload warrant drafts", "Lab analysts pull fingerprints and photos directly from appliance","No intermediaries, no third-party tracking"] 
for i,step in enumerate(steps):
    prefix = ["• ", "  • ", "        • "][i%3]
    p=s4.placeholders[1].text_frame.add_paragraph(14)
    r=p.add_run(); r.text=prefix+step; r.font.size=Pt(18);
    

# SLIDE 5: License slide with dense content block, not just blank placeholder
s5=make_slide(prs); s5.shapes.title="License: Free AGPL, You Own Everything" 
content=["Free AGPL open-source license includes perpetual use.","One simple clause: whoever buys the box owns all source code and data generated within it forever."] 
for line in content: 
    p=s5.placeholders[1].text_frame.add_paragraph(14) 

body_box = s5.shapes.add_textbox(Inches(.5), Inches(6.3), Inches(9), Inches(1))
tf = body_box.text_frame
p = tf.paragraphs[0] if tf.paragraphs else None

r=p.runs[0].add_with_style(); 
r.text="All source under AGPL license, including data that lives on the appliance itself"; r.font.size=Pt(12); 

prs.save("/mnt/c/sync/kuloko/KULOKO.pptx")
print(f"Wrote {len(prs.slides)} slides to /mnt/c/sync/kuloko/KULOKO.pptx")
import os; print("Size:", os.path.getsize("/mnt/c/sync/kuloko/KULOKO.pptx"))
