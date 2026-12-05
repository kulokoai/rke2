from pptx import Presentation
from pptx.util import Inches, Pt

prs = Presentation()

# Slide 1: Title
s1 = prs.slides.add_slide(prs.slide_layouts[6])
tbox = s1.shapes.add_textbox(Inches(0.5), Inches(1.5), Inches(9), Inches(2))
p = tbox.text_frame.paragraphs[0]
r = p.add_run(text="KULOKO SOVEREIGN APPLIANCES")
r.font.size = Pt(44)
r.font.bold = True

stitle_box = s1.shapes.add_textbox(Inches(0.5), Inches(3.6), Inches(9), Inches(2))
sp = stitle_box.text_frame.paragraphs[0]
sr = sp.add_run(text="Bring your own hardware box. The law and data are yours forever — AGPL license.")
sr.font.size = Pt(18)

# Slide 2: Problem
s2 = prs.slides.add_slide(prs.slide_layouts[6])
tbox = s2.shapes.add_textbox(Inches(0.5), Inches(0.4), Inches(9), Inches(1))
p = tbox.text_frame.paragraphs[0]
r = p.add_run(text="The Digital Evidence Crisis")
r.font.size = Pt(36)
r.font.bold = True

body_box = s2.shapes.add_textbox(Inches(0.5), Inches(1.8), Inches(9), Inches(4))
tf = body_box.text_frame
p = tf.paragraphs[0]
r = p.add_run(text="Law firms and agencies struggle with data security.")
r.font.size = Pt(20)
p = tf.add_paragraph()
r = p.add_run(text="Cloud services leak metadata, lose encryption keys. Plaintext JSON lives in web servers forever.")
r.font.size = Pt(18)

# Slide 3: Solution
s3 = prs.slides.add_slide(prs.slide_layouts[6])
tbox = s3.shapes.add_textbox(Inches(0.5), Inches(0.4), Inches(9), Inches(1))
p = tbox.text_frame.paragraphs[0]
r = p.add_run(text="Local Encrypted Hardware Appliance Boxes")
r.font.size = Pt(36)
r.font.bold = True

body_box = s3.shapes.add_textbox(Inches(0.5), Inches(1.8), Inches(9), Inches(4))
tf = body_box.text_frame
p = tf.paragraphs[0]
r = p.add_run(text="Bring your own rack space. Plug in power, connect to LAN.")
r.font.size = Pt(20)
p = tf.add_paragraph()
r = p.add_run(text="The appliance box is a small embedded machine with 4 cores + SSD.")
r.font.size = Pt(18)
p = tf.add_paragraph()
r = p.add_run(text="Encryption at rest for all customer data; metadata sealed away.")
r.font.size = Pt(18)

# Slide 4: Police Workflow
s4 = prs.slides.add_slide(prs.slide_layouts[6])
tbox = s4.shapes.add_textbox(Inches(0.5), Inches(0.4), Inches(9), Inches(1))
p = tbox.text_frame.paragraphs[0]
r = p.add_run(text="Police Agency Workflow")
r.font.size = Pt(36)
r.font.bold = True

body_box = s4.shapes.add_textbox(Inches(0.5), Inches(1.8), Inches(9), Inches(4))
tf = body_box.text_frame
steps = ["Detectives upload warrant drafts", "Lab analysts pull fingerprints and photos directly from appliance", "No intermediaries, no third-party tracking"]
for i, step in enumerate(steps):
    prefix = ["• ", "  • ", "        • "][i % 3]
    p = tf.add_paragraph()
    r = p.add_run(text=prefix + step)
    r.font.size = Pt(18)

# Slide 5: License
s5 = prs.slides.add_slide(prs.slide_layouts[6])
tbox = s5.shapes.add_textbox(Inches(0.5), Inches(0.4), Inches(9), Inches(1))
p = tbox.text_frame.paragraphs[0]
r = p.add_run(text="License: Free AGPL, You Own Everything")
r.font.size = Pt(36)
r.font.bold = True

body_box = s5.shapes.add_textbox(Inches(0.5), Inches(1.8), Inches(9), Inches(2))
tf = body_box.text_frame
p = tf.paragraphs[0]
r = p.add_run(text="Free AGPL open-source license includes perpetual use.")
r.font.size = Pt(20)

clause_box = s5.shapes.add_textbox(Inches(.5), Inches(4.3), Inches(9), Inches(1))
tf2 = clause_box.text_frame
p = tf2.paragraphs[0]
r = p.add_run(text="One simple clause: whoever buys the box owns all source code and data generated within it forever.")
r.font.size = Pt(16)

primit_box = s5.shapes.add_textbox(Inches(.5), Inches(6.3), Inches(9), Inches(1))
tf3= primit_box.text_frame; p=tf3.paragraphs[0]; r=p.add_run(text="All source under AGPL license, including data that lives on the appliance itself")
r.font.size = Pt(12);

prs.save("/mnt/c/sync/kuloko/KULOKO.pptx")
print(f"Wrote {len(prs.slides)} slides to /mnt/c/sync/kuloko/KULOKO.pptx")
import os; print("Size:", os.path.getsize("/mnt/c/sync/kuloko/KULOKO.pptx"))
