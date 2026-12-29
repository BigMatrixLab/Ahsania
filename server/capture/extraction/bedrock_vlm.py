"""Claude on Amazon Bedrock as the vision model, reading documents the way RxCloud does.

Same model, same Converse call and same limits as RxCloud: each page is read on its own, twice if the first answer is
unusable; the pages are joined into one form (page_merge.py); and for a longer document the text of all pages is looked
at once more, only to fill what is still blank. A page that cannot be read becomes a warning, not a failed document.

The page text the model returns is held in memory for that second look and then dropped. It is never stored or logged.

The photographed page leaves the server for Amazon. Switch this on (CAPTURE_VLM_PROVIDER=bedrock) only with the
hospital's written agreement, because the pages carry the patient's name and the app does not remove it.
"""

import base64
import json
import re
import time
from collections.abc import Callable
from dataclasses import replace
from typing import Any
from urllib.parse import quote

import httpx

from capture.extraction.page_merge import PAGE_CUT_OFF, PAGE_NOT_READ, PageForm, blank_fields, fill_gaps, merge_pages, warning
from capture.extraction.split import KINDS, PageInfo, checked_groups, group_by_rules, group_kind, page_info, without_clashes
from capture.extraction.schema import SYSTEM_PROMPT, json_schema_for, prompt_for
from capture.extraction.vlm import ID_PROMPT, OnPage, VlmAnswer, VlmError, VlmUnavailable, image_for_model, reg_no_from_answer
from capture.formschema.model import TemplateDef

DEFAULT_MODEL = "eu.anthropic.claude-sonnet-4-6"
DEFAULT_TIMEOUT_S = 240.0
DEFAULT_IMAGE_SIDE = 2048
MAX_TOKENS = 16000
ID_TIMEOUT_S = 60.0  # the doctor is waiting on the screen for this one
PAGE_TRIES = 2
BUSY = (429, 502, 503, 504)
BUSY_WAITS_S = (2.0, 5.0)  # short, so a page stays well inside the queue's 10-minute silence limit

JSON_ONLY = "Return ONLY valid JSON: no markdown, no explanation. Your reply starts with { and ends with }."
PAGE_RULES = """This is page {page} of {total} of the document. Read this page only.

Return one JSON object with these keys, in this order:
- "form": the fields above, as an object that matches this JSON schema: {schema}
- "unclear_fields": the path of every field you were not sure of (hard-to-read handwriting, smudged or cut-off print, an abbreviation you had to interpret), such as "age_years" or "medicines[0].dose", without "form." in front. Use [] when everything was plain.
- "extracted_text": the text of this page as one string, one line per written line. Leave out the patient's name, phone number, address, national ID and registration number.

Rules:
- Read EVERY row on this page; do not shorten lists.
- Copy text in the language it is written in. Never correct a spelling, a dose or a value.
- Keep repeated medicines or tests as separate rows; never merge them.
- If a word is unclear, write your best reading followed by [?]. Never guess silently.
- Use null or [] for anything this page does not say."""
SPLIT_RULES = """

This upload may hold several separate documents, such as visits on different days and reports. Add two more keys:
- "document_kind": one of {kinds}.
- "continues_previous": true when this page carries on a document begun on an earlier page (it has no heading of its own, or says page 2 or later), false when a document begins here."""
GROUP_RULES = """The {total} pages below come from one upload about one patient. It may be a single document or several.
Group the pages into separate documents. A new visit, prescription or report is its own document, even when it concerns the same illness. A report and a prescription are always separate documents. Pages that carry on the same report or the same visit's prescription stay together, and a blank or unreadable page stays with its neighbour.
Put every page from 1 to {total} in exactly one group. Return one JSON object of the form {{"documents": [{{"pages": [<page numbers>]}}]}}, with one entry per document.

{listing}"""
GAP_RULES = """The document's pages were already read once; these fields were still blank. Below is the text of all pages.
Fill a field only when the text states it. Return one JSON object with the single key "form", an object that matches this JSON schema: {schema}

--- TEXT ---
{text}
--- END ---"""
CHART_RULES = """The text below was already read from one patient document. Fill the patient's chart from it.
The chart has three forms. Look at every field of every form, including fields that only apply after another answer.
Copy a field only when the text states it. Use null when the text does not say it. Do not guess, and do not copy a name, phone number, address or registration number.
Do not write false, or "No", just because the text is silent. A scan report is not a follow-up visit: leave vital status and disease status null unless the text says the patient is alive, dead, or how the disease changed. Leave a date null unless that date is written.
Return one JSON object with these keys: {keys}. Each value is an object matching that form's schema.
{schemas}

--- TEXT ---
{text}
--- END ---"""


