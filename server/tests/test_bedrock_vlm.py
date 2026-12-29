"""Claude on Amazon Bedrock: request shape, page-by-page reading, retries, busy service, patient ID."""

import base64
import json

import httpx
import pytest
import yaml

from capture.extraction.bedrock_vlm import DEFAULT_IMAGE_SIDE, DEFAULT_MODEL, BedrockVlmClient
from capture.extraction.page_merge import CLEAR, PAGE_CUT_OFF, PAGE_NOT_READ, UNCLEAR
from capture.extraction.vlm import VlmError, VlmUnavailable, client_from_settings
from capture.formschema.model import TemplateDef
from capture.worker.engines import needs_ocr
from constants import PHOTO, TEMPLATES_DIR

PRESCRIPTION = TemplateDef.model_validate(yaml.safe_load((TEMPLATES_DIR / "prescription.yaml").read_text(encoding="utf-8")))
MEDICINE = {"name": "Tab. A", "dose": "1+0+1"}


def says(text, stop="end_turn"):
    return httpx.Response(200, json={"stopReason": stop, "output": {"message": {"content": [{"text": text}]}}, "usage": {}})


def page(form, unclear=(), text="Rx"):
    return says(json.dumps({"form": form, "unclear_fields": list(unclear), "extracted_text": text}))


class Bedrock:
    """Answers each call with the next response, and keeps the requests and the waits."""

    def __init__(self, *responses):
        self.responses, self.requests, self.waits = list(responses), [], []
        self.client = BedrockVlmClient("eu-north-1", api_key="k-123", transport=httpx.MockTransport(self._answer), sleep=self.waits.append)

    def _answer(self, request):
        self.requests.append(request)
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response

    def bodies(self):
        return [json.loads(r.content) for r in self.requests]


def test_the_request_is_rxclouds_converse_call():
    bedrock = Bedrock(page({"age_years": 56}))
    bedrock.client.extract(PRESCRIPTION, [PHOTO])
    request, body = bedrock.requests[0], bedrock.bodies()[0]
    assert str(request.url) == f"https://bedrock-runtime.eu-north-1.amazonaws.com/model/{DEFAULT_MODEL.replace(':', '%3A')}/converse"
    assert request.headers["authorization"] == "Bearer k-123"
    assert body["inferenceConfig"] == {"maxTokens": 16000, "temperature": 0}
    text, image = body["messages"][0]["content"]
    assert image["image"]["format"] == "jpeg" and base64.b64decode(image["image"]["source"]["bytes"]) == PHOTO
    assert "never copy them" in text["text"] and "page 1 of 1" in text["text"] and "[?]" in text["text"]
    assert "valid JSON" in body["system"][0]["text"]


def test_one_page_is_one_call_with_unclear_fields_marked():
    bedrock = Bedrock(page({"age_years": 56, "sex": "male", "medicines": [MEDICINE]}, ["sex", "medicines[0].dose", 7]))
    answer = bedrock.client.extract(PRESCRIPTION, [PHOTO])
    assert json.loads(answer.text) == {"age_years": 56, "sex": "male", "medicines": [MEDICINE]}
    assert answer.confidences == {"age_years": CLEAR, "sex": UNCLEAR, "medicines[0].name": CLEAR, "medicines[0].dose": UNCLEAR}
    assert (answer.model, answer.tokens, answer.warnings, len(bedrock.requests)) == (DEFAULT_MODEL, None, [], 1)
    assert answer.page_text == "--- Page 1 ---\nRx"


def test_an_answer_in_a_code_fence_is_understood():
    bedrock = Bedrock(says('```json\n{"form": {"age_years": 56}, "unclear_fields": [], "extracted_text": ""}\n```'))
    assert json.loads(bedrock.client.extract(PRESCRIPTION, [PHOTO]).text) == {"age_years": 56}


