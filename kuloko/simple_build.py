from pptx import Presentation

prs = Presentation()

# Slide 1: Title
s1 = prs.slides.add_slide(prs.slide_layouts[6])
t1 = s1.shapes.title
t1.text = "Kuloko\nSovereign On-Premise Police Box RAG Appliance."

# Slide 2: Problem
s2 = prs.slides.add_slide(prs.slide_layouts[1])
s2.shapes.title.text = "Problem: Law Enforcement AI Isn't Localized"
tb_body = s2.placeholders[0]
tb_body.text = "Law enforcement AIs operate on centralized cloud models, not local. This pulls org policy docs out to the model and breaks sovereignty requirements."

# Slide 3: Solution
s3 = prs.slides.add_slide(prs.slide_layouts[1])
s3.shapes.title.text = "Solution: Sovereign RAG Appliance"
tb_body2 = s3.placeholders[0]
tb_body2.text = "Bring your own hardware box. We ship RAG appliances inside your boxes."

# Slide 4: Audience
s4 = prs.slides.add_slide(prs.slide_layouts[1])
s4.shapes.title.text = "Target Audience"
placeholder_4_body = s4.placeholders[0]
placeholder_4_body.text = "Built for public agencies, especially law enforcement police boxes."

# Slide 5: License
s5 = prs.slides.add_slide(prs.slide_layouts[1])
s5.shapes.title.text = "Open Source"
license_body = s5.placeholders[0]
license_body.text = "AGPL — you own the codebase and dataforever."

prs.save("/mnt/c/sync/kuloko/KULOKO.pptx")
print("done")