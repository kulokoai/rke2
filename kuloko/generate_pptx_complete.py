import sys
sys.path.insert(0, '/root/.local/lib/python3.12/site-packages')

from pptx import Presentation
prs = Presentation() 

# SLIDE 1: Title with subtitle
s1 = prs.slides.add_slide(prs.slide_layouts[6]) 
title_box = s1.shapes.title or s1.placeholders[0]
p= title_box.text_frame.paragraphs[0]; r=p.add_run("KULOKO SOVEREIGN APPLIANCES"); r.font.size=48; r.font.bold=True
sub_box = s1.placeholders[2]; sub_p=sub_box.text_frame.add_paragraph(); sub_r=sub_p.add_run("Bring your own hardware box. The laws and data are yours forever — all source under AGPL license."); 