def test_a_sentence_before_the_answer_and_form_paths_are_understood():
    """As Claude really answered on a made-up film: its doubt about the date must reach the doctor."""
    real = says(
        "The date format here is ambiguous, so I'll read {it} day first.\n\n"
        '{"form": {"age_years": 56, "sex": "male"}, "unclear_fields": ["form.age_years"], "extracted_text": ["Age 56", "M"]}'
    )
    answer = Bedrock(real).client.extract(PRESCRIPTION, [PHOTO])
    assert answer.confidences == {"age_years": UNCLEAR, "sex": CLEAR}


def test_page_text_given_as_lines_still_feeds_the_second_look():
    lines = says(json.dumps({"form": {}, "unclear_fields": [], "extracted_text": ["Age 56", "Male"]}))
    bedrock = Bedrock(lines, page({}, text=""), says('{"form": {"sex": "male"}}'))
    assert json.loads(bedrock.client.extract(PRESCRIPTION, [PHOTO, PHOTO]).text) == {"sex": "male"}
    assert "Age 56\nMale" in bedrock.bodies()[2]["messages"][0]["content"][0]["text"]


def test_each_page_is_read_alone_then_the_text_fills_the_blanks():
    bedrock = Bedrock(page({"age_years": 56}, text="Age 56"), page({"medicines": [MEDICINE]}, text="Tab. A"), says(json.dumps({"form": {"sex": "male", "age_years": 99}})))
    done = []
    answer = bedrock.client.extract(PRESCRIPTION, [PHOTO, PHOTO], done.append)
    assert json.loads(answer.text) == {"age_years": 56, "medicines": [MEDICINE], "sex": "male"}
    assert answer.confidences["sex"] == UNCLEAR
    assert done == [1, 2]
    first, second, look_again = (b["messages"][0]["content"] for b in bedrock.bodies())
    assert len(first) == len(second) == 2 and "page 2 of 2" in second[0]["text"]
    assert len(look_again) == 1 and "Age 56" in look_again[0]["text"] and "Tab. A" in look_again[0]["text"]
    assert "- age_years" not in look_again[0]["text"]  # only the blank fields are asked for


def test_a_failed_second_look_leaves_the_blanks():
    bedrock = Bedrock(page({"age_years": 56}), page({}), httpx.Response(500))
    answer = bedrock.client.extract(PRESCRIPTION, [PHOTO, PHOTO])
    assert json.loads(answer.text) == {"age_years": 56} and answer.warnings == []


def test_a_page_gets_a_second_try():
    bedrock = Bedrock(says("I think it is a prescription"), page({"age_years": 56}))
    answer = bedrock.client.extract(PRESCRIPTION, [PHOTO])
    assert json.loads(answer.text) == {"age_years": 56} and answer.warnings == []


def test_an_unreadable_page_becomes_a_warning_and_the_others_are_kept():
    bedrock = Bedrock(page({"age_years": 56}, text=""), says("no"), httpx.Response(500))
    answer = bedrock.client.extract(PRESCRIPTION, [PHOTO, PHOTO])
    assert json.loads(answer.text) == {"age_years": 56}
    assert answer.warnings == [{"type": PAGE_NOT_READ, "pages": [2], "field": None}]


def test_the_form_is_kept_when_only_the_text_after_it_was_cut_off():
    cut = says('{"form": {"age_years": 56}, "unclear_fields": [], "extracted_text": "Rx Tab', stop="max_tokens")
    answer = Bedrock(cut, cut).client.extract(PRESCRIPTION, [PHOTO])
    assert json.loads(answer.text) == {"age_years": 56}
    assert answer.warnings == [{"type": PAGE_CUT_OFF, "pages": [1], "field": None}]


@pytest.mark.parametrize(
    ("bad", "message"),
    [
        (says("not json"), "not JSON"),
        (says('{"form": {"age_years": NaN}}'), "not JSON"),
        (says('{"age_years": 56}'), "form was missing"),
        (says('{"form": {"age_ye', stop="max_tokens"), "cut off"),
        (httpx.Response(400, text="Patient Name: Rahim"), "answered 400$"),
        (httpx.Response(200, text="oops"), "not understood"),
        (httpx.ReadTimeout("slow"), "too long"),
    ],
)
def test_when_no_page_can_be_read_the_attempt_fails(bad, message):
    with pytest.raises(VlmError, match=message):
        Bedrock(bad, bad).client.extract(PRESCRIPTION, [PHOTO])


