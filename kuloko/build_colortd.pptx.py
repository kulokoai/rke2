from pptx import Presentation
from pptx.util import Inches, Pt
NAVY = (10, 34, 68)
SLATE = (34, 51, 76)
GOLD  = (218, 165, 32)
WHITE = (245, 247, 250)
LIGHTGRAY = (220, 225, 235)

prs = Presentation()

def bg(slide, color):
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = color

def header_run(paragraph, text):
    run = paragraph.add_run(text)
    run.font.name = 'DejaVu Sans'
    run.font.size = Pt(34)
    run.font.color.rgb = GOLD

def body_bullet(slide_tf, idx, text):
    if idx > 0:
        p = slide_tf.add_paragraph()
    else:
        p = slide_tf.paragraphs[0]
    run = p.add_run(f'• {text}')
    run.font.name = 'DejaVu Sans'
    run.font.size = Pt(18)
    run.font.color.rgb = WHITE
    p.space_after = Pt(6)

def footer_line(slide, text):
    txBox = slide.shapes.add_textbox(Inches(0.7), Inches(7.4), Inches(8.2), Inches(0.3))
    tf = txBox.text_frame; tf.clear()
    run = tf.paragraphs[0].add_run(text)
    run.font.name = 'DejaVu Sans'
    run.font.size = Pt(12)
    run.font.color.rgb = LIGHTGRAY

# Slide 1: Title on navy bg with gold accents
slide1 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide1, NAVY)
tBox = slide1.shapes.add_textbox(Inches(1.1), Inches(2.4), Inches(7.8), Inches(2.0))
tf = tBox.text_frame; tf.clear()
p = tf.paragraphs[0]
run = p.add_run('Kuloko for Law Enforcement')
run.font.name='DejaVu Sans'; run.font.size=Pt(41); run.bold=True; run.font.color.rgb=GOLD

subBox = slide1.shapes.add_textbox(Inches(1.1), Inches(4.6), Inches(7.8), Inches(0.9))
stf=subBox.text_frame; stf.clear()
spr=stf.paragraphs[0]; spr.runs.clear() if hasattr(spr,'runs') else None
sr=spr.add_run('Local, sovereign appliances for critical operations.')
sr.font.name='DejaVu Sans'; sr.font.size=Pt(19); sr.font.color.rgb=WHITE

footer_line(slide1, '© Kuloko — The most secure thing you\'ll own. sales@kuloko.app')

# Slide 2: Problem on slate
slide2 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide2, SLATE)

header_box = slide2.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(8.3), Inches(1.1))
hTF=header_box.text_frame; hTF.clear()
hp=hTF.paragraphs[0]; hp.runs.clear() if hasattr(hp,'runs') else None
hr = hp.add_run('The Problem Today'); hr.font.name='DejaVu Sans'; hr.bold=True; hr.font.size=Pt(34); hr.font.color.rgb=GOLD

bBx=slide2.shapes.add_textbox(Inches(0.8), Inches(2.1), Inches(8.3), Inches(5.0))
bTF=bBx.text_frame; bTF.clear()
body_bullet(bTF, 0, 'Evidence scattered across public clouds and vendor lock-in')
body_bullet(bTF, 1, 'Privacy at risk; no control over jurisdictional data residency')
body_bullet(bTF, 2, 'Latency spikes when network connectivity drops or slows')
footer_line(slide2, 'Fragmented infrastructure = fractured defense posture.')

# Slide 3: Solution on navy+slate with white/gold text and subtle underline accent
slide3 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide3, NAVY)

header_bx=slide3.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(8.3), Inches(1.1))
hTF=hBx.text_frame; hTF.clear()
hp=hTf.paragraphs[0]; hp.runs.clear() if hasattr(hp,'runs') else None
hr=hp.add_run('The Solution'); hr.font.name='DejaVu Sans'; hr.bold=True; hr.font.size=Pt(34); hr.font.color.rgb=GOLD

bBx=slide3.shapes.add_textbox(Inches(0.8), Inches(2.1), Inches(8.3), Inches(5.0))
bTF=bBx.text_frame; bTF.clear()
body_bullet(bTF, 0, 'Hardened appliance runs directly inside your facility via the KU-LOK platform')
body_bullet(bTF, 1, 'All stored data remains local on-device; never leaves without permission or mandate')
body_bullet(bTF, 2, 'Plug-and-play deployment in under half an hour by trained personnel')
footer_line(slide3, 'Single integrated box with end-to-end workflow baked in.')

