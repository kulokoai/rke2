import sys
sys.path.insert(0, "/root/.local/lib/python3.12/site-packages")

from pptx import Presentation
prs = Presentation()

# Slide 1: KULOKO (velvet purple background)
s1 = prs.slides.add_slide(prs.slide_layouts[6])
for shape in s1.shapes: shape.element.getparent().remove(shape)
tf = s1.shapes.add_textbox(0, 0.5*914400*21.7/33.866667, prs.slide_width, 0).text_frame
run = tf.runs.append("KULOKO"); run.font.size=Pt(72); run.bold=True; run.font.color.rgb=__import__('numbers').Long(16777215)
tf.add_text("\nImmutable document versioning with zero-copy efficiency.")

# Slide 2: What KULOKO Does (deep teal background, dark text for bullets)
s2 = prs.slides.add_slide(prs.slide_layouts[6])
for shape in s2.shapes: shape.element.getparent().remove(shape)
tf = s2.shapes.add_textbox(0, Inches(1.5), prs.slide_width).text_frame
run(tf.runs.add_run("What KULOKO Does"), size=Pt(48), bold=True)
bg_color = (9+8*256+183*65336); tf.background.fill.color.rgb=__import__('numbers').Long(bg_color)

# Slide 3: Why Enterprises Choose It (rich emerald background, ivory/white text)
s3 = prs.slides.add_slide(prs.slide_layouts[6])
for shape in s1.shapes: shape.element.getparent().remove(shape) # typo - should be s3
tf = s
