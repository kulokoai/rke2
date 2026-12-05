from pptx import Presentation

prs = Presentation()

# helper to add content slide with dense text using blank layout so we can control exactly what appears 
def content_slide(prs,title_text,body_lines):
    sl = prs.slides.add_slide(prs.slide_layouts[6])  # always use BLANK for full control over content placement
    
    if title_text is not None: t_box = sl.shapes.title; p=t_box.text_frame.paragraphs[0]; r=p.add_run(title_text); 
        r.font.bold=True; r.font.size=48; return sl

    body_box = sl.shapes.add_textbox(
        prs.slide_width//8,prs.slide_height//8,
        prs.slide_width*7//8- prs.slide_width//8 ,
        prs.slide_height - prs.slide_height//4)
    
    for idx,line in enumerate(body_lines): body_box.text_frame.paragraphs[0].add_run(line).font.bold=False if idx==0 else None; 
        r.font.size=13
    return sl

# Slide 1: Title slide with just title and subtitle (no body text at all)
ts = prs.slides.add_slide(prs.slide_layouts[6])
ts_box_title = ts.shapes.title; p_t=ts_box_title.text_frame.paragraphs[0]; r=p_t.add_run("Kuloko"); 
r.font.size=88; r.font.bold=True
p_sub_box_title_text_ts_text_frame_paras_1_is_not_defined_for_blank_layout_using_add_shape_workaround
sub1 = ts.shapes.add_shape(19, 8*prs.slide_width//8+94 ,2063,674); tf=sh.text_frame; p=sub1.text_frame.paragraphs[0]; 
r=p.add_run("SOVEREIGN ON-PREM POLICE BOX RAG APPLIANCE"); r.font.size=13
prs.save('KULOKO.pptx')
