"""One approval for the whole patient, and uploads split into their separate documents."""

import json
import re
import uuid

import httpx

from capture.db.models import Record
from capture.extraction.bedrock_vlm import BedrockVlmClient
from capture.extraction.split import PageInfo, checked_groups, group_by_rules
from capture.worker.process import Engines
from constants import PHOTO, REG_NO
from fakes import run_once


def draft(client, values):
    meta = {"reg_no": REG_NO, "template_key": "treatment", "client_upload_id": str(uuid.uuid4())}
    record = client.post("/api/records", data={"meta": json.dumps(meta)}).json()
    return client.patch(f"/api/records/{record['id']}/values", json={"row_version": record["row_version"], "values": values}).json()


def rows(client):
    return client.get(f"/api/patients/{REG_NO}").json()["records"]


def move(client, action, status, comment=None, versions=None):
    if versions is None:
        versions = {r["id"]: r["row_version"] for r in rows(client) if r["status"] == status}
    return client.post(f"/api/patients/{REG_NO}/transition", json={"action": action, "comment": comment, "versions": versions})


GOOD = {"treatment_date": "2026-09-01", "treatment_intent": "curative"}


def test_a_patient_moves_through_review_as_one(team):
    draft(team.doctor, GOOD)
    draft(team.doctor, GOOD)
    assert move(team.admin, "submit", "draft").status_code == 403
    assert move(team.doctor, "submit", "draft").status_code == 200
    assert {r["status"] for r in rows(team.doctor)} == {"pending_admin"}
    assert move(team.admin, "return", "pending_admin").status_code == 422
    assert move(team.admin, "return", "pending_admin", "Check dates").status_code == 200
    assert {r["last_event"]["comment"] for r in rows(team.doctor)} == {"Check dates"}
    move(team.doctor, "submit", "draft")
    assert move(team.admin, "approve", "pending_admin").status_code == 200
    assert move(team.admin, "reopen", "approved", "Audit").status_code == 200
    assert {r["status"] for r in rows(team.doctor)} == {"draft"}


def test_nothing_moves_when_one_record_cannot(team, db):
    first = draft(team.doctor, GOOD)
    second = draft(team.doctor, {"treatment_date": "2026-09-01"})
    assert move(team.doctor, "submit", "draft").status_code == 422
    assert move(team.doctor, "submit", "draft", versions={first["id"]: first["row_version"]}).status_code == 409
    assert {r["status"] for r in rows(team.doctor)} == {"draft"}
    with db.begin() as s:
        record = s.get(Record, uuid.UUID(second["id"]))
        record.field_values = GOOD
        record.extraction = {"conflicts": [{"field": "treatment_intent", "value": "palliative", "record_id": first["id"]}]}
    refused = move(team.doctor, "submit", "draft")
    assert refused.status_code == 422 and "conflict" in refused.json()["detail"]
    assert {r["status"] for r in rows(team.doctor)} == {"draft"}


def test_sending_waits_for_reading(ai_doctor, upload):
    upload(ai_doctor, pages=(PHOTO,))
    assert move(ai_doctor, "submit", "draft").status_code == 409


def test_grouping_rules():
    pages = [PageInfo(1, "prescription", "2026-10-01"), PageInfo(2, "clinic note"), PageInfo(3, "imaging report", "2026-10-01"), PageInfo(4, read=False)]
    assert group_by_rules(pages) == [[1, 2], [3, 4]]
    assert checked_groups({"documents": [{"pages": [2]}, {"pages": [1]}]}, 2) == [[1], [2]]
    assert checked_groups({"documents": [{"pages": [1]}]}, 2) is None


PAGES = {
    1: ("prescription", {"document_date": "2026-10-01", "age_years": 60}, "LATER visit"),
    2: ("imaging report", {"document_date": "2026-08-01", "modality": "CT"}, "EARLIER scan"),
    3: ("imaging report", {"impression": "Mass."}, "EARLIER continued"),
}


def reply(body):
    return httpx.Response(200, json={"stopReason": "end_turn", "output": {"message": {"content": [{"text": json.dumps(body)}]}}})


def reader(groups, charts):
    def handler(request):
        text = json.loads(request.content)["messages"][0]["content"][0]["text"]
        if m := re.search(r"This is page (\d) of", text):
            kind, form, words = PAGES[int(m[1])]
            return reply({"form": form, "extracted_text": words, "document_kind": kind})
        if "Group the pages" in text:
            return reply({"documents": groups}) if groups else httpx.Response(500)
        if "Fill the patient's chart" in text:
            charts.append(text.split("--- TEXT ---")[1])
            return reply({"toxicity_outcome": {"vital_status": "alive"}})
        return reply({"form": {}})

    return Engines(ocr=None, vlm=BedrockVlmClient("eu-north-1", api_key="k", transport=httpx.MockTransport(handler), sleep=lambda _: None))


def test_an_upload_is_split_into_its_documents(db, ai_settings, ai_doctor, upload):
    for n, groups in enumerate(([{"pages": [1]}, {"pages": [2, 3]}], None, [{"pages": [1, 2, 3]}])):
        charts: list[str] = []
        reg = f"RC7{n}"
        created = upload(ai_doctor, template_key="patient_documents", reg_no=reg, pages=(PHOTO, PHOTO, PHOTO)).json()
        assert run_once(db, ai_settings, reader(groups, charts)) == "done"
        assert len(charts) == 2 and "EARLIER" not in charts[0] and "LATER" not in charts[1]
        found = ai_doctor.get(f"/api/patients/{reg}").json()["records"]
        docs = {r["document_kind"]: ai_doctor.get(f"/api/records/{r['id']}").json() for r in found if r["template_key"] == "patient_documents"}
        assert docs["prescription"]["id"] == created["id"] and len(docs["prescription"]["files"]) == 1
        scan = docs["imaging report"]
        assert scan["values"]["impression"] == "Mass." and scan["status"] == "draft"
        assert [f["page_no"] for f in scan["files"]] == [1, 2]
        assert ai_doctor.get(f"/api/files/{scan['files'][1]['id']}").status_code == 200
        assert [r["document_date"] for r in found if r["template_key"] == "toxicity_outcome"] == ["2026-08-01", "2026-10-01"]
