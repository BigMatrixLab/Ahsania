"""Reading page by page inside the worker: progress, staying alive, stopping early, warnings, and reading again."""

import json
import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select, text

from capture.clock import utcnow
from capture.db.models import Job, Record
from capture.extraction.bedrock_vlm import BedrockVlmClient
from capture.jobqueue import claim_next, report_page
from capture.worker.process import Engines
from constants import PHOTO
from fakes import run_once

SECRET = "Rahim Uddin 01712345678"
REPORT = {"modality": "CT", "study_date": "2026-09-01", "impression": "Suspicious for malignancy."}


def answer(form, page_text="CT CHEST"):
    content = json.dumps({"form": form, "unclear_fields": [], "extracted_text": page_text})
    return httpx.Response(200, json={"stopReason": "end_turn", "output": {"message": {"content": [{"text": content}]}}})


def bedrock(handler) -> Engines:
    client = BedrockVlmClient("eu-north-1", api_key="k", transport=httpx.MockTransport(handler), sleep=lambda _: None)
    return Engines(ocr=None, vlm=client)


BROKEN = bedrock(lambda request: httpx.Response(500, text=SECRET))


def fail_reading(db, settings) -> None:
    now = utcnow()
    outcomes = [run_once(db, settings, BROKEN, now=now + timedelta(minutes=5 * i)) for i in range(3)]
    assert outcomes == ["retry", "retry", "failed"]


def act(client, record, action="read_again"):
    return client.post(f"/api/records/{record['id']}/transition", json={"action": action, "row_version": record["row_version"]})


def test_progress_is_shown_while_reading(db, ai_settings, ai_doctor, upload):
    body = upload(ai_doctor, pages=(PHOTO, PHOTO, PHOTO)).json()
    assert body["pages_read"] == 0
    seen = []

    def handler(request):
        seen.append(ai_doctor.get(f"/api/records/{body['id']}").json()["pages_read"])
        return answer(REPORT)

    assert run_once(db, ai_settings, bedrock(handler)) == "done"
    assert seen[:3] == [0, 1, 2]


def test_a_reported_page_keeps_the_job_from_another_worker(db, ai_doctor, upload):
    upload(ai_doctor, pages=(PHOTO, PHOTO))
    start = utcnow()
    with db.begin() as s:
        claimed = claim_next(s, "slow", start)
    with db.begin() as s:
        assert report_page(s, claimed, 1, start + timedelta(minutes=8))
    with db.begin() as s:
        assert claim_next(s, "other", start + timedelta(minutes=12)) is None
    with db.begin() as s:
        assert claim_next(s, "other", start + timedelta(minutes=19)) is not None
        assert s.scalar(select(Job.pages_read)) == 0  # the new attempt starts over
    with db.begin() as s:
        assert not report_page(s, claimed, 2, start + timedelta(minutes=19))


def test_filling_by_hand_stops_the_reading_after_the_current_page(db, ai_settings, ai_doctor, upload):
    body = upload(ai_doctor, pages=(PHOTO, PHOTO, PHOTO)).json()
    calls = []

    def handler(request):
        calls.append(1)
        assert act(ai_doctor, body, "fill_by_hand").status_code == 200
        return answer(REPORT)

    assert run_once(db, ai_settings, bedrock(handler)) == "dropped"
    assert len(calls) == 1
    record = ai_doctor.get(f"/api/records/{body['id']}").json()
    assert (record["status"], record["extraction_status"], record["values"]) == ("draft", "skipped", {})


