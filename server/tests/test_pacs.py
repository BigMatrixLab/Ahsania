"""Scans from the PACS: the stand-in archive, the HTTP client against the dummy gateway, and the pull."""

import pytest
from fastapi.testclient import TestClient

from capture.jpeg import check_jpeg
from capture.pacs.client import PacsImage, PacsStudy, PacsUnavailable, make_pacs
from capture.pacs.dummy_app import create_dummy_pacs_app
from capture.pacs.http import HttpPacs
from capture.pacs.stub import StubPacs, studies_for
from capture.records.pacs_import import SOURCE, form_for, remove_made_up_scans, upload_id_for

WITH_SCANS = "RC500001"  # a CT and a later chest X-ray
WITHOUT = "RC500005"  # the archive has nothing for this one


def test_the_stub_is_stable_and_serves_real_jpegs():
    studies = studies_for(WITH_SCANS)
    assert [s.modality for s in studies] == ["CR", "CT"]
    assert studies == studies_for(WITH_SCANS)
    assert studies_for(WITHOUT) == []
    for study in studies:
        for image in study.images:
            data = StubPacs().get_image(study.study_id, image.id)
            check_jpeg(data)  # the same test uploaded pages pass
            assert data == StubPacs().get_image(study.study_id, image.id)
    with pytest.raises(PacsUnavailable):
        StubPacs().get_image(studies[0].study_id, "no-such-image")


def test_each_kind_of_study_maps_to_a_form():
    assert form_for(PacsStudy("s", "CT", "2026-01-01")) == ("ct_mri_film_photo", {"modality": "CT"})
    assert form_for(PacsStudy("s", "mr", "2026-01-01")) == ("ct_mri_film_photo", {"modality": "MRI"})
    assert form_for(PacsStudy("s", "CR", "2026-01-01", view="PA")) == ("xray_film_photo", {"view": "PA"})
    assert form_for(PacsStudy("s", "DX", "2026-01-01", view="LL")) == ("xray_film_photo", {"view": "lateral"})
    assert form_for(PacsStudy("s", "DX", "2026-01-01")) == ("xray_film_photo", {})
    assert form_for(PacsStudy("s", "US", "2026-01-01")) is None


def test_the_same_study_always_has_the_same_id():
    assert upload_id_for("RC1", "A") == upload_id_for("RC1", "A")
    assert upload_id_for("RC1", "A") != upload_id_for("RC2", "A")
    assert upload_id_for("RC1", "A") != upload_id_for("RC1", "B")


def gateway(token="tok", send="tok") -> HttpPacs:
    app_client = TestClient(create_dummy_pacs_app(token), base_url="http://pacs.test", headers={"Authorization": f"Bearer {send}"})
    return HttpPacs("", "", 5, client=app_client)


def test_the_http_client_talks_to_the_dummy_gateway_like_the_stub():
    http = gateway()
    assert http.list_studies(WITH_SCANS) == StubPacs().list_studies(WITH_SCANS)
    assert http.list_studies(WITHOUT) == []
    study = http.list_studies(WITH_SCANS)[0]
    assert http.get_image(study.study_id, study.images[0].id) == StubPacs().get_image(study.study_id, study.images[0].id)


def test_a_wrong_token_or_missing_image_is_reported_not_crashed():
    with pytest.raises(PacsUnavailable):
        gateway(send="wrong").list_studies(WITH_SCANS)
    with pytest.raises(PacsUnavailable):
        gateway().get_image("RC500001.1", "9-9")


def test_a_gateway_off_the_agreed_shape_is_reported():
    import httpx

    http = HttpPacs("http://pacs.test", "t", 5, client=httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=[{"nope": 1}])), base_url="http://pacs.test"))
    with pytest.raises(PacsUnavailable, match="agreed shape"):
        http.list_studies(WITH_SCANS)


@pytest.fixture(autouse=True)
def archive(request):
    if "team" in request.fixturenames:
        request.getfixturevalue("app").state.pacs = StubPacs()  # stands in for a real archive


def test_only_a_real_archive_is_connected(team, app, settings):
    assert settings.pacs == "off"
    for value in ("off", "stub"):
        assert make_pacs(settings.model_copy(update={"pacs": value})) is None
    app.state.pacs = None
    body = pull(team.doctor).json()
    assert body["enabled"] is False and body["added"] == 0
    assert team.doctor.get("/api/patients").json() == []


def test_unsent_made_up_scans_are_removed_at_startup(team, app, db, settings, upload):
    pull(team.doctor)
    ct, xray = team.doctor.get(f"/api/patients/{WITH_SCANS}").json()["records"]
    sent = team.doctor.get(f"/api/records/{ct['id']}").json()
    assert team.doctor.post(f"/api/records/{ct['id']}/transition", json={"action": "submit", "row_version": sent["row_version"]}).status_code == 200
    real = upload(team.doctor, template_key="ct_mri_film_photo", reg_no=WITH_SCANS).json()
    app.state.pacs = None
    with TestClient(app):
        pass
    left = {r["id"] for r in team.doctor.get(f"/api/patients/{WITH_SCANS}").json()["records"]}
    assert left == {ct["id"], real["id"]}
    assert not (settings.storage_dir / "records" / xray["id"]).exists()
    assert remove_made_up_scans(db, settings) == 0


