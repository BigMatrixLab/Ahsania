"""The hosted vision model (Claude's Messages API): request shape, answers, errors, patient ID."""

import base64
import json

import httpx
import pytest
import yaml

from capture.extraction.anthropic_vlm import CLEAR, FORM_TOOL, ID_TOOL, UNCLEAR, AnthropicVlmClient
from capture.extraction.vlm import VlmError, VlmUnavailable, client_from_settings
from capture.formschema.model import TemplateDef
from constants import PHOTO, TEMPLATES_DIR

PRESCRIPTION = TemplateDef.model_validate(yaml.safe_load((TEMPLATES_DIR / "prescription.yaml").read_text(encoding="utf-8")))


def client(handler) -> AnthropicVlmClient:
    return AnthropicVlmClient("https://api.test", "claude-test", api_key="k-123", timeout=5, max_image_side=1600, transport=httpx.MockTransport(handler))


def tool_answer(name, payload, stop="tool_use"):
    return httpx.Response(200, json={"stop_reason": stop, "content": [{"type": "text", "text": "ok"}, {"type": "tool_use", "id": "t1", "name": name, "input": payload}]})


def test_the_request_forces_the_form_tool_and_carries_the_page_and_key():
    seen = {}

    def handler(request):
        seen["headers"], seen["url"], seen["body"] = request.headers, str(request.url), json.loads(request.content)
        return tool_answer(FORM_TOOL, {"form": {"age_years": 56}, "unclear_fields": []})

    client(handler).extract(PRESCRIPTION, [PHOTO, PHOTO])
    body = seen["body"]
    assert seen["url"] == "https://api.test/v1/messages"
    assert seen["headers"]["x-api-key"] == "k-123" and seen["headers"]["anthropic-version"]
    assert body["model"] == "claude-test"
    assert body["tool_choice"] == {"type": "tool", "name": FORM_TOOL}
    content = body["messages"][0]["content"]
    images = [c for c in content if c["type"] == "image"]
    assert len(images) == 2 and images[0]["source"]["media_type"] == "image/jpeg"
    assert base64.b64decode(images[0]["source"]["data"]) == PHOTO
    text = content[-1]["text"]
    assert "prescription" in text.lower() and "unclear_fields" in text and "never copy them" in text
    schema = body["tools"][0]["input_schema"]
    assert set(schema["properties"]) == {"form", "unclear_fields"}
    assert "age_years" in schema["properties"]["form"]["properties"]
    assert "patient_name" not in schema["properties"]["form"]["properties"]


def test_unclear_fields_become_amber_and_the_rest_green():
    form = {"age_years": 56, "sex": "male", "medicines": [{"name": "Tab. A", "dose": "1+0+1"}]}
    answer = client(lambda r: tool_answer(FORM_TOOL, {"form": form, "unclear_fields": ["sex", "medicines[0].dose", 7]})).extract(PRESCRIPTION, [PHOTO])
    assert json.loads(answer.text) == form
    assert answer.tokens is None and answer.model == "claude-test"
    assert answer.confidences["age_years"] == CLEAR
    assert answer.confidences["sex"] == UNCLEAR
    assert answer.confidences["medicines[0].dose"] == UNCLEAR
    assert answer.confidences["medicines[0].name"] == CLEAR
    assert CLEAR > 0.85 > UNCLEAR  # the default amber line


@pytest.mark.parametrize("status", [429, 502, 503, 529])
def test_a_busy_api_keeps_the_job_waiting(status):
    with pytest.raises(VlmUnavailable):
        client(lambda r: httpx.Response(status)).extract(PRESCRIPTION, [PHOTO])


def test_a_dead_connection_keeps_the_job_waiting():
    def refuse(request):
        raise httpx.ConnectError("no route")

    with pytest.raises(VlmUnavailable):
        client(refuse).extract(PRESCRIPTION, [PHOTO])


@pytest.mark.parametrize("response", [httpx.Response(400), httpx.Response(401), httpx.Response(500), httpx.Response(200, text="not json")])
def test_an_unusable_answer_uses_up_an_attempt(response):
    with pytest.raises(VlmError):
        client(lambda r: response).extract(PRESCRIPTION, [PHOTO])


def test_a_cut_off_or_toolless_answer_is_an_error():
    with pytest.raises(VlmError, match="cut off"):
        client(lambda r: tool_answer(FORM_TOOL, {"form": {}, "unclear_fields": []}, stop="max_tokens")).extract(PRESCRIPTION, [PHOTO])
    with pytest.raises(VlmError, match="did not fill"):
        client(lambda r: httpx.Response(200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": "I cannot"}]})).extract(PRESCRIPTION, [PHOTO])
    with pytest.raises(VlmError, match="form was missing"):
        client(lambda r: tool_answer(FORM_TOOL, {"unclear_fields": []})).extract(PRESCRIPTION, [PHOTO])


@pytest.mark.parametrize(("written", "expected"), [("RC12345", "RC12345"), ("rc 12345", "RC12345"), ("Reg: RC-77", "RC77"), ("12345", None), (None, None)])
def test_the_patient_id_is_read_and_normalised(written, expected):
    seen = {}

    def handler(request):
        seen["body"] = json.loads(request.content)
        return tool_answer(ID_TOOL, {"reg_no": written})

    assert client(handler).read_reg_no(PHOTO) == expected
    assert seen["body"]["tool_choice"]["name"] == ID_TOOL
    assert len(seen["body"]["messages"][0]["content"]) == 2  # one page, one question


def test_settings_pick_the_provider(settings):
    claude = settings.model_copy(update={"reader": "vlm", "vlm_provider": "anthropic", "vlm_api_key": "k", "vlm_model": "claude-test"})
    assert isinstance(client_from_settings(claude), AnthropicVlmClient)
    with pytest.raises(ValueError, match="CAPTURE_VLM_API_KEY"):
        client_from_settings(claude.model_copy(update={"vlm_api_key": ""}))
    with pytest.raises(ValueError, match="'openai', 'anthropic' or 'bedrock'"):
        client_from_settings(claude.model_copy(update={"vlm_provider": "other"}))
