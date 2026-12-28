"""Builds the worker's engines from the settings, so the worker process and the dev server agree."""

from capture.config import Settings
from capture.extraction.ocr import OcrEngine
from capture.extraction.vlm import client_from_settings
from capture.hospital.client import make_hospital
from capture.worker.process import Engines

HOSTED_READERS = ("anthropic", "bedrock")


def needs_ocr(settings: Settings) -> bool:
    """Plain rules always need OCR. A self-hosted model keeps it for the source boxes under each field.
    A hosted vision API reads the page itself, so the server needs no OCR (and no 2 GB of memory for it)."""
    return settings.reader == "rules" or settings.vlm_provider not in HOSTED_READERS


def build_engines(settings: Settings, ocr: OcrEngine | None = None) -> Engines:
    """`ocr` is an engine to reuse (the dev server shares one); otherwise PaddleOCR is loaded when it is needed."""
    vlm = client_from_settings(settings) if settings.reader == "vlm" else None
    if ocr is None and needs_ocr(settings):
        from capture.extraction.paddle import PaddleOcrEngine

        ocr = PaddleOcrEngine(settings)
    return Engines(ocr=ocr if needs_ocr(settings) else None, vlm=vlm, hospital=make_hospital(settings) if settings.emr_fill else None)
