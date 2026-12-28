"""Joining the pages' answers into one form: first page wins, differences are flagged, rows are never lost."""

import yaml

from capture.extraction.page_merge import CLEAR, PAGES_DIFFER, UNCLEAR, PageForm, blank_fields, fill_gaps, merge_pages
from capture.formschema.model import TemplateDef
from constants import TEMPLATES_DIR

FIELDS = TemplateDef.model_validate(yaml.safe_load((TEMPLATES_DIR / "prescription.yaml").read_text(encoding="utf-8"))).fields
A = {"name": "Tab. A", "dose": "1+0+1"}
B = {"name": "Tab. B", "dose": "0+0+1"}


def test_answers_from_different_pages_are_joined():
    merged = merge_pages(FIELDS, [PageForm(1, {"age_years": 56, "sex": None}), PageForm(2, {"sex": "male", "advice": " "})])
    assert merged.values == {"age_years": 56, "sex": "male"}
    assert merged.confidences == {"age_years": CLEAR, "sex": CLEAR}
    assert merged.warnings == []


def test_a_page_that_disagrees_is_flagged_and_the_first_page_kept():
    merged = merge_pages(FIELDS, [PageForm(1, {"age_years": 56}), PageForm(2, {}), PageForm(3, {"age_years": 65})])
    assert merged.values == {"age_years": 56}
    assert merged.confidences["age_years"] == UNCLEAR
    assert merged.warnings == [{"type": PAGES_DIFFER, "pages": [1, 3], "field": "age_years"}]


def test_the_same_text_in_another_case_is_not_a_difference():
    merged = merge_pages(FIELDS, [PageForm(1, {"advice": "Stop smoking"}), PageForm(2, {"advice": "stop  SMOKING"})])
    assert merged.warnings == [] and merged.values["advice"] == "Stop smoking"


def test_false_and_zero_are_answers():
    merged = merge_pages(FIELDS, [PageForm(1, {"symptom_fever": False, "sticks_per_day": 0}), PageForm(2, {"symptom_fever": True})])
    assert merged.values == {"symptom_fever": False, "sticks_per_day": 0}
    assert [w["field"] for w in merged.warnings] == ["symptom_fever"]


def test_only_a_row_an_earlier_page_already_has_is_dropped():
    other_dose = {**A, "dose": "0+0+1"}
    merged = merge_pages(FIELDS, [PageForm(1, {"medicines": [A, A]}), PageForm(2, {"medicines": [A, other_dose, B]})])
    assert merged.values["medicines"] == [A, A, other_dose, B]


def test_unclear_paths_follow_their_row_to_its_new_place():
    second = PageForm(2, {"medicines": [{}, A, B]}, frozenset({"medicines[2].dose"}))
    merged = merge_pages(FIELDS, [PageForm(1, {"medicines": [A]}), second])
    assert merged.values["medicines"] == [A, B]
    assert merged.confidences["medicines[1].dose"] == UNCLEAR
    assert merged.confidences["medicines[1].name"] == CLEAR


def test_a_guess_marked_in_the_text_is_unclear():
    merged = merge_pages(FIELDS, [PageForm(1, {"diagnosis_text": "Ca lung [?]"})])
    assert merged.confidences["diagnosis_text"] == UNCLEAR


def test_keys_and_shapes_the_form_does_not_have_are_dropped():
    merged = merge_pages(FIELDS, [PageForm(1, {"patient_name": "X", "advice": ["a"], "medicines": ["Tab. A", {"brand": "Z"}]})])
    assert merged.values == {}


def test_the_second_look_fills_blanks_only_and_marks_them():
    merged = merge_pages(FIELDS, [PageForm(1, {"age_years": 56})])
    assert "age_years" not in [f.key for f in blank_fields(FIELDS, merged.values)]
    fill_gaps(FIELDS, merged, {"age_years": 70, "sex": "male", "medicines": [A]})
    assert merged.values == {"age_years": 56, "sex": "male", "medicines": [A]}
    assert merged.confidences == {"age_years": CLEAR, "sex": UNCLEAR, "medicines[0].name": UNCLEAR, "medicines[0].dose": UNCLEAR}
