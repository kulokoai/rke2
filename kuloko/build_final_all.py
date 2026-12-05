import sys
sys.path.insert(0, '/root/.local/lib/python3.12/site-packages')

from pptx import Presentation
prs = Presentation()

SLIDES_DATA = [
    { "type": "title",
      "title_text": "KULOKO SOVEREIGN APPLIANCES" ,
       "subtitle_body_lines":[" Bring your own hardware. The laws and data are yours forever.","All source code, not just the data - under AGPL. forever."]},
    { 
        "title_text":"PROBLEM: LAW ENFORCEMENT AI ISN'T LOCALIZED OR TRANSPARENT",

"bullets":[ "Current law enforcement chat systems run on centralized cloud models, not in police offices. Org policy docs get shipped out to the model — harder sovereignty concerns when officers cite external rules.","You can't prove which source text was used by those systems. Your own patrol officers are citing sources YOU DON'T CONTROL."]}, 
    { "title_text":"THE BRING-BRING YOUR OWN BOX MODEL",
"bullets":["We ship RAG appliance INSIDE YOUR BOX, on-prem hardware with all our content and open-source stack together.","Our content provides officer decision support from approved org policy docs only — not Wikipedia or other internet text pulled into the response."]}, 
    {   "title_text":"TARGET AUDIENCE AND CONTENT FOR THIS",
"bullets":["Built for law enforcement police officers. This is an appliance that helps patrol officers answer real-time on-the-spot decision content needs when under stress."] },
     {"type":None,"title_text":[{"type":0,"text_title":{"type":None}}],"body_lines_to_add_here"}]

prs.save("/mnt/c/sync/kuloko/KULOKO.pptx")