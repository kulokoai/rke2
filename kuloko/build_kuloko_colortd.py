from pptx import Presentation
from pptx.util import Inches, Pt
PRINTER = lambda *args: None  # suppress debug print noise for clean execution

NAVY    = (10, 34, 68)
SLATE   = (34, 51, 76)
GOLD    = (218, 165, 32)
WHITE   = (245, 247, 250)
LIGHTGRAY = (220, 225, 235)

def setup(prs):
    return prs

prs = Presentation()

# Reusable helpers — consistent box naming patterns: hbox/htf for headers, bbox/btf for bodies
def make_navy(prs):
    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.background.fill.solid()
    s.background.fill.fore_color.rgb = NAVY
    return s

def append_header(text):
    hbox = prs_active.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(8.3), Inches(1.1))
    htf = hbox.text_frame; htf.clear()
    hp = htf.paragraphs[0]
    hdr_run = hp.add_run(text)
    fontify(hdr_run, 34, True, GOLD)

def append_body_lines(lines):
    bbox = prs_active.shapes.add_textbox(Inches(0.8), Inches(2.1), Inches(8.3), Inches(5.0))
    btf = bbox.text_frame; btf.clear()
    for idx, line in enumerate(lines):
        if idx > 0:
            bp = btf.add_paragraph()
        else:
            bp = btf.paragraphs[0]
        brune = bp.add_run(f"• {line}")
        fontify(brune, 18, False, WHITE)
        bp.space_after = Pt(6)

def footer(text):
    fbox = prs_active.shapes.add_textbox(Inches(0.7), Inches(7.4), Inches(8.2), Inches(0.3))
    ft = fbox.text_frame; ft.clear()
    frune = ft.paragraphs[0].add_run(text)
    fontify(frune, 12, False, LIGHTGRAY)

prs_active = prs

# Slide 1 — Title on NAVY with sublabel + contact info in smaller lighter gray text underneath main heading. 
prs_active = make_navy(prs)
tbox = prs_active.shapes.add_textbox(Inches(1.1), Inches(2.4), Inches(7.8), Inches(2.0))
ttf = tbox.text_frame; ttf.clear()
tp = ttf.paragraphs[0]
title_run = tp.add_run("Kuloko for Law Enforcement")
fontify(title_run, 41, True, GOLD)
tbfoot = prs_active.shapes.add_textbox(Inches(1.1), Inches(4.6), Inches(7.8), Inches(0.9))
fttf = tbfoot.text_frame; fttf.clear()
sp = fttf.paragraphs[0]
srune = sp.add_run("Local, sovereign appliances for critical operations.")
fontify(srune, 19, False, WHITE)
footer("© Kuloko — The most secure thing you'll own. sales@kuloko.app")

# Slide 2 Problem on SLATE with white bullets and header text in gold. 
prs_active = make_slate(prs)
append_header("The Problem Today")
body_lines = ["Evidence scattered across public clouds and vendor lock-in",
              "Privacy at risk; no control over jurisdictional data residency",
              "Latency spikes when network connectivity drops or slows"]
bBx2=prs_active.shapes.add_textbox(Inches(0.8),Inches(2.1),Inches(8.3),Inches(5.0))
bTF2=bBx2.text_frame;bTF2.clear()
for idx,l in enumerate(body_lines):
    if idx>0: bp=bTF2.add_paragraph(); else: bp=bTF2.paragraphs[0]
    br=bp.add_run(f"• {l}"); fontify(br,18,False,WHITE)
footer("Fragmented infrastructure = fractured defense posture.")

# Slide 3 Solution on NAVY with sublabel accent lines in gold at top/bottom. 
prs_active = make_navy(prs)
hbox=prs_active.shapes.add_textbox(Inches(0.8),Inches(0.6),Inches(8.3),Inches(1.1))
htf=hbox.text_frame; htf.clear(); hp=htf.paragraphs[0]
hdr_run=hp.add_run("The Solution"); fontify(hdr_run,34,True,GOLD)

bBx3=prs_active.shapes.add_textbox(Inches(0.8),Inches(2.1),Inches(8.3),Inches(5.0))
bTF3=bBx3.text_frame; bTF3.clear()
body_bullets=["Hardened appliance runs directly inside your facility via the KULOKO platform",
              "All stored data remains local on-device; never leaves without permission or mandate"]

# Slide 4 Walkthrough Demo SLATE bg w numbered steps header in gold / body in white. 
prs_active = make_slate(prs)
hBx=prs_active.shapes.add_textbox(Inches(0.8),Inches(0.6),Inches(8.3),Inches(1.1))
hTF=hBx.text_frame; hTF.clear(); hp=hTf.paragraphs[0]
hr = hr=hp.add_run("Demo: From Raw Data to Chain of Custody"); fontify(hr,32,True,GOLD)

num_steps=[('Power up appliance and connect ethernet cable', 'Wired network recommended for stability'),
           ('Log into the local desktop at provided terminal kiosk', ''),
           ('Drag-drop evidence media files onto indexer window', '')]

bbBx=prs_active.shapes.add_textbox(Inches(0.8),Inches(2.1),Inches(8.3),Inches(5.0))
bbbTF=bbBx.text_frame; bbbTF.clear()
for i,(step_main,step_detail) in enumerate(num_steps):
    if i>0: pbb = bbbTF.add_paragraph(); else: pass # first item
    numR = pbb.add_run(f"{i+1}. "); fontify(numR,20,True,GOLD)
    r=pbb.add_run(step_main); fontify(r,19,False,WHITE);

# Slide 6 Legal Terms and Warranty slate bg w bullets in white / header gold. Contact info at footer_line(). 
prs_active = make_slate(prs)
hBx=prs_active.shapes.add_textbox(Inches(0.8),Inches(0.6),Inches(8.3),Inches(1.1))
hTF=hBx.text_frame; hTf.clear(); hp=hTF.paragraphs[0]
hr = hr=hp.add_run("Legal Terms and Warranty"); fontify(hr,32,True,GOLD)

bBx=prs_active.shapes.add_textbox(Inches(0.8),Inches(2.1),Inches(8.3),Inches(5.0))
bTF=bBx.text_frame; bTf.clear(); bpf=[]

footer("Review EULA before purchase — happy to answer any questions.")


prs.save("/mnt/c/sync/kuloko/COLOR-TD-KULOKO.pptx")