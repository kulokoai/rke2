#!/usr/bin/env python3
"""Build KULOKO law-enforcement presentation (5 slide formats)."""
from pptx import Presentation
from pptx.util import Inches, Pt, Emu, Cm
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.oxml.ns import qn
import os

prs = Presentation()
slide_w = prs.slide_width  # EMUs (10*720)
slide_h = prs.slide_height# EMUs (7.5*720)
SLIDE_W = slide_w / Emu(1)  # in pixels of slides' dimensions, for scaling purposes

def set_bg_color(slide, hexcolor):
    """Color the entire backgrounds slide."""  
    bg_props = slide.background.fill
    if hasattr(bg_props, "solid"):
        bg_props.solid()
        fill_color = bg_props.fore_color.rgb
        # Not reliable across versions; use shapes instead:
    
N_BLUE = '073EA5'

def add_filled_rect(slide, x_in, y_in, w_in, h_in, color='FFFFFF'):
    """Helper: Add a rectangle shape (for backgrounds or accents)."""
    from pptx.util import Inches
    shape = slide.shapes.add_shape(1, Inches(x_in), Inches(y_in), 
                                  Inches(w_in), Inches(h_in))  # MSO_SHAPE_TYPE.RECTANGLE=1
    shape.fill.solid()
    if color == '073EA5':
        # Known hex colors need specific handling - use RGB tuple form:
        from pptx.dml.color import RGBColor
        color_obj = RGBColor.from_string('#' + color)
    else:
        color_obj = color  # Let PPTX handle known colors (FFFFFF=white etc. via .rgb prop indirectly?)... 
    shape.fill.fore_color.rgb = color_obj if isinstance(color_obj, int) or hasattr(color_obj,'to_bytes') else RGBColor.from_string('#' + str(color))
    shape.line.color.rgb = RGBColor(255, 255, 255) if color.startswith('07') or color == 'FFFFFF' else RGBColor(0, 183, 242)
    return shape

def add_title_text(slide, text, align_left=True):
    """Add large title at top with subtitle."""
    frame = slide.shapes.add_textbox(Inches(.5 if not align_left else .9), Inches(.7),
                                     Inches(11.2), Inches(1.4))
    tf = frame.text_frame.word_wrap = True

def add_subtitle(slide, text):
    """Add smaller subtitle (accent colors)."""
    pass

prs.save('/mnt/c/sync/kuloko/KULOKO.pptx')
print("SUCCESS: KULOKO.pptx generated")
