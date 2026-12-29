"""One extraction job, start to finish (spec §5.2). Never logs or stores page text or field values."""

import json
import logging
import shutil
import uuid
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import date, datetime

from sqlalchemy.orm import Session, object_session, sessionmaker

from capture.clock import today, utcnow
from capture.config import Settings
from capture.db.models import ExtractionStatus, JobStatus, Record, ReviewEvent, Status
from capture.extraction.assemble import build_extraction, conform
from capture.extraction.emr_fill import EMR_FORM_FOR, merge_emr
from capture.extraction.patient_chart import COMBINED, merge_into_chart, read_chart
from capture.extraction.ocr import OcrEngine, OcrLine
from capture.extraction.rules import RULES_MODEL, read_by_rules
from capture.extraction.split import guess_kind
from capture.extraction.spans import field_confidences
from capture.extraction.vlm import VisionModel, VlmAnswer, VlmError, VlmUnavailable
from capture.formschema.model import TemplateDef
from capture.formschema.store import template_def
from capture.formschema.validate import document_date_of, parse_date, validate_values
from capture.hospital.client import Hospital, HospitalUnavailable, NotAtHospital
from capture.jobqueue import ClaimedJob, lock_claimed, report_page, retry_later
from capture.storage import resolve_in_storage, save_page

log = logging.getLogger("capture.worker")


class ReadingStopped(Exception):
    """Nobody waits for this result any more: do not read (or pay for) the remaining pages."""


@dataclass
class Engines:
    ocr: OcrEngine | None  # None: no local OCR (a hosted vision model reads the pages); only valid with a vlm
    vlm: VisionModel | None = None  # None: the forms are filled by plain rules, with no model
    hospital: Hospital | None = None  # when set, blanks left by the photo are filled from the hospital's record of the patient

    def __post_init__(self) -> None:
        if self.ocr is None and self.vlm is None:
            raise ValueError("Without OCR, a vision model must read the pages")


def _load(sessions: sessionmaker, settings: Settings, claimed: ClaimedJob) -> tuple[TemplateDef, list[bytes], str] | None:
    """The template, page images and patient ID, or None when the record no longer waits for the AI."""
    with sessions() as db:
        record = db.get(Record, claimed.record_id)
        if record is None or record.status != Status.PROCESSING:
            return None
        pages = [resolve_in_storage(settings.storage_dir, f.path).read_bytes() for f in record.files if f.kind == "page"]
        return template_def(record.template), pages, record.reg_no


def _drop(sessions: sessionmaker, claimed: ClaimedJob) -> str:
    """The record stopped waiting for the AI (filled by hand, or another worker finished it): let the job go."""
    with sessions.begin() as db:
        _, job = lock_claimed(db, claimed)
        if job is not None:
            job.status = JobStatus.CANCELLED
    return "dropped"


def _page_reporter(sessions: sessionmaker, claimed: ClaimedJob, now: Callable[[], datetime]) -> Callable[[int], None]:
    def on_page(pages_read: int) -> None:
        with sessions.begin() as db:
            wanted = report_page(db, claimed, pages_read, now())
        if not wanted:
            raise ReadingStopped

    return on_page


def _finish(sessions: sessionmaker, claimed: ClaimedJob, apply: Callable[[Record], str]) -> str:
    """Write a result if this claim still holds the job and the record still waits for the AI; otherwise drop it."""
    with sessions.begin() as db:
        record, job = lock_claimed(db, claimed)
        if job is None:
            return "dropped"
        if record is None or record.status != Status.PROCESSING:
            job.status = JobStatus.CANCELLED
            return "dropped"
        job.status = JobStatus.DONE
        outcome = apply(record)
        record.row_version += 1
        return outcome


def _no_constants(name: str) -> None:
    """json.loads accepts NaN and Infinity, which are not JSON and which PostgreSQL refuses to store."""
    raise ValueError(f"{name} is not JSON")


