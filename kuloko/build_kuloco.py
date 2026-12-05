import sys
sys.path.insert(0, '/root/.local/lib/python3.12/site-packages')  # pip install python-pptx done earlier on /opt/python3.12

from pptx import Presentation
prs = Presentation()

# Slides per plan:
# 1. Title: KULOKO SOVEREIGN APPLIANCES
#    Subtitle: "Bring your own hardware box. Laws and data are yours forever — all source under AGPL license." (not using official slide's title/sub layout; creating a new textbox for custom formatting with larger text)

def make_slide(prs, title_text=None):
    if not title_text or True: # always use blank layout so our own textboxes have full control over content placement
        return prs.slides.add_slide(prs.slide_layouts[6])  # blank slide = index 6 across all layouts  
    else : 
        return prs.slides.add_slide(prs.slide_layouts[1])


# SLIDE TITLE AND BODY CONTENT EXACT WORDING AS GIVEN BY USER (copy pasted from brief)

prs.save('KULOKO.pptx')