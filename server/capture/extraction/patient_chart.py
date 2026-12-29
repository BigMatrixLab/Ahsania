"""Fill the patient's chart from a document the reader has already extracted.

The chart is three forms: baseline first visit, treatment, and toxicity, follow-up and outcome. Each form has its own
sections. A CT, MRI, report or prescription is read into its own document form, and the chart stayed empty. This copies
every chart field the document states, then asks the model once more, from the page text already read, to look through
every chart field. Answers already on the chart are kept. Page text is used in memory only.
"""

from __future__ import annotations

import logging
import uuid
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session, sessionmaker

from capture.clock import today
from capture.extraction.page_merge import FILLED_NOTE
from capture.db.models import ExtractionStatus, Patient, Record, ReviewEvent, Status
from capture.extraction.assemble import conform
from capture.formschema.model import BooleanField, DateField, EnumField, NumberField, TemplateDef
from capture.formschema.store import get_active, template_def
from capture.formschema.validate import document_date_of, parse_date

log = logging.getLogger("capture.worker")

CHART_FORMS = ("import_patient", "treatment", "toxicity_outcome")
COMBINED = "patient_documents"
DERIVED = {"bmi", "pack_years"}
# The catch-all note takes a diagnosis or an impression; two different ones do not contradict each other.
FREE_NOTES = {"notes"}
DATE_KEYS = ("study_date", "prescription_date", "report_date", "visit_date", "treatment_date", "followup_date", "document_date")
NEVER_FILL = {"research_consent"}

# A child answer is hidden until its parent is set. The first listed parent value is the one implied by the child.
PARENT_FOR: dict[str, tuple[str, tuple[Any, ...]]] = {
    "tobacco_type": ("smoking_status", ("former", "current")),
    "smoking_start_age": ("smoking_status", ("former", "current")),
    "smoking_years": ("smoking_status", ("former", "current")),
    "sticks_per_day": ("smoking_status", ("former", "current")),
    "pack_years": ("smoking_status", ("former", "current")),
    "smoking_stop_age": ("smoking_status", ("former",)),
    "years_since_quit": ("smoking_status", ("former",)),
    "smokeless_type": ("smokeless_tobacco", ("current", "former")),
    "passive_smoke_years": ("passive_smoke", (True,)),
    "biomass_years": ("biomass_fuel", (True,)),
    "work_exposure_years": (
        "work_exposure",
        ("dust", "asbestos", "silica or stone dust", "textile dust", "metal", "diesel or vehicle fumes", "chemicals or paint", "other"),
    ),
    "past_cancer_site": ("past_cancer", (True,)),
    "family_first_degree": ("family_history", ("lung cancer", "breast cancer", "colorectal cancer", "other cancer")),
    "weight_lost_kg": ("symptom_weight_loss", (True,)),
    "met_brain": ("distant_mets", (True,)),
    "met_bone": ("distant_mets", (True,)),
    "met_liver": ("distant_mets", (True,)),
    "met_adrenal": ("distant_mets", (True,)),
    "met_lung_pleura": ("distant_mets", (True,)),
    "met_other": ("distant_mets", (True,)),
    "met_site_count": ("distant_mets", (True,)),
    "mol_egfr": ("molecular_tested", (True,)),
    "mol_alk": ("molecular_tested", (True,)),
    "mol_ros1": ("molecular_tested", (True,)),
    "mol_kras": ("molecular_tested", (True,)),
    "mol_braf": ("molecular_tested", (True,)),
    "mol_met": ("molecular_tested", (True,)),
    "mol_ret": ("molecular_tested", (True,)),
    "mol_ntrk": ("molecular_tested", (True,)),
    "mol_her2": ("molecular_tested", (True,)),
    "molecular_method": ("molecular_tested", (True,)),
    "treated_before_details": ("treated_before", (True,)),
    "surgery_type": ("surgery", (True,)),
    "surgical_margin": ("surgery", (True,)),
    "chemo_line": ("chemotherapy", (True,)),
    "chemo_regimen": ("chemotherapy", (True,)),
    "chemo_regimen_other": ("chemo_regimen", ("other",)),
    "chemo_cycles": ("chemotherapy", (True,)),
    "rt_intent": ("radiotherapy", (True,)),
    "rt_technique": ("radiotherapy", (True,)),
    "rt_dose_gy": ("radiotherapy", (True,)),
    "rt_fractions": ("radiotherapy", (True,)),
    "rt_start_date": ("radiotherapy", (True,)),
    "rt_end_date": ("radiotherapy", (True,)),
    "immuno_agent": ("immunotherapy", (True,)),
    "immuno_agent_other": ("immuno_agent", ("other",)),
    "targeted_agent": ("targeted", (True,)),
    "targeted_agent_other": ("targeted_agent", ("other",)),
    "interruption_reason": ("treatment_interrupted", (True,)),
    "interruption_reason_other": ("interruption_reason", ("other",)),
    "toxicity_type": ("toxicity", (True,)),
    "toxicity_type_other": ("toxicity_type", ("other",)),
    "toxicity_grade": ("toxicity", (True,)),
    "progression_date": ("progression", (True,)),
    "progression_site": ("progression", (True,)),
    "date_of_death": ("vital_status", ("dead",)),
    "cause_of_death": ("vital_status", ("dead",)),
}