def _fill_from_emr(
    hospital: Hospital, tpl: TemplateDef, reg_no: str, values: dict, now: datetime
) -> tuple[dict, dict, dict]:
    """Fill the photo's blanks from the hospital record. Never raises: the doctor can type what is missing."""
    report = {"status": "filled", "form": EMR_FORM_FOR[tpl.key], "filled": 0, "differs": 0, "at": now.isoformat()}
    try:
        emr_values = hospital.get_values(reg_no, EMR_FORM_FOR[tpl.key])
    except HospitalUnavailable:
        return values, {}, {**report, "status": "unavailable"}
    except NotAtHospital:
        return values, {}, {**report, "status": "not_at_hospital"}
    except Exception:  # whatever the hospital system does, the photo's own result is kept
        return values, {}, {**report, "status": "unavailable"}
    merged, notes = merge_emr(tpl.fields, values, emr_values)
    report["filled"] = sum(1 for n in notes.values() if n.get("origin") == "hospital")
    report["differs"] = sum(1 for n in notes.values() if "hospital_value" in n)
    if not notes:
        report["status"] = "nothing_to_fill"
    return merged, notes, report


def _result(tpl: TemplateDef, values: dict, extraction: dict) -> Callable[[Record], str]:
    def apply(record: Record) -> str:
        record.field_values = values
        record.extraction = extraction
        record.document_date = document_date_of(tpl, values)
        record.status = Status.DRAFT
        record.extraction_status = ExtractionStatus.DONE
        return "done"

    return apply


def _read_result(settings: Settings, engines: Engines, tpl: TemplateDef, reg_no: str, answer: VlmAnswer | None, lines: list[OcrLine], now):
    """(values, extraction, page text, model) for one document."""
    known_sources: dict | None = None
    warnings: list[dict] = []
    page_text = ""
    if answer is None:
        found = read_by_rules(tpl, lines)
        raw, confidences, known_sources, model = found.values, found.confidences, found.sources, RULES_MODEL
    else:
        try:
            raw = json.loads(answer.text, parse_constant=_no_constants)
        except ValueError:
            raise VlmError("the model's answer was not JSON") from None
        confidences = answer.confidences if answer.confidences is not None else field_confidences(answer.text, answer.tokens)
        model, warnings = answer.model, answer.warnings
        page_text = answer.page_text
    values = conform(tpl, raw)
    if tpl.key == COMBINED and parse_date(values.get("document_date")) is None:
        dated = next((key for key in ("study_date", "prescription_date") if parse_date(values.get(key))), None)
        if dated:
            values = {**values, "document_date": values[dated]}
            if confidences and dated in confidences:
                confidences = {**confidences, "document_date": confidences[dated]}
            if known_sources and dated in known_sources:
                known_sources = {**known_sources, "document_date": known_sources[dated]}
    notes: dict = {}
    emr_report: dict | None = None
    if engines.hospital is not None and settings.emr_fill and tpl.key in EMR_FORM_FOR:
        values, notes, emr_report = _fill_from_emr(engines.hospital, tpl, reg_no, values, now())
    errors = validate_values(tpl, values, today())
    extraction = build_extraction(
        tpl, values, confidences, lines, errors, settings.confidence_threshold, model, known_sources, notes, crosscheck=engines.ocr is not None
    )
    if warnings:
        extraction["warnings"] = warnings
    if emr_report is not None:
        extraction["emr"] = emr_report
    if tpl.key == COMBINED:
        kind = (answer.kind if answer is not None else None) or guess_kind(values)
        if kind:
            extraction["kind"] = kind
    return values, extraction, page_text, model


