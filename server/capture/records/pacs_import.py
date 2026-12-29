"""Bring a patient's scans from the PACS into the app (the "PACS pull").

Each new study becomes one draft record of the CT/MRI or chest X-ray form, holding the study's key images as its
pages, so it joins the same review (doctor, then admin) and the same CT-and-X-ray pairing as a photographed film.
Safe to repeat: a study is brought in once, however often the patient is opened. A study whose record a doctor
deleted is not brought back. Only rendered JPEG images come in, so no DICOM header (and no patient name) is stored.
"""

import shutil
import uuid
from dataclasses import dataclass, field

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from capture.clock import today
from capture.config import Settings
from capture.db.models import ExtractionStatus, Patient, Record, RecordFile, ReviewEvent, Status, User
from capture.formschema.store import get_active, template_def
from capture.formschema.validate import document_date_of, parse_date
from capture.jpeg import check_jpeg
from capture.pacs.client import Pacs, PacsStudy, PacsUnavailable
from capture.records.service import sent_to_admin
from capture.storage import resolve_in_storage, save_page

CT_MRI, XRAY = "ct_mri_film_photo", "xray_film_photo"
SOURCE = "PACS image"  # the capture_source answer for an image that was never photographed
_NAMESPACE = uuid.UUID("6f1a1c3e-7a53-4f0b-9d63-3c0d5b1e2a10")
_VIEWS = {"PA": "PA", "AP": "AP", "LATERAL": "lateral", "LAT": "lateral", "LL": "lateral", "RL": "lateral"}


@dataclass
class PullResult:
    studies_at_pacs: int = 0
    added: list[Record] = field(default_factory=list)
    already_here: int = 0
    unsupported: int = 0
    failed: int = 0


def form_for(study: PacsStudy) -> tuple[str, dict] | None:
    """Which form a study fills, with the answers the PACS itself gives; None for a kind we have no form for."""
    modality = study.modality.strip().upper()
    if modality == "CT":
        return CT_MRI, {"modality": "CT"}
    if modality in ("MR", "MRI"):
        return CT_MRI, {"modality": "MRI"}
    if modality in ("CR", "DX", "RG", "XR", "X-RAY"):
        view = _VIEWS.get((study.view or "").strip().upper())
        return XRAY, {"view": view} if view else {}
    return None


def upload_id_for(reg_no: str, study_id: str) -> uuid.UUID:
    """The same study of the same patient always gets the same ID, so the database itself refuses a second record."""
    return uuid.uuid5(_NAMESPACE, f"{reg_no}/{study_id}")


def pull_from_pacs(db: Session, settings: Settings, user: User, pacs: Pacs, reg_no: str) -> PullResult:
    """Raises PacsUnavailable only when the archive's list cannot be had; a bad study is counted and skipped."""
    studies = pacs.list_studies(reg_no)
    result = PullResult(studies_at_pacs=len(studies))
    ids = {s.study_id: upload_id_for(reg_no, s.study_id) for s in studies}
    known = set(db.scalars(select(Record.client_upload_id).where(Record.client_upload_id.in_(list(ids.values())))))
    for study in studies:  # newest first
        if ids[study.study_id] in known:
            result.already_here += 1
            continue
        target = form_for(study)
        if target is None:
            result.unsupported += 1
            continue
        if len(result.added) >= settings.pacs_max_studies:
            break
        record = _bring_in(db, settings, user, pacs, reg_no, study, ids[study.study_id], *target)
        if record is None:
            result.failed += 1
        elif record == "duplicate":
            result.already_here += 1  # a parallel visit brought it in a moment ago
        else:
            result.added.append(record)
    return result


def _bring_in(db: Session, settings: Settings, user: User, pacs: Pacs, reg_no: str, study: PacsStudy, upload_id: uuid.UUID, form: str, answers: dict) -> Record | str | None:
    """The new record, "duplicate" when another visit just made it, or None when the study could not be used."""
    study_date = parse_date(study.study_date)
    if study_date is None or study_date > today() or not study.images:
        return None
    pages: list[bytes] = []
    try:
        for image in study.images[: settings.pacs_max_images]:
            data = pacs.get_image(study.study_id, image.id)
            if len(data) > settings.max_page_bytes:
                return None
            check_jpeg(data)  # a JPEG with no EXIF/XMP, like every uploaded page
            pages.append(data)
    except (PacsUnavailable, ValueError):
        return None

    template = get_active(db, form)
    if template is None:
        return None
    definition = template_def(template)
    values = {definition.document_date_key: study_date.isoformat(), **answers, "capture_source": SOURCE}
    db.execute(pg_insert(Patient).values(reg_no=reg_no).on_conflict_do_nothing())
    record = Record(
        id=uuid.uuid4(),
        reg_no=reg_no,
        template_id=template.id,
        status=Status.DRAFT,
        extraction_status=ExtractionStatus.NOT_APPLICABLE,
        field_values=values,
        document_date=document_date_of(definition, values),
        created_by=user.id,
        client_upload_id=upload_id,
    )
    try:
        with db.begin_nested():  # a savepoint: a parallel pull that got here first loses only this one study
            db.add(record)
            db.flush()
    except IntegrityError:
        return "duplicate"
    for page_no, data in enumerate(pages, start=1):
        relative, digest = save_page(settings.storage_dir, record.id, page_no, data)
        db.add(RecordFile(record_id=record.id, kind="page", path=relative, sha256=digest, size=len(data), page_no=page_no))
    db.add(ReviewEvent(record_id=record.id, actor_id=user.id, action="import", comment=f"From PACS: {study.modality.upper()} study of {study_date.isoformat()}"))
    db.flush()
    return record


def remove_made_up_scans(sessions, settings: Settings) -> int:
    """Delete scans the stand-in archive once brought in, unless they ever went to the admin. Returns how many."""
    with sessions.begin() as db:
        imported = select(ReviewEvent.record_id).where(ReviewEvent.action == "import", ReviewEvent.comment.startswith("From PACS"))
        drafts = db.scalars(select(Record).where(Record.status == Status.DRAFT, Record.id.in_(imported)).with_for_update()).all()
        fake = [r for r in drafts if r.client_upload_id in {upload_id_for(r.reg_no, f"{r.reg_no}.{n}") for n in (1, 2)}]
        sent = sent_to_admin(db, [r.id for r in fake])
        gone = [r for r in fake if r.id not in sent]
        for record in gone:
            db.execute(delete(RecordFile).where(RecordFile.record_id == record.id))
            record.status = Status.DELETED
            record.row_version += 1
            db.add(ReviewEvent(record_id=record.id, actor_id=None, action="delete", comment="made-up scan from the stand-in PACS"))
        ids = [r.id for r in gone]
    for record_id in ids:
        shutil.rmtree(resolve_in_storage(settings.storage_dir, f"records/{record_id}"), ignore_errors=True)
    return len(ids)