SHARED_KEYS = (
    "age_years",
    "sex",
    "symptom_cough",
    "symptom_blood",
    "symptom_chest_pain",
    "symptom_breathless",
    "symptom_weight_loss",
    "symptom_fever",
    "symptom_hoarse",
    "symptom_swallowing",
    "symptom_face_swelling",
    "symptom_bone_pain",
    "symptom_neuro",
    "symptom_other",
    "symptom_weeks",
    "smoking_status",
    "tobacco_type",
    "smoking_years",
    "sticks_per_day",
    "smokeless_tobacco",
    "past_tb",
    "past_copd",
    "past_asthma",
    "past_diabetes",
    "past_hypertension",
    "past_heart",
    "past_kidney",
    "past_liver",
    "past_cancer",
    "past_cancer_site",
    "current_medicines",
    "allergies",
    "weight_kg",
    "height_cm",
    "spo2_percent",
    "pulse_bpm",
    "bp_systolic",
    "bp_diastolic",
    "histology",
    "tumor_side",
    "stage_group",
)

GRADE = {"G1": "well differentiated", "G2": "moderately differentiated", "G3": "poorly differentiated", "G4": "poorly differentiated"}
MARKER = {
    "egfr": ("mol_egfr", {"mutated": "positive", "wild-type": "negative", "not tested": "not tested"}),
    "alk": ("mol_alk", {"rearranged": "positive", "not rearranged": "negative", "not tested": "not tested"}),
    "ros1": ("mol_ros1", {"rearranged": "positive", "not rearranged": "negative", "not tested": "not tested"}),
    "kras": ("mol_kras", {"mutated": "positive", "wild-type": "negative", "not tested": "not tested"}),
}
MET_WORDS = (
    ("met_brain", ("brain", "cerebral")),
    ("met_bone", ("bone", "vertebra", "spine")),
    ("met_liver", ("liver", "hepatic")),
    ("met_adrenal", ("adrenal",)),
    ("met_lung_pleura", ("pleura", "other lung", "contralateral")),
)
CHEMO_DRUGS = ("carboplatin", "cisplatin", "paclitaxel", "docetaxel", "gemcitabine", "pemetrexed", "etoposide", "vinorelbine", "nab-paclitaxel")
IMMUNO_DRUGS = ("pembrolizumab", "nivolumab", "durvalumab", "atezolizumab")
TARGETED_DRUGS = (
    "osimertinib",
    "gefitinib",
    "alectinib",
    "crizotinib",
    "entrectinib",
    "sotorasib",
    "erlotinib",
    "afatinib",
    "adagrasib",
    "trastuzumab deruxtecan",
)


def is_blank(value: Any) -> bool:
    return value is None or value == "" or value == [] or value == {}


def document_date_text(values: dict[str, Any]) -> str | None:
    for key in DATE_KEYS:
        value = values.get(key)
        if isinstance(value, str) and value:
            try:
                date.fromisoformat(value)
            except ValueError:
                continue
            return value
    return None