def process_job(
    sessions: sessionmaker,
    settings: Settings,
    engines: Engines,
    claimed: ClaimedJob,
    now: Callable[[], datetime] = utcnow,
) -> str:
    """Run one claimed job. Returns done, dropped, retry or failed."""
    try:
        loaded = _load(sessions, settings, claimed)
        if loaded is None:
            return _drop(sessions, claimed)
        tpl, pages, reg_no = loaded
        lines: list[OcrLine] = []
        if engines.ocr is not None:
            for page_no, image in enumerate(pages, start=1):
                lines.extend(engines.ocr.read(page_no, image))
        heartbeat = _page_reporter(sessions, claimed, now)
        if tpl.key == COMBINED and hasattr(engines.vlm, "extract_parts"):
            parts = engines.vlm.extract_parts(tpl, pages, heartbeat)
        elif engines.vlm is None:
            parts = [(list(range(1, len(pages) + 1)), None)]
        else:
            parts = [(list(range(1, len(pages) + 1)), engines.vlm.extract(tpl, pages, heartbeat))]

        results = []
        for numbers, answer in parts:
            own = {n: i for i, n in enumerate(numbers, start=1)}
            own_lines = lines if len(parts) == 1 else [replace(line, page=own[line.page]) for line in lines if line.page in own]
            results.append((numbers, *_read_result(settings, engines, tpl, reg_no, answer, own_lines, now)))
        if tpl.kind not in {"document", "film_photo"}:
            _, values, extraction, _, _ = results[0]
            return _finish(sessions, claimed, _result(tpl, values, extraction))

        charts = []
        for _, values, _, page_text, _ in results:
            if page_text or len(results) > 1:
                heartbeat(len(pages))  # still wanted, and still alive
            charts.append(read_chart(sessions, engines.vlm, tpl.key, values, page_text))

        made: list[uuid.UUID] = []
        moved: list[str] = []

        def finish_with_chart(record: Record) -> str:
            # One transaction: the upload leaves "processing" only once the chart holds its answers.
            db: Session | None = object_session(record)
            targets = [record]
            if len(results) > 1 and db is not None:
                files = [f for f in record.files if f.kind == "page"]
                for index, (numbers, *_) in enumerate(results):
                    target = record
                    if index:
                        target = Record(
                            id=uuid.uuid4(), reg_no=record.reg_no, template_id=record.template_id, status=Status.PROCESSING,
                            extraction_status=record.extraction_status, field_values={}, created_by=record.created_by,
                            client_upload_id=uuid.uuid4(), created_at=record.created_at,
                        )
                        made.append(target.id)
                        db.add(target)
                        db.flush()
                        db.add(ReviewEvent(record_id=target.id, actor_id=record.created_by, action="upload"))
                        targets.append(target)
                    for page_no, n in enumerate(numbers, start=1):
                        file = files[n - 1]
                        file.page_no = page_no
                        if target is not record:
                            moved.append(file.path)
                            file.path, _ = save_page(settings.storage_dir, target.id, page_no, pages[n - 1])
                            file.record_id = target.id
            outcome = "done"
            for target, (_, values, extraction, _, _) in zip(targets, results):
                outcome = _result(tpl, values, extraction)(target)
            if db is not None:
                order = sorted(range(len(targets)), key=lambda i: (targets[i].document_date is None, targets[i].document_date or date.max))
                for i in order:
                    merge_into_chart(db, targets[i], tpl.key, charts[i], results[i][4])
            return outcome

        try:
            outcome = _finish(sessions, claimed, finish_with_chart)
        except Exception:
            for record_id in made:
                shutil.rmtree(resolve_in_storage(settings.storage_dir, f"records/{record_id}"), ignore_errors=True)
            raise
        for path in moved:
            resolve_in_storage(settings.storage_dir, path).unlink(missing_ok=True)
        return outcome
    except ReadingStopped:
        return _drop(sessions, claimed)
    except VlmUnavailable as e:
        with sessions.begin() as db:
            return retry_later(db, claimed, str(e), now(), use_attempt=False)
    except Exception as e:
        # Only our own VlmError messages are kept: others can quote page text or field values (e.g. database errors).
        error = f"VlmError: {e}" if isinstance(e, VlmError) else type(e).__name__
        log.error("job %s (record %s) failed: %s", claimed.id, claimed.record_id, error)
        with sessions.begin() as db:
            return retry_later(db, claimed, error[:300], now(), use_attempt=True)