def test_warnings_reach_the_doctor_and_page_text_is_not_kept(db, ai_settings, ai_doctor, upload, caplog):
    body = upload(ai_doctor, pages=(PHOTO, PHOTO)).json()
    replies = [answer(REPORT, SECRET), answer({"modality": "MRI"}, SECRET), answer({})]
    with caplog.at_level("DEBUG"):
        assert run_once(db, ai_settings, bedrock(lambda request: replies.pop(0))) == "done"
    record = ai_doctor.get(f"/api/records/{body['id']}").json()
    assert record["extraction"]["warnings"] == [{"type": "pages_differ", "pages": [1, 2], "field": "modality"}]
    assert record["values"]["modality"] == "CT"
    assert record["extraction"]["fields"]["modality"]["colour"] == "amber"
    assert record["extraction"]["fields"]["impression"]["colour"] == "green"
    with db() as s:
        stored = " ".join(str(row) for table in ("records", "jobs", "review_events") for row in s.execute(text(f"SELECT * FROM {table}")))
    assert "Rahim" not in stored and "Rahim" not in caplog.text


def test_a_failed_reading_can_be_tried_again(db, ai_settings, ai_doctor, upload):
    body = upload(ai_doctor, pages=(PHOTO,)).json()
    fail_reading(db, ai_settings)
    failed = ai_doctor.get(f"/api/records/{body['id']}").json()
    assert (failed["status"], failed["extraction_status"]) == ("draft", "failed")
    again = act(ai_doctor, failed)
    assert again.status_code == 200, again.text
    assert (again.json()["status"], again.json()["extraction_status"]) == ("processing", "pending")
    assert again.json()["events"][-1]["action"] == "read_again"
    assert run_once(db, ai_settings, bedrock(lambda request: answer(REPORT))) == "done"
    with db() as s:
        assert s.get(Record, uuid.UUID(body["id"])).field_values["modality"] == "CT"


def test_reading_again_never_overwrites_what_was_typed(db, ai_settings, ai_doctor, upload):
    body = upload(ai_doctor, pages=(PHOTO,)).json()
    fail_reading(db, ai_settings)
    failed = ai_doctor.get(f"/api/records/{body['id']}").json()
    url = f"/api/records/{body['id']}/values"
    blank = ai_doctor.patch(url, json={"row_version": failed["row_version"], "values": {"modality": None, "lesions": [], "impression": " "}}).json()
    typed = ai_doctor.patch(url, json={"row_version": blank["row_version"], "values": {"contrast": False}}).json()
    refused = act(ai_doctor, typed)
    assert refused.status_code == 409 and "empty form" in refused.json()["detail"]
    cleared = ai_doctor.patch(url, json={"row_version": typed["row_version"], "values": {"contrast": None}}).json()
    assert act(ai_doctor, cleared).status_code == 200


def test_a_photo_saved_to_fill_by_hand_can_be_read_while_the_form_is_empty(db, ai_doctor, upload):
    body = upload(ai_doctor, pages=(PHOTO,), fill_by_hand=True).json()
    assert (body["status"], body["extraction_status"]) == ("draft", "skipped")
    again = act(ai_doctor, body)
    assert again.status_code == 200, again.text
    assert (again.json()["status"], again.json()["extraction_status"]) == ("processing", "pending")


def test_a_reading_still_in_progress_cannot_be_started_again(db, ai_doctor, upload):
    body = upload(ai_doctor, pages=(PHOTO,)).json()
    assert body["status"] == "processing"
    assert act(ai_doctor, body).status_code == 409


def test_the_admin_cannot_have_it_read_again(db, ai_app, ai_settings, ai_doctor, upload, make_user, login_as):
    body = upload(ai_doctor, pages=(PHOTO,)).json()
    fail_reading(db, ai_settings)
    failed = ai_doctor.get(f"/api/records/{body['id']}").json()
    assert act(login_as(make_user("admin"), on_app=ai_app), failed).status_code == 403


def test_reading_again_needs_a_server_that_reads(db, app, ai_settings, ai_doctor, upload, make_user, login_as):
    body = upload(ai_doctor, pages=(PHOTO,)).json()
    fail_reading(db, ai_settings)
    failed = ai_doctor.get(f"/api/records/{body['id']}").json()
    refused = act(login_as(make_user("doctor"), on_app=app), failed)
    assert refused.status_code == 409 and "switched off" in refused.json()["detail"]
