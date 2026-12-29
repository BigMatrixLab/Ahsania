"""Clients for the vision-language model that fills forms from photos (spec §3).

`VlmClient` speaks the OpenAI-compatible chat API (self-hosted vLLM, or a hosted service). `AnthropicVlmClient`, in
anthropic_vlm.py, speaks Claude's Messages API. `BedrockVlmClient`, in bedrock_vlm.py, speaks Amazon Bedrock and reads
page by page like RxCloud. All give the same two answers: a filled form (`extract`) and the patient's RC number from one
page (`read_reg_no`), so the rest of the app does not care which one is behind them.
"""

import base64
import io
import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx
from PIL import Image

from capture.config import Settings
from capture.extraction.schema import SYSTEM_PROMPT, json_schema_for, prompt_for
from capture.extraction.spans import Token
from capture.formschema.model import TemplateDef


class VlmUnavailable(Exception):
    """The model server cannot be reached or is overloaded. The job waits; it does not use up an attempt."""


class VlmError(Exception):
    """The model server answered, but not with a usable result. The job uses up an attempt."""


# Called after each page with how many pages are done. It may raise to stop the reading (see capture.worker.process).
OnPage = Callable[[int], None]


@dataclass(frozen=True)
class VlmAnswer:
    text: str
    tokens: list[Token] | None
    model: str
    # Per-field confidence when the provider has no token probabilities and the model reported unclear fields itself.
    confidences: dict[str, float] | None = None
    # What the doctor should check against the photo: {"type", "pages", "field"} (page_merge.py), never page text.
    warnings: list[dict[str, Any]] = field(default_factory=list)
    # Page text kept only for the chart fill that follows this read. Never stored.
    page_text: str = ""
    # What kind of document this is, from capture.extraction.split.KINDS.
    kind: str | None = None


class VisionModel(Protocol):
    model: str

    def extract(self, tpl: TemplateDef, pages: list[bytes], on_page: OnPage | None = None) -> "VlmAnswer": ...

    def read_reg_no(self, page: bytes) -> str | None: ...


ID_PROMPT = (
    "This is a photo of one page of a hospital document. Find the patient's hospital registration number, "
    "which is the letters RC followed by digits (for example RC12345). Return it exactly as written, or null if the "
    "page has none. Do not return anything else."
)
ID_SCHEMA = {
    "type": "object",
    "properties": {"reg_no": {"anyOf": [{"type": "string"}, {"type": "null"}]}},
    "required": ["reg_no"],
    "additionalProperties": False,
}
_RC = re.compile(r"R\s?C\s*[-:.]?\s*([0-9]{1,30})(?![0-9A-Za-z])", re.IGNORECASE)


def reg_no_from_answer(text: str) -> str | None:
    """The RC number in the model's JSON answer, normalised like the server does; None when the page had none."""
    try:
        raw = json.loads(text).get("reg_no")
    except (ValueError, AttributeError):
        raise VlmError("the model's answer was not JSON") from None
    if not isinstance(raw, str):
        return None
    match = _RC.search(raw)
    return "RC" + match.group(1) if match else None


def image_for_model(data: bytes, max_side: int) -> bytes:
    """The page as JPEG with its long side at most max_side pixels (fewer image tokens, same text)."""
    with Image.open(io.BytesIO(data)) as image:
        if max(image.size) <= max_side:
            return data
        picture = image.convert("RGB")
    picture.thumbnail((max_side, max_side))
    out = io.BytesIO()
    picture.save(out, format="JPEG", quality=90)
    return out.getvalue()


def _tokens(logprobs: dict | None) -> list[Token] | None:
    content = (logprobs or {}).get("content")
    if not content:
        return None
    return [
        Token(bytes(entry["bytes"]) if entry.get("bytes") is not None else entry["token"].encode("utf-8"), float(entry["logprob"]))
        for entry in content
    ]


