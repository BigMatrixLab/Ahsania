"""Uploaded documents fill the patient's chart: baseline, treatment, and follow-up. Existing answers stay."""

import json
import uuid

import httpx
import yaml
from capture.db.models import Record
from capture.extraction.bedrock_vlm import BedrockVlmClient
from capture.extraction.patient_chart import chart_values_from_document, find_conflicts, merge_blank, typed_values
from capture.formschema.model import TemplateDef
from capture.worker.process import Engines
from constants import PHOTO, REG_NO, TEMPLATES_DIR
from fakes import REPORT_LINES, FakeOcr, run_once, stub_vlm

IMPORT = TemplateDef.model_validate(yaml.safe_load((TEMPLATES_DIR / "import_patient.yaml").read_text(encoding="utf-8")))
TREATMENT = TemplateDef.model_validate(yaml.safe_load((TEMPLATES_DIR / "treatment.yaml").read_text(encoding="utf-8")))


def chart(client, key: str) -> dict | None:
    detail = client.get(f"/api/patients/{REG_NO}").json()
    rows = [row for row in detail["records"] if row["template_key"] == key]
    if not rows:
        return None
    return client.get(f"/api/records/{rows[-1]['id']}").json()


def start_form(client, key: str, values: dict | None = None) -> dict:
    body = {"reg_no": REG_NO, "template_key": key, "client_upload_id": str(uuid.uuid4()), "from_hospital": False}
    created = client.post("/api/records", data={"meta": json.dumps(body)}).json()
    if values:
        created = client.patch(f"/api/records/{created['id']}/values", json={"row_version": created["row_version"], "values": values}).json()
    return created


def test_a_radiology_report_maps_onto_the_baseline_diagnosis_tab():
    found = chart_values_from_document(
        "radiology_report",
        {
            "study_date": "2026-09-01",
            "lesions": [{"lobe": "RUL", "long_axis_cm": 2.3}],
            "lymph_nodes": "enlarged mediastinal nodes",
            "metastasis_sites": "liver and brain",
            "impression": "Suspicious for malignancy.",
        },
    )
    baseline = found["import_patient"]
    assert baseline["primary_site"] == "RUL"
    assert baseline["tumor_side"] == "right lung"
    assert baseline["tumor_size_cm"] == 2.3
    assert baseline["node_involved"] is True
    assert baseline["distant_mets"] is True
    assert baseline["met_liver"] is True and baseline["met_brain"] is True
    assert found["treatment"] == {}
    assert found["toxicity_outcome"] == {}


def test_a_negative_metastasis_line_does_not_mark_spread():
    found = chart_values_from_document(
        "radiology_report",
        {"metastasis_sites": "No evidence of hepatic or other metastasis."},
    )
    assert found["import_patient"]["distant_mets"] is False
    assert "met_liver" not in found["import_patient"]
    assert "met_other" not in found["import_patient"]


def test_a_prescription_maps_symptoms_and_cancer_medicines_onto_treatment():
    found = chart_values_from_document(
        "prescription",
        {
            "prescription_date": "2026-09-02",
            "age_years": 56,
            "sex": "male",
            "symptom_cough": True,
            "smoking_status": "current",
            "medicines": [{"name": "Tab. Carboplatin", "dose": "as planned"}, {"name": "Tab. Osimertinib", "strength": "80 mg"}],
        },
    )
    assert found["import_patient"]["symptom_cough"] is True
    assert found["import_patient"]["age_years"] == 56
    assert found["treatment"]["chemotherapy"] is True
    assert found["treatment"]["targeted"] is True
    assert found["treatment"]["targeted_agent"] == "osimertinib"


def test_blank_chart_fields_are_filled_and_answered_ones_stay():
    merged, filled = merge_blank(IMPORT.fields, {"sex": "female", "visit_date": "2026-01-01"}, {"sex": "male", "age_years": 56, "symptom_cough": True})
    assert merged["sex"] == "female"
    assert merged["age_years"] == 56
    assert merged["symptom_cough"] is True
    assert "sex" not in filled


def test_a_hidden_treatment_field_also_sets_the_answer_that_shows_it():
    merged, _ = merge_blank(TREATMENT.fields, {}, {"chemo_regimen_other": "carboplatin"})
    assert merged["chemo_regimen"] == "other"
    assert merged["chemotherapy"] is True


def test_an_answer_the_chart_cannot_show_is_dropped():
    assert typed_values(IMPORT, {"sex": "unknown", "age_years": "56", "symptom_cough": True}) == {"symptom_cough": True}