def chart_values_from_document(template_key: str, values: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Chart fields that follow directly from the document form, split by chart form."""
    baseline: dict[str, Any] = {}
    for key in SHARED_KEYS:
        if key in values and not is_blank(values[key]):
            baseline[key] = values[key]
    treatment: dict[str, Any] = {}
    followup: dict[str, Any] = {}
    if template_key in ("prescription", COMBINED):
        _from_prescription(values, baseline, treatment)
    if template_key in ("radiology_report", COMBINED):
        _from_radiology(values, baseline)
    if template_key == "pathology_molecular_report":
        _from_pathology(values, baseline)
    when = document_date_text(values)
    if when and baseline:
        baseline.setdefault("visit_date", when)
    if when and treatment:
        treatment.setdefault("treatment_date", when)
    if when and followup:
        followup.setdefault("followup_date", when)
    return {
        "import_patient": _clean(baseline),
        "treatment": _clean(treatment),
        "toxicity_outcome": _clean(followup),
    }


def _clean(values: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in values.items() if not is_blank(v) and k not in NEVER_FILL}


def _medicine_lines(values: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    if not is_blank(values.get("current_medicines")):
        lines.append(str(values["current_medicines"]))
    medicines = values.get("medicines")
    if isinstance(medicines, list):
        for row in medicines:
            if not isinstance(row, dict):
                continue
            bit = " ".join(str(row[k]) for k in ("name", "strength", "dose", "duration") if row.get(k))
            if bit:
                lines.append(bit)
    return lines


def _from_prescription(values: dict[str, Any], baseline: dict[str, Any], treatment: dict[str, Any]) -> None:
    lines = _medicine_lines(values)
    if lines and is_blank(baseline.get("current_medicines")):
        baseline["current_medicines"] = "; ".join(lines)
    histology = values.get("histology")
    if histology and histology != "not yet known":
        baseline["diagnosis_status"] = "confirmed by biopsy or cytology"
    if not is_blank(values.get("diagnosis_text")):
        baseline.setdefault("notes", values["diagnosis_text"])
    blob = " ".join(lines).lower()
    chemo = [name for name in CHEMO_DRUGS if name in blob]
    if chemo:
        treatment["chemotherapy"] = True
        treatment["chemo_regimen"] = "other"
        treatment["chemo_regimen_other"] = "; ".join(chemo)
    immuno = next((name for name in IMMUNO_DRUGS if name in blob), None)
    if immuno:
        treatment["immunotherapy"] = True
        treatment["immuno_agent"] = immuno
    targeted = next((name for name in TARGETED_DRUGS if name in blob), None)
    if targeted:
        treatment["targeted"] = True
        treatment["targeted_agent"] = targeted


def _from_radiology(values: dict[str, Any], found: dict[str, Any]) -> None:
    lesions = [row for row in (values.get("lesions") or []) if isinstance(row, dict)]
    if lesions:
        found["primary_lesion_count"] = len(lesions)
        sized = [row for row in lesions if isinstance(row.get("long_axis_cm"), (int, float))]
        best = max(sized, key=lambda row: row["long_axis_cm"]) if sized else lesions[0]
        if isinstance(best.get("long_axis_cm"), (int, float)):
            found["tumor_size_cm"] = best["long_axis_cm"]
        lobe = best.get("lobe")
        if lobe in {"RUL", "RML", "RLL", "LUL", "LLL"}:
            found["primary_site"] = lobe
            found["tumor_side"] = "right lung" if str(lobe).startswith("R") else "left lung"
        elif lobe == "other":
            found["primary_site"] = "other"
        sides = {
            ("right lung" if str(row.get("lobe", "")).startswith("R") else "left lung")
            for row in lesions
            if str(row.get("lobe", ""))[:1] in {"R", "L"}
        }
        if len(sides) == 2:
            found["tumor_side"] = "both"
            found["primary_site"] = "multiple"
    nodes = values.get("lymph_nodes")
    if isinstance(nodes, str) and nodes.strip():
        lowered = nodes.lower()
        if any(word in lowered for word in ("no ", "none", "not enlarged", "unremarkable")):
            found["node_involved"] = False
        else:
            found["node_involved"] = True
    mets = values.get("metastasis_sites")
    if isinstance(mets, str) and mets.strip():
        lowered = mets.lower()
        negative = any(word in lowered for word in ("no evidence", "no metast", "no distant", "without metast", "negative for"))
        if negative or lowered.strip() in {"none", "nil", "no"}:
            found["distant_mets"] = False
        else:
            found["distant_mets"] = True
            found["met_other"] = mets.strip()
            for key, words in MET_WORDS:
                if any(word in lowered for word in words):
                    found[key] = True
    if not is_blank(values.get("impression")):
        found.setdefault("notes", values["impression"])


def _from_pathology(values: dict[str, Any], found: dict[str, Any]) -> None:
    subtype = values.get("histological_subtype")
    if subtype:
        found["histology"] = subtype
        found["diagnosis_status"] = "confirmed by biopsy or cytology"
    if values.get("specimen") in {"biopsy", "cytology", "resection"}:
        found["diagnosis_status"] = "confirmed by biopsy or cytology"
        found["biopsy_type"] = "cytology" if values["specimen"] == "cytology" else "surgical biopsy" if values["specimen"] == "resection" else "other"
    if values.get("grade") in GRADE:
        found["histology_grade"] = GRADE[values["grade"]]
    tested = False
    for source, (target, mapping) in MARKER.items():
        if values.get(source) in mapping:
            found[target] = mapping[values[source]]
            if values[source] != "not tested":
                tested = True
    tps = values.get("pdl1_tps_percent")
    if isinstance(tps, (int, float)):
        found["pdl1_level"] = "<1%" if tps < 1 else "1-49%" if tps < 50 else "≥50%"
        found["pdl1_method"] = "IHC"
        tested = True
    if tested:
        found["molecular_tested"] = True


def typed_values(tpl: TemplateDef, raw: Any) -> dict[str, Any]:
    """Keep answers the chart can show: known keys, and values of the field's own type and options."""
    cleaned = conform(tpl, raw if isinstance(raw, dict) else {})
    out: dict[str, Any] = {}
    for field in tpl.fields:
        if field.key not in cleaned or field.key in NEVER_FILL:
            continue
        value = cleaned[field.key]
        if isinstance(field, EnumField) and value not in {option.value for option in field.options}:
            continue
        if isinstance(field, BooleanField) and not isinstance(value, bool):
            continue
        if isinstance(field, NumberField) and (isinstance(value, bool) or not isinstance(value, (int, float))):
            continue
        if isinstance(field, DateField):
            if not isinstance(value, str):
                continue
            try:
                date.fromisoformat(value)
            except ValueError:
                continue
        if isinstance(value, str) and not value.strip():
            continue
        out[field.key] = value
    return out


def merge_blank(chart_fields: list, current: dict[str, Any], incoming: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """Copy incoming answers onto blank chart fields. A field the doctor or the hospital already answered stays."""
    allowed = {field.key for field in chart_fields}
    merged = dict(current)
    filled: list[str] = []
    for key, value in incoming.items():
        if key not in allowed or key in NEVER_FILL or is_blank(value) or not is_blank(merged.get(key)):
            continue
        merged[key] = value
        filled.append(key)
    pending = list(filled)
    while pending:
        key = pending.pop()
        parent = PARENT_FOR.get(key)
        if parent and is_blank(merged.get(parent[0])) and parent[0] in allowed:
            merged[parent[0]] = parent[1][0]
            filled.append(parent[0])
            pending.append(parent[0])
    if is_blank(merged.get("bmi")) and isinstance(merged.get("weight_kg"), (int, float)) and isinstance(merged.get("height_cm"), (int, float)) and merged["height_cm"]:
        merged["bmi"] = round(merged["weight_kg"] / (merged["height_cm"] / 100) ** 2, 1)
        if "bmi" in allowed and "bmi" not in filled:
            filled.append("bmi")
    if (
        is_blank(merged.get("pack_years"))
        and isinstance(merged.get("sticks_per_day"), (int, float))
        and isinstance(merged.get("smoking_years"), (int, float))
    ):
        merged["pack_years"] = round((merged["sticks_per_day"] / 20) * merged["smoking_years"], 1)
        if "pack_years" in allowed and "pack_years" not in filled:
            filled.append("pack_years")
    return merged, filled


def _has_clinical(tpl: TemplateDef, values: dict[str, Any]) -> bool:
    date_key = tpl.document_date_key
    return any(key != date_key and not is_blank(value) for key, value in values.items())


def same_answer(a: Any, b: Any) -> bool:
    if isinstance(a, str) and isinstance(b, str):
        return " ".join(a.casefold().split()) == " ".join(b.casefold().split())
    return isinstance(a, bool) == isinstance(b, bool) and a == b


def find_conflicts(tpl: TemplateDef, current: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    """Answers on the chart that a later document contradicts."""
    skip = {tpl.document_date_key, *DERIVED, *FREE_NOTES, *NEVER_FILL}
    return {
        key: value
        for key, value in incoming.items()
        if key not in skip and not is_blank(value) and not is_blank(current.get(key)) and not same_answer(current[key], value)
    }


def read_chart(
    sessions: sessionmaker,
    vlm: Any,
    template_key: str,
    document_values: dict[str, Any],
    page_text: str,
) -> dict[str, tuple[TemplateDef, dict[str, Any]]]:
    """What one document says for each chart form. Touches no chart and never raises."""
    try:
        mapped = chart_values_from_document(template_key, document_values)
        templates: dict[str, TemplateDef] = {}
        with sessions() as db:
            for key in CHART_FORMS:
                row = get_active(db, key)
                if row is not None:
                    templates[key] = template_def(row)
        from_text: dict[str, Any] = {}
        if page_text.strip() and vlm is not None and hasattr(vlm, "chart_from_text") and templates:
            try:
                from_text = vlm.chart_from_text(list(templates.values()), page_text) or {}
            except Exception as e:
                log.error("patient chart read failed: %s", type(e).__name__)
        incoming: dict[str, tuple[TemplateDef, dict[str, Any]]] = {}
        for key, tpl in templates.items():
            spoken = typed_values(tpl, from_text.get(key) if isinstance(from_text, dict) else {})
            if key in {"treatment", "toxicity_outcome"}:
                # A silent page is not a "No". Keep false only when the document form itself recorded it.
                spoken = {field: value for field, value in spoken.items() if value is not False}
            direct = typed_values(tpl, mapped.get(key) or {})
            if direct.get("chemo_regimen") == "other" and spoken.get("chemo_regimen") not in (None, "other"):
                # The drug list only guesses "other"; a named regimen the model found is better.
                direct.pop("chemo_regimen")
                direct.pop("chemo_regimen_other", None)
            merged = {**spoken, **direct}
            when = document_date_text(document_values)
            if when and _has_clinical(tpl, merged):
                merged.setdefault(tpl.document_date_key, when)
            if merged:
                incoming[key] = (tpl, merged)
        return incoming
    except Exception as e:
        log.error("patient chart fill failed: %s", type(e).__name__)
        return {}


def merge_into_chart(db: Session, document: Record, template_key: str, incoming: dict[str, tuple[TemplateDef, dict[str, Any]]], model: str) -> None:
    """Merge inside the caller's transaction. A failure undoes only the merge, never the document's own result."""
    if not incoming:
        return
    db.flush()
    try:
        with db.begin_nested():
            # One merge per patient at a time, so two uploads cannot start the same chart twice.
            db.execute(select(Patient.reg_no).where(Patient.reg_no == document.reg_no).with_for_update(key_share=True))
            for key, (tpl, values) in incoming.items():
                _save_form(db, tpl, key, document, template_key, values, model)
            db.flush()
    except Exception as e:
        log.error("patient chart fill failed: %s", type(e).__name__)


def _save_form(
    db: Session,
    tpl: TemplateDef,
    form_key: str,
    document: Record,
    template_key: str,
    incoming: dict[str, Any],
    model: str,
) -> None:
    row = get_active(db, form_key)
    if row is None or not _has_clinical(tpl, incoming):
        return
    mine = select(Record).where(Record.reg_no == document.reg_no, Record.template_id == row.id, Record.status != Status.DELETED)
    visit = parse_date(incoming.get(tpl.document_date_key)) if form_key == "toxicity_outcome" and tpl.repeats else None
    record = db.scalar(mine.where(Record.document_date == visit).order_by(Record.created_at.desc()).limit(1).with_for_update()) if visit else None
    record = record or db.scalar(
        mine
        .order_by(Record.created_at.desc())
        .limit(1)
        .with_for_update()
    )
    if record is not None and record.status != Status.DRAFT:
        if not tpl.repeats:
            document.extraction = {**(document.extraction or {}), "chart_locked": True}
            return
        record = None
    if visit and record is not None and record.document_date not in (None, visit) and (record.extraction or {}).get("from_documents"):
        record = None  # each dated follow-up visit keeps its own update
    date_key = tpl.document_date_key
    if record is None:
        db.execute(pg_insert(Patient).values(reg_no=document.reg_no).on_conflict_do_nothing())
        record = Record(
            id=uuid.uuid4(),
            reg_no=document.reg_no,
            template_id=row.id,
            status=Status.DRAFT,
            extraction_status=ExtractionStatus.NOT_APPLICABLE,
            field_values={},
            created_by=document.created_by,
            client_upload_id=uuid.uuid4(),
        )
        db.add(record)
        db.flush()
        db.add(ReviewEvent(record_id=record.id, actor_id=document.created_by, action="upload"))
    current = record.field_values or {}
    differing = find_conflicts(tpl, current, incoming)
    merged, filled = merge_blank(tpl.fields, current, incoming)
    if not filled and not differing:
        return
    source = {"record_id": str(document.id), "template": template_key}
    extraction = record.extraction or {}
    previous = list(extraction.get("from_documents") or [])
    conflicts = [c for c in extraction.get("conflicts") or [] if c["field"] not in differing and not is_blank(current.get(c["field"]))]
    conflicts += [{"field": key, "value": value, **source} for key, value in differing.items()]
    if filled:
        if is_blank(merged.get(date_key)):
            merged[date_key] = today().isoformat()
        record.field_values = merged
        record.document_date = document_date_of(tpl, merged)
        previous.append({**source, "fields": filled})
        db.add(ReviewEvent(record_id=record.id, actor_id=document.created_by, action="edit", comment=FILLED_NOTE))
    record.row_version += 1
    record.extraction = {"model": model, "fields": {}, "from_documents": previous, "conflicts": conflicts}