class VlmClient:
    def __init__(
        self,
        url: str,
        model: str,
        *,
        timeout: float,
        max_image_side: int,
        api_key: str = "",
        logprobs: bool = True,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.model = model
        self.max_image_side = max_image_side
        self.logprobs = logprobs
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        self._http = httpx.Client(base_url=url.rstrip("/"), timeout=timeout, transport=transport, headers=headers)

    def request_body(self, tpl: TemplateDef, pages: list[bytes]) -> dict:
        images = [
            {
                "type": "image_url",
                "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(image_for_model(page, self.max_image_side)).decode("ascii")},
            }
            for page in pages
        ]
        return {
            "model": self.model,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": [{"type": "text", "text": prompt_for(tpl)}, *images]},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": tpl.key, "schema": json_schema_for(tpl), "strict": True},
            },
            "temperature": 0,
            **({"logprobs": True} if self.logprobs else {}),
            "max_tokens": 4096,
        }

    def _post(self, body: dict) -> dict:
        try:
            response = self._http.post("/chat/completions", json=body)
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as e:
            raise VlmUnavailable(f"model server unreachable ({type(e).__name__})") from None
        except httpx.TimeoutException:
            raise VlmError("the model server took too long to answer") from None
        if response.status_code in (429, 502, 503, 504, 529):
            raise VlmUnavailable(f"model server busy or down ({response.status_code})")
        if response.status_code != 200:
            raise VlmError(f"model server answered {response.status_code}")
        try:
            return response.json()["choices"][0]
        except (ValueError, KeyError, IndexError, TypeError):
            raise VlmError("the model server's answer was not understood") from None

    def extract(self, tpl: TemplateDef, pages: list[bytes], on_page: OnPage | None = None) -> VlmAnswer:
        """All pages go in one request, so there is no progress to report to `on_page`."""
        choice = self._post(self.request_body(tpl, pages))
        text = (choice.get("message") or {}).get("content")
        if choice.get("finish_reason") == "length" or not isinstance(text, str):
            raise VlmError("the model's answer was cut off")
        return VlmAnswer(text=text, tokens=_tokens(choice.get("logprobs")), model=self.model)

    def read_reg_no(self, page: bytes) -> str | None:
        image = "data:image/jpeg;base64," + base64.b64encode(image_for_model(page, self.max_image_side)).decode("ascii")
        body = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": [{"type": "text", "text": ID_PROMPT}, {"type": "image_url", "image_url": {"url": image}}]},
            ],
            "response_format": {"type": "json_schema", "json_schema": {"name": "patient_id", "schema": ID_SCHEMA, "strict": True}},
            "temperature": 0,
            "max_tokens": 100,
        }
        text = (self._post(body).get("message") or {}).get("content")
        return reg_no_from_answer(text) if isinstance(text, str) else None

    def close(self) -> None:
        self._http.close()


def client_from_settings(settings: Settings, transport: httpx.BaseTransport | None = None) -> VisionModel:
    if settings.vlm_provider == "anthropic":
        from capture.extraction.anthropic_vlm import AnthropicVlmClient

        return AnthropicVlmClient(
            settings.vlm_url if "127.0.0.1" not in settings.vlm_url else "https://api.anthropic.com",
            settings.vlm_model,
            api_key=settings.vlm_api_key,
            timeout=settings.vlm_timeout_s,
            max_image_side=settings.vlm_max_image_side,
            transport=transport,
        )
    if settings.vlm_provider == "bedrock":
        from capture.extraction.bedrock_vlm import DEFAULT_IMAGE_SIDE, DEFAULT_MODEL, DEFAULT_TIMEOUT_S, BedrockVlmClient

        chosen = settings.model_fields_set  # the general defaults suit a self-hosted model; Bedrock has RxCloud's
        return BedrockVlmClient(
            settings.bedrock_region,
            settings.vlm_model if "vlm_model" in chosen else DEFAULT_MODEL,
            api_key=settings.vlm_api_key,
            timeout=settings.vlm_timeout_s if "vlm_timeout_s" in chosen else DEFAULT_TIMEOUT_S,
            max_image_side=settings.vlm_max_image_side if "vlm_max_image_side" in chosen else DEFAULT_IMAGE_SIDE,
            transport=transport,
        )
    if settings.vlm_provider != "openai":
        raise ValueError(f"CAPTURE_VLM_PROVIDER must be 'openai', 'anthropic' or 'bedrock', not {settings.vlm_provider!r}")
    return VlmClient(
        settings.vlm_url,
        settings.vlm_model,
        timeout=settings.vlm_timeout_s,
        max_image_side=settings.vlm_max_image_side,
        api_key=settings.vlm_api_key,
        logprobs=settings.vlm_logprobs,
        transport=transport,
    )