def test_reading_a_report_fills_the_baseline_chart(db, ai_settings, ai_doctor, upload):
    upload(ai_doctor, pages=(PHOTO,))
    assert run_once(db, ai_settings, Engines(FakeOcr(*REPORT_LINES), stub_vlm())) == "done"
    baseline = chart(ai_doctor, "import_patient")
    assert baseline is not None
    assert baseline["values"]["primary_site"] == "RUL"
    assert baseline["values"]["tumor_size_cm"] == 2.3
    assert baseline["extraction"]["from_documents"]
    assert chart(ai_doctor, "treatment") is None
    assert chart(ai_doctor, "toxicity_outcome") is None


def test_a_chart_answer_already_typed_is_not_replaced(db, ai_settings, ai_doctor, upload):
    start_form(ai_doctor, "import_patient", {"tumor_side": "left lung"})
    upload(ai_doctor, pages=(PHOTO,))
    assert run_once(db, ai_settings, Engines(FakeOcr(*REPORT_LINES), stub_vlm())) == "done"
    baseline = chart(ai_doctor, "import_patient")
    assert baseline["values"]["tumor_side"] == "left lung"
    assert baseline["values"]["primary_site"] == "RUL"


def test_an_approved_baseline_is_left_alone(db, ai_settings, ai_doctor, upload):
    started = start_form(ai_doctor, "import_patient", {"age_years": 40, "sex": "female", "smoking_status": "never", "ecog": "1"})
    with db.begin() as session:
        session.get(Record, uuid.UUID(started["id"])).status = "approved"
    created = upload(ai_doctor, pages=(PHOTO,)).json()
    assert run_once(db, ai_settings, Engines(FakeOcr(*REPORT_LINES), stub_vlm())) == "done"
    assert ai_doctor.get(f"/api/records/{created['id']}").json()["extraction"]["chart_locked"] is True
    baseline = chart(ai_doctor, "import_patient")
    assert baseline["status"] == "approved"
    assert baseline["values"].get("primary_site") is None
    assert baseline["values"]["age_years"] == 40