def pull(client, rc=WITH_SCANS):
    return client.post(f"/api/patients/{rc}/pacs-pull")


def test_opening_a_patient_brings_in_each_scan_once(team):
    first = pull(team.doctor)
    assert first.status_code == 200
    body = first.json()
    assert (body["studies_at_pacs"], body["added"], body["already_here"], body["failed"]) == (2, 2, 0, 0)

    again = pull(team.doctor).json()
    assert (again["added"], again["already_here"]) == (0, 2)

    patient = team.doctor.get(f"/api/patients/{WITH_SCANS}").json()
    assert sorted(r["template_key"] for r in patient["records"]) == ["ct_mri_film_photo", "xray_film_photo"]
    assert {r["status"] for r in patient["records"]} == {"draft"}


def test_a_brought_in_scan_is_a_normal_draft_with_its_images(team):
    pull(team.doctor)
    summaries = team.doctor.get(f"/api/patients/{WITH_SCANS}").json()["records"]
    ct = next(r for r in summaries if r["template_key"] == "ct_mri_film_photo")
    record = team.doctor.get(f"/api/records/{ct['id']}").json()
    assert record["template"]["version"] == 2
    assert record["values"]["modality"] == "CT" and record["values"]["capture_source"] == SOURCE
    assert record["document_date"] == record["values"]["study_date"]
    assert record["extraction_status"] == "not_applicable" and record["extraction"] is None
    assert len(record["files"]) == 3 and all(f["kind"] == "page" for f in record["files"])
    assert record["events"][0]["action"] == "import" and record["events"][0]["comment"].startswith("From PACS")
    image = team.doctor.get(f"/api/files/{record['files'][0]['id']}")
    assert image.status_code == 200 and image.content[:2] == b"\xff\xd8"
    # a draft the doctor can finish: the CT form needs nothing the PACS could not give
    saved = team.doctor.patch(f"/api/records/{record['id']}/values", json={"row_version": record["row_version"], "values": record["values"]})
    assert saved.status_code == 200


def test_the_x_ray_needs_its_view_from_the_doctor_when_the_pacs_has_none(team):
    pull(team.doctor)
    summaries = team.doctor.get(f"/api/patients/{WITH_SCANS}").json()["records"]
    xray = next(r for r in summaries if r["template_key"] == "xray_film_photo")
    record = team.doctor.get(f"/api/records/{xray['id']}").json()
    assert record["values"]["view"] == "PA"  # the stand-in PACS knows the view


def test_a_patient_with_no_scans_gets_nothing(team):
    body = pull(team.doctor, WITHOUT).json()
    assert (body["studies_at_pacs"], body["added"]) == (0, 0)


def test_a_deleted_scan_stays_deleted(team):
    pull(team.doctor)
    records = team.doctor.get(f"/api/patients/{WITH_SCANS}").json()["records"]
    assert team.doctor.delete(f"/api/records/{records[0]['id']}").status_code == 204
    again = pull(team.doctor).json()
    assert again["added"] == 0 and again["already_here"] == 2


def test_only_doctors_pull_and_ids_must_be_valid(team):
    assert pull(team.admin).status_code == 403
    assert pull(team.doctor, "not-an-id").status_code == 422


def test_an_unreachable_pacs_is_a_503_and_changes_nothing(team, app):
    class Down:
        def list_studies(self, rc):
            raise PacsUnavailable("down")

    app.state.pacs = Down()
    response = pull(team.doctor)
    assert response.status_code == 503 and "PACS" in response.json()["detail"]
    assert team.doctor.get("/api/patients").json() == []


def test_a_study_with_an_unusable_image_is_skipped_and_retried_next_time(team, app):
    class Flaky(StubPacs):
        broken = True

        def get_image(self, study_id, image_id):
            if self.broken and study_id.endswith(".1"):
                raise PacsUnavailable("image missing")
            return super().get_image(study_id, image_id)

    flaky = Flaky()
    app.state.pacs = flaky
    first = pull(team.doctor).json()
    assert (first["added"], first["failed"]) == (1, 1)
    flaky.broken = False
    second = pull(team.doctor).json()
    assert (second["added"], second["already_here"]) == (1, 1)


def test_a_study_of_a_kind_we_have_no_form_for_is_counted(team, app):
    class WithUltrasound(StubPacs):
        def list_studies(self, rc):
            return [*super().list_studies(rc), PacsStudy(f"{rc}.9", "US", "2026-02-01", images=[PacsImage("1")])]

    app.state.pacs = WithUltrasound()
    body = pull(team.doctor).json()
    assert (body["added"], body["unsupported"]) == (2, 1)


def test_the_limit_per_visit_is_respected(team, app, settings):
    app.state.settings = settings.model_copy(update={"pacs_max_studies": 1})
    body = pull(team.doctor).json()
    assert body["added"] == 1
    assert pull(team.doctor).json()["added"] == 1
