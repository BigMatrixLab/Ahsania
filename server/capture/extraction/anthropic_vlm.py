"""Claude's Messages API as the vision model: reads a photographed prescription or report into the form's JSON.

The form's JSON schema becomes a tool the model must call, so the answer is always the form's own shape. Claude gives
no token probabilities, so the model also lists the fields it found hard to read (handwriting, smudges, guesses);
those become amber ("please check") and the rest green, as a coarse stand-in for the logprob confidence. The doctor
still checks every record, then an admin approves it.

The photographed page leaves the server for the provider. Switch this on (CAPTURE_VLM_PROVIDER=anthropic) only with
the hospital's written agreement, because prescriptions carry the patient's name and the app does not remove it.
"""

import base64
import json

import httpx

from capture.extraction.schema import SYSTEM_PROMPT, json_schema_for, prompt_for
from capture.extraction.spans import leaf_spans
from capture.extraction.vlm import ID_PROMPT, ID_SCHEMA, OnPage, VlmAnswer, VlmError, VlmUnavailable, image_for_model, reg_no_from_answer
from capture.formschema.model import TemplateDef

API_VERSION = "2023-06-01"
CLEAR, UNCLEAR = 0.9, 0.5  # what "the model had no doubt" / "the model flagged it" stand for; the amber line is 0.85
FORM_TOOL = "record_form"
ID_TOOL = "record_patient_id"
SELF_REPORT = (
    "Also list in `unclear_fields` the path of every field you were not sure of: hard-to-read handwriting, "
    "smudged or cut-off print, an abbreviation you had to interpret, or a value you had to pick between readings. "
    "Use the same paths as the form, such as `age_years` or `medicines[0].dose`. List nothing for fields you read plainly."
)


def _tool_schema(tpl: TemplateDef) -> dict:
    return {
        "type": "object",
        "properties": {
            "form": json_schema_for(tpl),
            "unclear_fields": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["form", "unclear_fields"],
        "additionalProperties": False,
    }


class AnthropicVlmClient:
    def __init__(
        self,
        url: str,
        model: str,
        *,
        api_key: str,
        timeout: float,
        max_image_side: int,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if not api_key:
            raise ValueError("CAPTURE_VLM_API_KEY is needed for CAPTURE_VLM_PROVIDER=anthropic")
        self.model = model
        self.max_image_side = max_image_side
        self._http = httpx.Client(
            base_url=url.rstrip("/"),
            timeout=timeout,
            transport=transport,
            headers={"x-api-key": api_key, "anthropic-version": API_VERSION},
        )

    def _image(self, page: bytes) -> dict:
        data = base64.b64encode(image_for_model(page, self.max_image_side)).decode("ascii")
        return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": data}}

    def request_body(self, tpl: TemplateDef, pages: list[bytes]) -> dict:
        return {
            "model": self.model,
            "max_tokens": 4096,
            "system": SYSTEM_PROMPT,
            "messages": [
                {"role": "user", "content": [*(self._image(p) for p in pages), {"type": "text", "text": prompt_for(tpl) + "\n" + SELF_REPORT}]}
            ],
            "tools": [{"name": FORM_TOOL, "description": "Record what the document says in the form.", "input_schema": _tool_schema(tpl)}],
            "tool_choice": {"type": "tool", "name": FORM_TOOL},
        }

    def _call(self, body: dict, tool: str) -> dict:
        try:
            response = self._http.post("/v1/messages", json=body)
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as e:
            raise VlmUnavailable(f"model API unreachable ({type(e).__name__})") from None
        except httpx.TimeoutException:
            raise VlmError("the model API took too long to answer") from None
        if response.status_code in (429, 502, 503, 504, 529):
            raise VlmUnavailable(f"model API busy or down ({response.status_code})")
        if response.status_code != 200:
            raise VlmError(f"model API answered {response.status_code}")
        try:
            answer = response.json()
            blocks = answer["content"]
        except (ValueError, KeyError, TypeError):
            raise VlmError("the model API's answer was not understood") from None
        if answer.get("stop_reason") == "max_tokens":
            raise VlmError("the model's answer was cut off")
        for block in blocks:
            if isinstance(block, dict) and block.get("type") == "tool_use" and block.get("name") == tool and isinstance(block.get("input"), dict):
                return block["input"]
        raise VlmError("the model did not fill in the form")

    def extract(self, tpl: TemplateDef, pages: list[bytes], on_page: OnPage | None = None) -> VlmAnswer:
        """All pages go in one request, so there is no progress to report to `on_page`."""
        result = self._call(self.request_body(tpl, pages), FORM_TOOL)
        form = result.get("form")
        if not isinstance(form, dict):
            raise VlmError("the model's form was missing")
        text = json.dumps(form, ensure_ascii=False, allow_nan=False)
        unclear = {u for u in result.get("unclear_fields", []) if isinstance(u, str)}
        confidences = {path: (UNCLEAR if path in unclear else CLEAR) for path in leaf_spans(text)}
        return VlmAnswer(text=text, tokens=None, model=self.model, confidences=confidences)

    def read_reg_no(self, page: bytes) -> str | None:
        body = {
            "model": self.model,
            "max_tokens": 100,
            "system": SYSTEM_PROMPT,
            "messages": [{"role": "user", "content": [self._image(page), {"type": "text", "text": ID_PROMPT}]}],
            "tools": [{"name": ID_TOOL, "description": "Record the patient's RC number.", "input_schema": ID_SCHEMA}],
            "tool_choice": {"type": "tool", "name": ID_TOOL},
        }
        return reg_no_from_answer(json.dumps(self._call(body, ID_TOOL)))

    def close(self) -> None:
        self._http.close()