class _Refused(VlmError):
    """Bedrock will not serve this key, model or region: trying the other pages would fail the same way."""


class _CutOff(VlmError):
    def __init__(self, text: str) -> None:
        super().__init__("the model's answer was cut off")
        self.text = text


def _no_constants(name: str) -> None:
    raise ValueError(f"{name} is not JSON")


_DECODER = json.JSONDecoder(parse_constant=_no_constants)


def strip_json_fence(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def _from_the_object(raw: str) -> str:
    """The answer from its first JSON object on: the model sometimes explains itself in a sentence before it."""
    text = strip_json_fence(raw)
    start = re.search(r'\{\s*"', text)
    return text[start.start() :] if start else text


def _parse(raw: str) -> dict[str, Any]:
    try:
        answer, _ = _DECODER.raw_decode(_from_the_object(raw))
    except ValueError:
        raise VlmError("the model's answer was not JSON") from None
    if not isinstance(answer, dict) or not isinstance(answer.get("form"), dict):
        raise VlmError("the model's form was missing")
    return answer


def _form_before_the_cut(raw: str) -> dict[str, Any] | None:
    """The form comes first in the answer, so it is often whole even when the text after it was cut off."""
    text = _from_the_object(raw)
    start = re.match(r'\{\s*"form"\s*:\s*', text)
    if start is None:
        return None
    try:
        form, _ = _DECODER.raw_decode(text, start.end())
    except ValueError:
        return None
    return form if isinstance(form, dict) else None


def _unclear_paths(value: Any) -> frozenset[str]:
    """The model writes both "age_years" and "form.age_years"; missing the second would hide its doubt."""
    return frozenset(u.strip().removeprefix("form.") for u in value if isinstance(u, str)) if isinstance(value, list) else frozenset()


def _page_text(value: Any) -> str:
    """One string, or a list with a string per line."""
    lines = value if isinstance(value, list) else [value]
    return "\n".join(line for line in lines if isinstance(line, str))


def _excerpt(text: str) -> str:
    return text if len(text) <= 2400 else f"{text[:1600]}\n...\n{text[-800:]}"


def _schema_text(tpl: TemplateDef) -> str:
    return json.dumps(json_schema_for(tpl), ensure_ascii=False, separators=(",", ":"))


class BedrockVlmClient:
    def __init__(
        self,
        region: str,
        model: str = DEFAULT_MODEL,
        *,
        api_key: str,
        timeout: float = DEFAULT_TIMEOUT_S,
        max_image_side: int = DEFAULT_IMAGE_SIDE,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        if not api_key:
            raise ValueError("CAPTURE_VLM_API_KEY (a Bedrock API key) is needed for CAPTURE_VLM_PROVIDER=bedrock")
        if not re.fullmatch(r"[a-z0-9-]+", region):
            raise ValueError("CAPTURE_BEDROCK_REGION must be an AWS region such as eu-north-1")
        self.model = model
        self.max_image_side = max_image_side
        self._path = f"/model/{quote(model, safe='._-')}/converse"
        self._sleep = sleep
        self._http = httpx.Client(
            base_url=f"https://bedrock-runtime.{region}.amazonaws.com",
            timeout=timeout,
            transport=transport,
            headers={"Authorization": f"Bearer {api_key}"},
        )

    def _image(self, page: bytes) -> dict[str, Any]:
        data = base64.b64encode(image_for_model(page, self.max_image_side)).decode("ascii")
        return {"image": {"format": "jpeg", "source": {"bytes": data}}}

    def _post(self, body: dict[str, Any], timeout: float | None) -> httpx.Response:
        """One call, tried again after short waits while Bedrock is busy."""
        for wait in (*BUSY_WAITS_S, None):
            try:
                response = self._http.post(self._path, json=body, **({"timeout": timeout} if timeout else {}))
                problem = f"Bedrock is busy or down ({response.status_code})" if response.status_code in BUSY else None
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as e:
                problem = f"Bedrock could not be reached ({type(e).__name__})"
            except httpx.TimeoutException:
                raise VlmError("Bedrock took too long to answer") from None
            except httpx.TransportError as e:
                raise VlmError(f"the connection to Bedrock broke ({type(e).__name__})") from None
            if problem is None:
                return response
            if wait is None:
                raise VlmUnavailable(problem)
            self._sleep(wait)
        raise AssertionError("unreachable")

    def _converse(self, content: list[dict[str, Any]], max_tokens: int, timeout: float | None = None) -> str:
        body = {
            "system": [{"text": f"{SYSTEM_PROMPT} {JSON_ONLY}"}],
            "messages": [{"role": "user", "content": content}],
            "inferenceConfig": {"maxTokens": max_tokens, "temperature": 0},
        }
        response = self._post(body, timeout)
        if response.status_code in (401, 403, 404):
            raise _Refused(f"Bedrock refused the key, model or region ({response.status_code})")
        if response.status_code != 200:
            raise VlmError(f"Bedrock answered {response.status_code}")  # never its message: it can quote the request
        try:
            answer = response.json()
            blocks = answer["output"]["message"]["content"]
            text = "\n".join(b["text"] for b in blocks if isinstance(b, dict) and isinstance(b.get("text"), str)).strip()
        except (ValueError, KeyError, TypeError):
            raise VlmError("Bedrock's answer was not understood") from None
        if answer.get("stopReason") == "max_tokens":
            raise _CutOff(text)
        return text

    def _read_page(
        self, tpl: TemplateDef, image: bytes, page: int, total: int, errors: list[str], split: bool = False
    ) -> tuple[PageForm | None, str, dict[str, Any] | None]:
        """(the page's form, its text, a warning). The form is None when neither try gave a usable one; `errors` says why."""
        rules = PAGE_RULES.format(page=page, total=total, schema=_schema_text(tpl))
        if split:
            rules += SPLIT_RULES.format(kinds=", ".join(f'"{k}"' for k in KINDS))
        content = [{"text": f"{prompt_for(tpl)}\n\n{rules}"}, self._image(image)]
        partial: dict[str, Any] | None = None
        for _ in range(PAGE_TRIES):
            try:
                answer = _parse(self._converse(content, MAX_TOKENS))
            except _Refused:
                raise
            except _CutOff as e:
                errors.append(str(e))
                partial = _form_before_the_cut(e.text) or partial
                continue
            except VlmError as e:
                errors.append(str(e))
                continue
            return PageForm(page, answer["form"], _unclear_paths(answer.get("unclear_fields")), answer.get("document_kind"), answer.get("continues_previous")), _page_text(answer.get("extracted_text")), None
        if partial is not None:
            return PageForm(page, partial), "", warning(PAGE_CUT_OFF, [page])
        return None, "", warning(PAGE_NOT_READ, [page])

    def _look_again(self, tpl: TemplateDef, text: str) -> dict[str, Any]:
        """A second, text-only look for the blank fields in `tpl`. Without it the fields simply stay blank."""
        rules = GAP_RULES.format(schema=_schema_text(tpl), text=text)
        try:
            return _parse(self._converse([{"text": f"{prompt_for(tpl)}\n\n{rules}"}], MAX_TOKENS))["form"]
        except (VlmError, VlmUnavailable):
            return {}

    def _read_pages(self, tpl: TemplateDef, pages: list[bytes], on_page: OnPage | None, split: bool = False):
        forms: dict[int, PageForm] = {}
        texts: dict[int, str] = {}
        warnings: dict[int, dict[str, Any]] = {}
        errors: list[str] = []
        for number, image in enumerate(pages, start=1):
            try:
                form, text, problem = self._read_page(tpl, image, number, len(pages), errors, split)
            except VlmUnavailable as e:
                if number == 1:
                    raise  # nothing read or paid for yet: the job can wait for as long as it takes
                raise VlmError(f"{e} after {number - 1} of {len(pages)} pages") from None  # a limited number of re-reads
            if form is not None:
                forms[number] = form
            if text.strip():
                texts[number] = text
            if problem is not None:
                warnings[number] = problem
            if on_page is not None:
                on_page(number)
        if not forms:
            raise VlmError(errors[-1] if errors else "there were no pages to read")
        return forms, texts, warnings

    def _assemble(self, tpl: TemplateDef, numbers: list[int], forms, texts, warnings, kind: str | None = None) -> VlmAnswer:
        """One form from these pages, numbered afresh from 1."""
        own = {n: i for i, n in enumerate(numbers, start=1)}
        merged = merge_pages(tpl.fields, [replace(forms[n], page=own[n]) for n in numbers if n in forms])
        text = "\n\n".join(f"--- Page {own[n]} ---\n{texts[n]}" for n in numbers if n in texts)
        blanks = blank_fields(tpl.fields, merged.values)
        if len(numbers) > 1 and blanks and text:
            fill_gaps(tpl.fields, merged, self._look_again(tpl.model_copy(update={"fields": blanks}), text))
        return VlmAnswer(
            text=json.dumps(merged.values, ensure_ascii=False, allow_nan=False),
            tokens=None,
            model=self.model,
            confidences=merged.confidences,
            warnings=[*({**warnings[n], "pages": [own[n]]} for n in numbers if n in warnings), *merged.warnings],
            page_text=text,
            kind=kind,
        )

    def extract(self, tpl: TemplateDef, pages: list[bytes], on_page: OnPage | None = None) -> VlmAnswer:
        read = self._read_pages(tpl, pages, on_page)
        return self._assemble(tpl, list(range(1, len(pages) + 1)), *read)

    def _group(self, infos: list[PageInfo], texts: dict[int, str]) -> list[list[int]]:
        listing = "\n\n".join(
            f"--- Page {i.page} (kind: {i.kind or 'unknown'}; date: {i.date or 'none'}) ---\n{_excerpt(texts.get(i.page, ''))}" for i in infos
        )
        try:
            raw = self._converse([{"text": GROUP_RULES.format(total=len(infos), listing=listing)}], 2000)
            answer, _ = _DECODER.raw_decode(_from_the_object(raw))
        except (VlmError, VlmUnavailable, ValueError):
            answer = None
        groups = checked_groups(answer, len(infos))
        if groups is None:
            return group_by_rules(infos)
        # A group with nothing read in it joins a neighbour.
        read = {i.page for i in infos if i.read}
        by_page = {i.page: i for i in infos}
        kept = [part for g in groups if read & set(g) for part in without_clashes([by_page[n] for n in g])]
        for g in groups:
            if not read & set(g):
                host = next((k for k in reversed(kept) if k[0] < g[0]), kept[0])
                host[:] = sorted(host + g)
        return sorted(kept)

    def extract_parts(self, tpl: TemplateDef, pages: list[bytes], on_page: OnPage | None = None) -> list[tuple[list[int], VlmAnswer]]:
        """Read each page once, then give one answer per separate document in the upload."""
        forms, texts, warnings = self._read_pages(tpl, pages, on_page, split=True)
        infos = {
            n: page_info(n, forms[n].form, forms[n].kind, forms[n].continues) if n in forms else PageInfo(n, read=False)
            for n in range(1, len(pages) + 1)
        }
        groups = self._group(list(infos.values()), texts) if len(pages) > 1 and len(forms) > 1 else [list(infos)]
        parts = []
        for numbers in groups:
            if on_page is not None and len(pages) > 1:
                on_page(len(pages))
            parts.append((numbers, self._assemble(tpl, numbers, forms, texts, warnings, group_kind([infos[n] for n in numbers]))))
        return parts

    def chart_from_text(self, templates: list[TemplateDef], text: str) -> dict[str, Any]:
        """Chart answers stated by page text already read. The text is not stored."""
        schemas = "\n".join(f"{tpl.key} ({tpl.title}): {_schema_text(tpl)}" for tpl in templates)
        rules = CHART_RULES.format(keys=", ".join(tpl.key for tpl in templates), schemas=schemas, text=text)
        raw = self._converse([{"text": rules}], MAX_TOKENS)
        try:
            answer, _ = _DECODER.raw_decode(_from_the_object(raw))
        except ValueError:
            raise VlmError("the model's answer was not JSON") from None
        if not isinstance(answer, dict):
            raise VlmError("the model's form was missing")
        return {tpl.key: answer[tpl.key] for tpl in templates if isinstance(answer.get(tpl.key), dict)}

    def read_reg_no(self, page: bytes) -> str | None:
        question = f'{ID_PROMPT}\nAnswer as a JSON object with the single key "reg_no".'
        return reg_no_from_answer(strip_json_fence(self._converse([{"text": question}, self._image(page)], 100, ID_TIMEOUT_S)))

    def close(self) -> None:
        self._http.close()