def test_page_text_fills_every_chart_form_and_is_not_stored(db, ai_settings, ai_doctor, upload, caplog):
    secret = "Rahim Uddin 01712345678"
    report = {"modality": "CT", "study_date": "2026-09-01", "impression": "Suspicious."}
    chart_answer = {
        "import_patient": {"age_years": 61, "symptom_cough": True, "smoking_status": "former", "past_tb": True},
        "treatment": {"treatment_intent": "palliative", "chemotherapy": True, "chemo_regimen": "platinum + etoposide", "immunotherapy": False},
        "toxicity_outcome": {"toxicity": True, "toxicity_type": "hematological", "vital_status": "alive", "disease_status": "stable disease"},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        content = body["messages"][0]["content"]
        if any(isinstance(part, dict) and "image" in part for part in content):
            text = json.dumps({"form": report, "unclear_fields": [], "extracted_text": secret + " Age 61. Cough. Former smoker. TB. Palliative chemo. Alive."})
        else:
            text = json.dumps(chart_answer)
        return httpx.Response(200, json={"stopReason": "end_turn", "output": {"message": {"content": [{"text": text}]}}})

    upload(ai_doctor, pages=(PHOTO,))
    engines = Engines(ocr=None, vlm=BedrockVlmClient("eu-north-1", api_key="k", transport=httpx.MockTransport(handler), sleep=lambda _: None))
    with caplog.at_level("DEBUG"):
        assert run_once(db, ai_settings, engines) == "done"
    baseline = chart(ai_doctor, "import_patient")
    treatment = chart(ai_doctor, "treatment")
    followup = chart(ai_doctor, "toxicity_outcome")
    assert baseline["values"]["age_years"] == 61
    assert baseline["values"]["symptom_cough"] is True
    assert baseline["values"]["past_tb"] is True
    assert treatment["values"]["chemotherapy"] is True
    assert treatment["values"]["treatment_intent"] == "palliative"
    assert treatment["values"].get("immunotherapy") is None
    assert followup["values"]["toxicity"] is True
    assert followup["values"]["vital_status"] == "alive"
    assert followup["values"]["disease_status"] == "stable disease"
    with db() as session:
        stored = " ".join(str(session.get(Record, uuid.UUID(row["id"])).field_values) + str(session.get(Record, uuid.UUID(row["id"])).extraction) for row in (baseline, treatment, followup))
    assert "Rahim" not in stored and "Rahim" not in caplog.text and "01712" not in stored


def test_a_chart_read_failure_still_keeps_the_document(db, ai_settings, ai_doctor, upload):
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        content = body["messages"][0]["content"]
        if any(isinstance(part, dict) and "image" in part for part in content):
            text = json.dumps({"form": {"modality": "CT", "study_date": "2026-09-01", "lesions": [{"lobe": "LUL", "long_axis_cm": 1.5}]}, "unclear_fields": [], "extracted_text": "left upper lobe"})
            return httpx.Response(200, json={"stopReason": "end_turn", "output": {"message": {"content": [{"text": text}]}}})
        return httpx.Response(500)

    upload(ai_doctor, template_key="patient_documents", pages=(PHOTO,))
    engines = Engines(ocr=None, vlm=BedrockVlmClient("eu-north-1", api_key="k", transport=httpx.MockTransport(handler), sleep=lambda _: None))
    assert run_once(db, ai_settings, engines) == "done"
    document = ai_doctor.get(f"/api/patients/{REG_NO}").json()["records"]
    # The model left document_date empty, so the study date stands in.
    assert any(row["template_key"] == "patient_documents" and row["status"] == "draft" and row["document_date"] == "2026-09-01" for row in document)
    baseline = chart(ai_doctor, "import_patient")
    assert baseline["values"]["primary_site"] == "LUL"


def test_combined_documents_use_both_mappings():
    found = chart_values_from_document(
        "patient_documents",
        {"document_date": "2026-09-03", "age_years": 50, "medicines": [{"name": "Osimertinib"}], "lesions": [{"lobe": "LUL", "long_axis_cm": 3}]},
    )
    assert found["import_patient"]["primary_site"] == "LUL"
    assert found["import_patient"]["visit_date"] == "2026-09-03"
    assert found["treatment"]["targeted_agent"] == "osimertinib"


def test_conflicts_ignore_case_dates_and_derived_values():
    current = {"visit_date": "2026-01-01", "notes": "Ca lung", "allergies": "Some  Drug", "bmi": 20, "age_years": 50, "past_tb": False}
    incoming = {"visit_date": "2026-02-01", "notes": "RUL mass", "allergies": "some drug", "bmi": 22, "age_years": 51, "past_tb": True, "sex": "male"}
    assert find_conflicts(IMPORT, current, incoming) == {"age_years": 51, "past_tb": True}


def test_combined_upload_fills_the_chart_and_marks_its_date(db, ai_settings, ai_doctor, upload):
    created = upload(ai_doctor, template_key="patient_documents", pages=(PHOTO,)).json()
    assert run_once(db, ai_settings, Engines(FakeOcr(*REPORT_LINES))) == "done"
    assert ai_doctor.get(f"/api/records/{created['id']}").json()["document_date"] == "2026-09-01"
    baseline = chart(ai_doctor, "import_patient")
    assert baseline["values"]["visit_date"] == "2026-09-01"
    assert "visit_date" in baseline["extraction"]["from_documents"][0]["fields"]


def test_conflicts_are_kept_for_the_doctor_to_settle(db, ai_settings, ai_doctor, upload):
    start_form(ai_doctor, "import_patient", {"visit_date": "2026-01-01", "tumor_side": "left lung", "tumor_size_cm": 5, "primary_site": "LUL"})
    created = upload(ai_doctor, pages=(PHOTO,)).json()
    assert run_once(db, ai_settings, Engines(FakeOcr(*REPORT_LINES), stub_vlm())) == "done"
    baseline = chart(ai_doctor, "import_patient")
    conflicts = {c["field"]: c for c in baseline["extraction"]["conflicts"]}
    assert conflicts["tumor_side"]["value"] == "right lung" and conflicts["tumor_side"]["record_id"] == created["id"]
    assert baseline["conflict_count"] == 3
    url = f"/api/records/{baseline['id']}"

    stale = ai_doctor.post(f"{url}/chart-conflict", json={"row_version": 0, "field": "tumor_side", "keep": "new"})
    assert stale.status_code == 409
    after = ai_doctor.post(f"{url}/chart-conflict", json={"row_version": baseline["row_version"], "field": "tumor_side", "keep": "new"}).json()
    assert after["values"]["tumor_side"] == "right lung"
    assert after["extraction"]["from_documents"][-1]["fields"] == ["tumor_side"]
    after = ai_doctor.post(f"{url}/chart-conflict", json={"row_version": after["row_version"], "field": "tumor_size_cm", "keep": "current"}).json()
    assert after["values"]["tumor_size_cm"] == 5 and after["conflict_count"] == 1
    after = ai_doctor.patch(f"{url}/values", json={"row_version": after["row_version"], "values": {**after["values"], "primary_site": "LLL"}}).json()
    assert after["conflict_count"] == 0


def test_a_conflict_alone_is_saved(db, ai_settings, ai_doctor, upload):
    upload(ai_doctor, pages=(PHOTO,))
    run_once(db, ai_settings, Engines(FakeOcr(*REPORT_LINES), stub_vlm()))
    baseline = chart(ai_doctor, "import_patient")
    ai_doctor.patch(f"/api/records/{baseline['id']}/values", json={"row_version": baseline["row_version"], "values": {**baseline["values"], "tumor_size_cm": 9}})
    upload(ai_doctor, pages=(PHOTO,))
    run_once(db, ai_settings, Engines(FakeOcr(*REPORT_LINES), stub_vlm()))
    assert chart(ai_doctor, "import_patient")["conflict_count"] == 1
