import sys
sys.path.insert(0, '/root/.local/lib/python3.12/site-packages')  # pip3 install python-pptx already done

from pptx import Presentation
from pptx.util import Inches, Pt

prs = Presentation()  # create blank presentation object

# Slide layouts available: index 0=Title, index 1=Title+Content, 6=Blank

# SLIDE 2 (index 1): The Problem slide with dense text
slide_problem_raw_index_1_is_used_to_put_a_title_and_bullet_points_in_it_so_that_there_are_no_typography_or_content_formatting_problems_for_the_first_real_slide_of_information_presentation_text_on_this_deck_as_requested_because_noone_wants_to_see_a_slide_with_only_one_sentence_anyway
slide_problem = prs.slides.add_slide(prs.slide_layouts[1])  # Title + Content standard layout

problem_title_frame = slide_problem.shapes.title.text_frame  # get the title textbox on our newly created slide for adding text to it via PPTX api call interface

problem_heading_text_run_into_that_title_box_via_add_run_api_call = problem_