@pytest.mark.parametrize("status", [401, 403, 404])
def test_a_refused_key_or_model_stops_at_once(status):
    bedrock = Bedrock(httpx.Response(status))
    with pytest.raises(VlmError, match="refused"):
        bedrock.client.extract(PRESCRIPTION, [PHOTO, PHOTO])
    assert len(bedrock.requests) == 1


@pytest.mark.parametrize("busy", [httpx.Response(429), httpx.Response(503), httpx.ConnectError("no route")])
def test_a_busy_service_is_tried_again_and_then_keeps_the_job_waiting(busy):
    recovered = Bedrock(busy, page({"age_years": 56}))
    assert json.loads(recovered.client.extract(PRESCRIPTION, [PHOTO]).text) == {"age_years": 56}
    assert recovered.waits == [2.0]
    with pytest.raises(VlmUnavailable):
        Bedrock(busy, busy, busy).client.extract(PRESCRIPTION, [PHOTO])


def test_a_service_that_turns_busy_partway_uses_an_attempt():
    """Otherwise a long document could be re-read, and paid for, without end."""
    busy = httpx.Response(429)
    with pytest.raises(VlmError, match="after 1 of 2 pages"):
        Bedrock(page({}), busy, busy, busy).client.extract(PRESCRIPTION, [PHOTO, PHOTO])


def test_chart_reading_uses_the_page_text_and_asks_for_every_chart_form():
    chart = {
        "import_patient": {"age_years": 56, "sex": "male"},
        "treatment": {"chemotherapy": True},
        "toxicity_outcome": {"vital_status": "alive"},
    }
    bedrock = Bedrock(says(json.dumps(chart)))
    templates = [
        TemplateDef.model_validate(yaml.safe_load((TEMPLATES_DIR / f"{key}.yaml").read_text(encoding="utf-8")))
        for key in ("import_patient", "treatment", "toxicity_outcome")
    ]
    assert bedrock.client.chart_from_text(templates, "Age 56. Male. Carboplatin. Alive.") == chart
    prompt = bedrock.bodies()[0]["messages"][0]["content"][0]["text"]
    assert "import_patient" in prompt and "treatment" in prompt and "toxicity_outcome" in prompt
    assert "Age 56" in prompt
    assert "image" not in bedrock.bodies()[0]["messages"][0]["content"][0]


@pytest.mark.parametrize(("written", "expected"), [("RC12345", "RC12345"), ("Reg: RC-77", "RC77"), (None, None)])
def test_the_patient_id_is_read(written, expected):
    bedrock = Bedrock(says(json.dumps({"reg_no": written})))
    assert bedrock.client.read_reg_no(PHOTO) == expected
    assert bedrock.bodies()[0]["inferenceConfig"]["maxTokens"] == 100


def test_settings_pick_bedrock_with_rxclouds_defaults(settings):
    bedrock = settings.model_copy(update={"reader": "vlm", "vlm_provider": "bedrock", "vlm_api_key": "k"})
    client = client_from_settings(bedrock)
    assert isinstance(client, BedrockVlmClient)
    assert (client.model, client.max_image_side) == (DEFAULT_MODEL, DEFAULT_IMAGE_SIDE) == ("eu.anthropic.claude-sonnet-4-6", 2048)
    assert client_from_settings(bedrock.model_copy(update={"vlm_model": "other"})).model == "other"
    assert not needs_ocr(bedrock)
    with pytest.raises(ValueError, match="CAPTURE_VLM_API_KEY"):
        client_from_settings(bedrock.model_copy(update={"vlm_api_key": ""}))
    with pytest.raises(ValueError, match="CAPTURE_BEDROCK_REGION"):
        client_from_settings(bedrock.model_copy(update={"bedrock_region": "evil.example/"}))