# Slide 4: Walkthrough demo slate bg white text w numbered steps+header gold color coding
slide4 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide4, SLATE)

hBx=slide4.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(8.3), Inches(1.1))
hTF=hBx.text_frame; hTF.clean(); hp=hTf.paragraphs[0]; hp.runs.clear() if hasattr(hp,'runs') else None
hr=hp.add_run('Demo: From Raw Data to Chain of Custody'); hr.font.name='DejaVu Sans';
hr.bold=True; hr.font.size=Pt(32); hr.font.color.rgb=GOLD

steps=[
    'Power up appliance and connect to network via Ethernet cable (wired preferred for stability)',
    'Log into local desktop interface located at terminal or kiosk provided with unit',
    'Drag-drop raw media files: photos, video recordings, audio clips — any evidence artifacts uploaded',
    'Wait as indexing processes run; OCR scans documents automatically in background'
]

bBx=slide4.shapes.add_textbox(Inches(0.8), Inches(2.1), Inches(8.3), Inches(5.0))
bTF=bBx.text_frame; bTF.clear()
for i, step in enumerate(steps):
    p = bTF.add_paragraph() if i > 0 else bTF.paragraphs[0]
    numRun = p.add_run(f'{i+1}. ')
    numRun.font.name='DejaVu Sans'; numRun.bold=True; numRun.font.size=Pt(20)
    numRun.font.color.rgb=GOLD
    r = p.add_run(step); r.font.name='DejaVu Sans'; r.bold=False; r.font.size=Pt(19)
    r.font.color.rgb=WHITE
    p.space_after=Pt(8)

footer_line(slide4, 'End result: signed JSON manifest ready for export or printing.')

# Slide 5: Benefits on navy bg + bullets with header accent lines at top and bottom in gold color. 
slide5 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide5, NAVY)
hBx=slide5.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(8.3), Inches(1.1))
hTF=hBx.text_frame; hTF.clear(); hp=hTf.paragraphs[0]; hp.runs.clear() if hasattr(hp,'runs') else None
hr=hp.add_run('Benefits to Your Agency'); hr.font.name='DejaVu Sans'; 
hr.bold=True; hr.font.size=Pt(34); hr.font.color.rgb=GOLD

bBx=slide5.shapes.add_textbox(Inches(0.8), Inches(2.1), Inches(8.3), Inches(5.0))
bTF=bBx.text_frame; bTF.clear()
body_bullet(bTF, 0, 'Auditable chain of custody built in — export signed manifest with cryptographic hashes')
body_bullet(bTF, 1, 'No cloud dependency means no need for recurring service agreements or connectivity fees')
body_bullet(bTF, 2, 'Fully audited software stack that complies with all internal policy standards regarding licensing and data location')
footer_line(slide5, "Modern forensic workflow without the vendor tax.")


# Slide 6: Ownership + contact slate bg w header accent lines top/bottom in gold color. 
slide6 = prs.slides.add_slide(prs.slide_layouts[5])
bg(slide6, SLATE)
hBx=slide6.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(8.3), Inches(1.1))
hTF=hBx.text_frame; hTF.clear(); hp=hTf.paragraphs[0]; hp.runs.clear() if hasattr(hp,'runs') else None
hr=hp.add_run('Legal Terms and Warranty'); hr.font.name='DejaVu Sans'; 
hr.bold=True; hr.font.size=Pt(32); hr.font.color.rgb=GOLD

bBx=slide6.shapes.add_textbox(Inches(0.8), Inches(2.1), Inches(8.3), Inches(5.0))
bTF=bBx.text_frame; bTF.clear()
body_bullet(bTF, 0, 'All core components distributed under license terms granting explicit perpetual rights')
body_bullet(bTF, 1, r'Even if support lapses, your box remains fully viable as-is indefinitely (no scheduled obsolescence)')
body_bullet(bTF, 2, 'Reach us anytime via email at sales@kuloko.app for procurement inquiries or demos')

footer_line(slide6, "Please review EULA before purchasing; we are happy to answer any questions.")


prs.save('/mnt/c/sync/kuloko/COLOR-TD-KULOKO.pptx')