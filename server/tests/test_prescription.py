"""A photographed prescription: read by the vision model, then its blanks filled from the hospital record (EMR)."""

import uuid

import pytest
import yaml

from capture.db.models import Record
from capture.extraction.emr_fill import EMR_FORM_FOR, fits, merge_emr
from capture.formschema.model import TemplateDef
from capture.hospital.client import HospitalUnavailable, NotAtHospital
from capture.worker.process import Engines
from constants import PHOTO, TEMPLATES_DIR
from fakes import FakeOcr, run_once, stub_vlm

PRESCRIPTION = TemplateDef.model_validate(yaml.safe_load((TEMPLATES_DIR / "prescription.yaml").read_text(encoding="utf-8")))
IMPORT_PATIENT = TemplateDef.model_validate(yaml.safe_load((TEMPLATES_DIR / "import_patient.yaml").read_text(encoding="utf-8")))


class FakeHospital:
    """Answers get_values with fixed values, or raises."""

    def __init__(self, values=None, error=None):
        self.values, self.error, self.asked = values or {}, error, []

    def get_values(self, rc, form):
        self.asked.append((rc, form))
        if self.error:
            raise self.error
        return dict(self.values)


def read_prescription(db, settings, upload, client, hospital, engines_ocr=FakeOcr("Rx")):
    body = upload(client, template_key="prescription", reg_no="RC777", pages=(PHOTO,)).json()
    assert body["status"] == "processing"
    assert run_once(db, settings, Engines(engines_ocr, stub_vlm(), hospital=hospital)) == "done"
    return client.get(f"/api/records/{body['id']}").json()


def test_the_template_shares_its_questions_with_the_first_visit_form():
    mine = {f.key: f for f in PRESCRIPTION.fields if f.type != "group"}
    theirs = {f.key: f for f in IMPORT_PATIENT.fields}
    shared = set(mine) & set(theirs)
    assert len(shared) >= 30
    for key in shared:  # the same kind of answer, and the same choices, so a hospital value fits
        assert mine[key].type == theirs[key].type, key
        if mine[key].type == "enum":
            assert [o.value for o in mine[key].options] == [o.value for o in theirs[key].options], key
    assert EMR_FORM_FOR["prescription"] == "import_patient"
    assert not {"patient_name", "name", "phone", "address", "date_of_birth", "national_id"} & set(mine)


def test_only_answers_of_the_right_type_are_taken():
    sex = next(f for f in PRESCRIPTION.fields if f.key == "sex")
    assert fits(sex, "male") and not fits(sex, "robot")
    age = next(f for f in PRESCRIPTION.fields if f.key == "age_years")
    assert fits(age, 58) and not fits(age, "58") and not fits(age, True)
    cough = next(f for f in PRESCRIPTION.fields if f.key == "symptom_cough")
    assert fits(cough, False) and not fits(cough, 0)


def test_merge_keeps_the_photo_and_fills_blanks(settings):
    values, notes = merge_emr(PRESCRIPTION.fields, {"age_years": 56, "past_tb": False}, {"age_years": 58, "sex": "female", "past_tb": True, "patient_name": "X"})
    assert values["age_years"] == 56 and values["past_tb"] is False
    assert values["sex"] == "female"
    assert notes == {"age_years": {"hospital_value": 58}, "past_tb": {"hospital_value": True}, "sex": {"origin": "hospital"}}
    assert "patient_name" not in values


def test_blanks_are_filled_from_the_hospital_and_differences_are_marked(db, ai_settings, ai_doctor, upload):
    hospital = FakeHospital({"age_years": 58, "sex": "female", "smoking_status": "current", "tobacco_type": "bidi", "past_tb": True, "patient_name": "Secret"})
    record = read_prescription(db, ai_settings, upload, ai_doctor, hospital)
    assert hospital.asked == [("RC777", "import_patient")]
    values, fields = record["values"], record["extraction"]["fields"]
    assert (values["age_years"], values["sex"]) == (56, "male")  # what the prescription says is kept
    assert (values["smoking_status"], values["tobacco_type"], values["past_tb"]) == ("current", "bidi", True)
    assert "patient_name" not in values
    assert fields["smoking_status"]["origin"] == "hospital" and fields["smoking_status"]["colour"] == "green"
    assert fields["age_years"]["hospital_value"] == 58 and fields["age_years"]["colour"] == "amber"
    assert fields["sex"]["hospital_value"] == "female" and fields["sex"]["colour"] == "amber"
    assert fields["symptom_cough"]["origin"] == "photo"
    assert record["extraction"]["emr"]["status"] == "filled"
    assert (record["extraction"]["emr"]["filled"], record["extraction"]["emr"]["differs"]) == (3, 2)
    assert values["medicines"] == [{"name": "Tab. Omeprazole", "strength": "20 mg", "dose": "1+0+1", "duration": "14 days"}]
    assert record["status"] == "draft"


@pytest.mark.parametrize(
    ("error", "status"),
    [(HospitalUnavailable("down"), "unavailable"), (NotAtHospital("RC777"), "not_at_hospital"), (RuntimeError("bug"), "unavailable")],
)
def test_a_hospital_problem_never_stops_the_prescription(db, ai_settings, ai_doctor, upload, error, status):
    record = read_prescription(db, ai_settings, upload, ai_doctor, FakeHospital(error=error))
    assert record["status"] == "draft" and record["extraction_status"] == "done"
    assert record["values"]["age_years"] == 56
    assert record["extraction"]["emr"]["status"] == status


def test_filling_from_the_hospital_can_be_switched_off(db, ai_settings, ai_doctor, upload):
    hospital = FakeHospital({"sex": "female"})
    body = upload(ai_doctor, template_key="prescription", reg_no="RC777", pages=(PHOTO,)).json()
    off = ai_settings.model_copy(update={"emr_fill": False})
    assert run_once(db, off, Engines(None, stub_vlm(), hospital=hospital)) == "done"
    record = ai_doctor.get(f"/api/records/{body['id']}").json()
    assert hospital.asked == []
    assert not record["extraction"].get("emr")


def test_the_model_can_read_without_any_local_ocr(db, ai_settings, ai_doctor, upload):
    record = read_prescription(db, ai_settings, upload, ai_doctor, None, engines_ocr=None)
    assert record["values"]["prescription_date"] == "2026-09-01"
    assert record["document_date"] == "2026-09-01"


def test_plain_rules_need_ocr():
    with pytest.raises(ValueError, match="vision model"):
        Engines(None, None)


def test_other_forms_are_not_filled_from_the_hospital(db, ai_settings, ai_doctor, upload):
    hospital = FakeHospital({"sex": "female"})
    body = upload(ai_doctor, pages=(PHOTO,)).json()  # a radiology report
    assert run_once(db, ai_settings, Engines(FakeOcr("CT"), stub_vlm(), hospital=hospital)) == "done"
    assert hospital.asked == []
    with db() as s:
        assert s.get(Record, uuid.UUID(body["id"])).status == "draft"
