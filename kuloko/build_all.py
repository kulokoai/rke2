import sys
sys.path.insert(0, '/root/.local/lib/python3.12/site-packages')
from pptx import Presentation
from pptx.util import Pt, Inches

prs = Presentation()
BLANK = 6

def make(title, body_lines):
    slide = prs.slides.add_slide(prs.slide_layouts[BLANK])
    
    # Add dense title (uppercase, bold)
    if title:
        tb = slide.shapes.title or slide.placeholders[10]
        p = tb.text_frame.paragraphs[0]
        r = p.add_run(title.upper())
        r.font.size = Pt(48); r.font.bold = True; r.font.color.rgb=None
   
    # Add paragraph(s) of actual content
    if body_lines:
        for idx, line in enumerate(body_lines):
            para = slide.placeholders[0].text_frame.add_paragraph()
            rb = para.add_run(line)
            if title and not idx > 1: rb.font.size=Pt(26); 