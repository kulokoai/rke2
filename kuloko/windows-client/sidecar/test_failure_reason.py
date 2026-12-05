"""A failed conversion says why, and never says what the file held or where."""

from types import SimpleNamespace as NS

from failure_reason import blank_paths, page_reasons, video_reasons


def err(msg, component="pipeline", module="VideoPipeline"):
    return NS(error_message=msg, component_type=NS(value=component), module_name=module)


def test_a_video_failure_names_its_cause():
    why = video_reasons([err("ffmpeg is not on PATH")])
    assert why == "ffmpeg is not on PATH"


def test_paths_and_the_file_name_are_blanked():
    p = r"C:\Users\lab\Videos\Suspect interview 4.mp4"
    why = video_reasons(
        [err(f"Invalid data found when processing input: '{p}' (Suspect interview 4)")],
        p, "Suspect interview 4.mp4", "Suspect interview 4")
    assert "lab" not in why and "Suspect" not in why and "Videos" not in why
    assert "Invalid data found when processing input" in why


def test_posix_and_unc_paths_are_blanked():
    assert blank_paths("cannot open /tmp/kprep/x.wav now") == "cannot open <path> now"
    assert blank_paths(r"denied: \\fileserver\cases\a.mp4") == "denied: <path>"


def test_messages_are_capped_in_number_and_length():
    why = video_reasons([err("x" * 1000)] * 10)
    assert why.count(";") == 2
    assert all(len(part) <= 200 for part in why.split("; "))


def test_page_errors_say_where_never_what():
    why = page_reasons([err("Page text: Constable Smith said ...", "model", "TableStructureModel")] * 2
                       + [err("std::bad_alloc", "preprocessing", "PagePreprocessingModel")])
    assert why == "model:TableStructureModel \u00d72, preprocessing:PagePreprocessingModel"
    assert "Smith" not in why and "bad_alloc" not in why


def test_no_errors_says_nothing():
    assert video_reasons([]) == "" and page_reasons(None) == ""
